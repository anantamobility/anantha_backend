import type { NextFunction, Request, Response } from "express";
import prisma from "../../database/prismaClient.js";
import { success } from "../../utils/http.js";

const ACTIVE_VEHICLE = { isActive: true, deletedAt: null } as const;

export const getVehicleStatus = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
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

export const getRiderStatus = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const activeRider = { deletedAt: null, user: { status: "ACTIVE" } } as const;

    const [deployed, idle] = await Promise.all([
      prisma.rider.count({
        where: { ...activeRider, assignments: { some: { status: "ACTIVE" } } },
      }),
      prisma.rider.count({
        where: { ...activeRider, assignments: { none: { status: "ACTIVE" } } },
      }),
    ]);

    return success(res, { total: deployed + idle, deployed, idle });
  } catch (err) {
    next(err);
  }
};

export const getRentalStatus = async (
  _req: Request,
  res: Response,
  next: NextFunction
) => {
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
