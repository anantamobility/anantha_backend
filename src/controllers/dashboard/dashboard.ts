import type { NextFunction, Request, Response } from "express";
import { Prisma } from "../../generated/prisma/client.js";
import prisma from "../../database/prismaClient.js";
import { success } from "../../utils/http.js";

const ACTIVE_VEHICLE = { isActive: true, deletedAt: null } as const;
const ACTIVE_RIDER = { deletedAt: null, user: { status: "ACTIVE" as const } } as const;

function money(value: Prisma.Decimal | number | null | undefined): string {
  if (value instanceof Prisma.Decimal) return value.toFixed(2);
  return new Prisma.Decimal(value ?? 0).toFixed(2);
}

function startOfTodayUtc(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export async function vehicleStatusCounts() {
  const rows = await prisma.vehicle.groupBy({
    by: ["status"],
    where: { ...ACTIVE_VEHICLE, status: { in: ["IDLE", "DEPLOYED", "IN_SERVICE", "DAMAGED"] } },
    _count: { _all: true },
  });

  const byStatus = new Map(rows.map((row) => [row.status, row._count._all]));
  const idle = byStatus.get("IDLE") ?? 0;
  const active = byStatus.get("DEPLOYED") ?? 0;
  const service = byStatus.get("IN_SERVICE") ?? 0;
  const damaged = byStatus.get("DAMAGED") ?? 0;

  return { active, idle, service, damaged, total: active + idle + service + damaged };
}

export async function riderStatusCounts() {
  const [active, idle] = await Promise.all([
    prisma.rider.count({
      where: { ...ACTIVE_RIDER, assignments: { some: { status: "ACTIVE" } } },
    }),
    prisma.rider.count({
      where: { ...ACTIVE_RIDER, assignments: { none: { status: "ACTIVE" } } },
    }),
  ]);

  return { active, idle, total: active + idle };
}

export async function collectionStatusCounts(now = new Date()) {
  const overdueCutoff = startOfTodayUtc(now);
  const riderDueWhere = { rental: { rentalType: "B2C" as const } };

  const [totals, overdue] = await Promise.all([
    prisma.rentalDue.aggregate({
      where: riderDueWhere,
      _sum: { amountDue: true, amountCollected: true, outstandingAmount: true },
    }),
    prisma.rentalDue.aggregate({
      where: {
        ...riderDueWhere,
        outstandingAmount: { gt: 0 },
        oldestUnpaidPeriodEnd: { lt: overdueCutoff },
      },
      _sum: { outstandingAmount: true },
    }),
  ]);

  const outstanding = new Prisma.Decimal(totals._sum.outstandingAmount ?? 0);
  const overdueAmount = new Prisma.Decimal(overdue._sum.outstandingAmount ?? 0);
  const pendingAmount = Prisma.Decimal.max(outstanding.sub(overdueAmount), 0);

  return {
    total: money(totals._sum.amountDue),
    received: money(totals._sum.amountCollected),
    pendingRiders: money(pendingAmount),
    overdueRiders: money(overdueAmount),
  };
}

export const getVehicleStatus = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [total, idle, deployed, inService, damaged] = await Promise.all([
      prisma.vehicle.count({ where: ACTIVE_VEHICLE }),
      prisma.vehicle.count({ where: { ...ACTIVE_VEHICLE, status: "IDLE" } }),
      prisma.vehicle.count({ where: { ...ACTIVE_VEHICLE, status: "DEPLOYED" } }),
      prisma.vehicle.count({
        where: { ...ACTIVE_VEHICLE, status: "IN_SERVICE" },
      }),
      // The schema draft renames UNDER_REPAIR to DAMAGED; the DB enum is
      // still the old one until that migration lands.
      prisma.vehicle.count({
        where: { ...ACTIVE_VEHICLE, status: "UNDER_REPAIR" },
      }),
    ]);

    return success(res, { total, idle, deployed, inService, damaged });
  } catch (err) {
    next(err);
  }
};

export const getRiderStatus = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    // Preserve the legacy response keys used by existing clients.
    const { active, idle, total } = await riderStatusCounts();
    return success(res, { total, deployed: active, idle });
  } catch (err) {
    next(err);
  }
};

export const getRentalStatus = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const rows = await prisma.rental.groupBy({
      by: ["rentalType", "b2bRiderMgmt", "b2cMode"],
      where: { status: "ACTIVE" },
      _count: { _all: true },
    });

    const result = {
      b2b: { total: 0, amlManaged: 0, clientManaged: 0 },
      b2c: { total: 0, amlRider: 0, individualRider: 0 },
    };

    for (const row of rows) {
      const count = row._count._all;
      if (row.rentalType === "B2B") {
        result.b2b.total += count;
        if (row.b2bRiderMgmt === "AML_MANAGED") result.b2b.amlManaged += count;
        if (row.b2bRiderMgmt === "CLIENT_MANAGED") {
          result.b2b.clientManaged += count;
        }
      } else {
        result.b2c.total += count;
        if (row.b2cMode === "AML_RIDER") result.b2c.amlRider += count;
        if (row.b2cMode === "INDIVIDUAL_RIDER") {
          result.b2c.individualRider += count;
        }
      }
    }

    return success(res, result);
  } catch (err) {
    next(err);
  }
};

export const getDashboard = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const [vehicles, riders, collections] = await Promise.all([
      vehicleStatusCounts(),
      riderStatusCounts(),
      collectionStatusCounts(),
    ]);

    return success(res, { vehicles, riders, collections });
  } catch (err) {
    next(err);
  }
};
