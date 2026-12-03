import { Prisma } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import { logAudit, type AuditActor } from "../utils/log.js";
import {
  buildDuePeriods,
  buildRentalDueView,
  calculateDueAmount,
  daysInPeriod,
  parseWaivers,
  toDecimal,
  type StoredWaiver,
} from "./rental-schedule.js";
import { recordLedgerEntry } from "./ledger.js";
import type { RentalDueWaiverInput } from "../validation/collection.js";

type Tx = Prisma.TransactionClient;

const TERMINAL_RENTAL_STATUSES = [
  "COMPLETED",
  "TERMINATED",
  "CANCELLED",
] as const;

const rentalDueRentalSelect = {
  id: true,
  rentalNumber: true,
  status: true,
  startDate: true,
  collectionPeriod: true,
  dailyRate: true,
  weeklyRate: true,
  fortnightlyRate: true,
  monthlyRate: true,
} as const;

export const rentalDueSelect = {
  id: true,
  rentalId: true,
  billedThrough: true,
  oldestUnpaidPeriodEnd: true,
  amountDue: true,
  amountCollected: true,
  outstandingAmount: true,
  status: true,
  generatedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

function ratesOf(rental: {
  dailyRate: Prisma.Decimal | null;
  weeklyRate: Prisma.Decimal | null;
  fortnightlyRate: Prisma.Decimal | null;
  monthlyRate: Prisma.Decimal | null;
}) {
  return {
    dailyRate: rental.dailyRate,
    weeklyRate: rental.weeklyRate,
    fortnightlyRate: rental.fortnightlyRate,
    monthlyRate: rental.monthlyRate,
  };
}

export async function generateRentalDues(
  tx: Tx,
  input: {
    rentalId: string;
    throughDate: Date;
    includePartial?: boolean;
    actor?: AuditActor;
  }
) {
  const rental = await tx.rental.findUnique({
    where: { id: input.rentalId },
    select: rentalDueRentalSelect,
  });

  if (!rental) {
    throw new AppError("Rental not found", 404);
  }

  if (
    TERMINAL_RENTAL_STATUSES.includes(
      rental.status as (typeof TERMINAL_RENTAL_STATUSES)[number]
    )
  ) {
    throw new AppError(
      `Collection dues cannot be generated for a ${rental.status} rental`,
      409
    );
  }

  if (input.throughDate.getTime() < rental.startDate.getTime()) {
    throw new AppError(
      "throughDate cannot be before the rental start date",
      400
    );
  }

  // Serialize generation per rental so two calls cannot bill the same period twice.
  await tx.$queryRaw`SELECT id FROM rentals WHERE id = ${rental.id} FOR UPDATE`;

  const existing = await tx.rentalDue.findUnique({
    where: { rentalId: rental.id },
    select: {
      billedThrough: true,
      amountCollected: true,
      waivers: true,
    },
  });

  const periods = buildDuePeriods({
    startDate: rental.startDate,
    period: rental.collectionPeriod,
    throughDate: input.throughDate,
    includePartial: input.includePartial,
  });

  const billable = existing
    ? periods.filter(
        (period) => period.periodEnd.getTime() > existing.billedThrough.getTime()
      )
    : periods;

  const lastPeriodEnd = periods.length
    ? periods[periods.length - 1].periodEnd.getTime()
    : 0;
  const cutoffMs = Math.max(existing?.billedThrough.getTime() ?? 0, lastPeriodEnd);

  if (!cutoffMs) {
    return {
      rentalId: rental.id,
      rentalNumber: rental.rentalNumber,
      collectionPeriod: rental.collectionPeriod,
      periodsProcessed: 0,
      generated: 0,
      rentalDue: null,
      periods: [],
    };
  }

  const amountCollected = existing?.amountCollected ?? new Prisma.Decimal(0);
  const view = buildRentalDueView({
    rentalStartDate: rental.startDate,
    period: rental.collectionPeriod,
    billedThrough: new Date(cutoffMs),
    rates: ratesOf(rental),
    amountCollected,
    waivers: existing?.waivers,
  });

  const due = await tx.rentalDue.upsert({
    where: { rentalId: rental.id },
    create: {
      rentalId: rental.id,
      billedThrough: new Date(cutoffMs),
      oldestUnpaidPeriodEnd: view.oldestUnpaidPeriodEnd,
      amountDue: view.amountDue,
      amountCollected,
      outstandingAmount: view.outstanding,
      status: view.status,
    },
    update: {
      billedThrough: new Date(cutoffMs),
      oldestUnpaidPeriodEnd: view.oldestUnpaidPeriodEnd,
      amountDue: view.amountDue,
      outstandingAmount: view.outstanding,
      status: view.status,
    },
    select: rentalDueSelect,
  });

  for (const period of billable) {
    const amount = calculateDueAmount({
      period: rental.collectionPeriod,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      rates: ratesOf(rental),
    });

    await recordLedgerEntry(
      tx,
      {
        rentalId: rental.id,
        entryType: "RENT_CHARGED",
        direction: "DEBIT",
        amount,
        occurredAt: period.periodStart,
        description: `Rent charged for ${period.periodStart
          .toISOString()
          .slice(0, 10)} to ${period.periodEnd.toISOString().slice(0, 10)}`,
        sourceType: "RentalDue",
        sourceId: due.id,
      },
      input.actor?.userId ?? null
    );
  }

  if (input.actor) {
    await logAudit({
      ...input.actor,
      action: "GENERATE",
      resource: "RentalDue",
      resourceId: rental.id,
      newData: {
        rentalNumber: rental.rentalNumber,
        throughDate: input.throughDate,
        periodsProcessed: periods.length,
        generated: billable.length,
      },
      summary: `${input.actor.userName} generated ${billable.length} collection due(s) for rental ${rental.rentalNumber}.`,
      db: tx,
      throwOnError: true,
    });
  }

  return {
    rentalId: rental.id,
    rentalNumber: rental.rentalNumber,
    collectionPeriod: rental.collectionPeriod,
    periodsProcessed: periods.length,
    generated: billable.length,
    rentalDue: { ...due, waiverAmount: view.waiverAmount },
    periods: view.periods,
  };
}

export async function getRentalDue(rentalId: string) {
  const rental = await prisma.rental.findUnique({
    where: { id: rentalId },
    select: rentalDueRentalSelect,
  });
  if (!rental) {
    throw new AppError("Rental not found", 404);
  }

  const due = await prisma.rentalDue.findUnique({
    where: { rentalId },
    select: { ...rentalDueSelect, waivers: true },
  });

  if (!due) {
    return { rentalDue: null, periods: [] };
  }

  const view = buildRentalDueView({
    rentalStartDate: rental.startDate,
    period: rental.collectionPeriod,
    billedThrough: due.billedThrough,
    rates: ratesOf(rental),
    amountCollected: toDecimal(due.amountCollected),
    waivers: due.waivers,
  });

  const { waivers: _waivers, ...dueRow } = due;

  return {
    rentalDue: {
      ...dueRow,
      status: view.status,
      oldestUnpaidPeriodEnd: view.oldestUnpaidPeriodEnd,
      waiverAmount: view.waiverAmount,
    },
    periods: view.periods,
  };
}

export async function setRentalDueWaiver(
  rentalId: string,
  input: RentalDueWaiverInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) => {
      const rental = await tx.rental.findUnique({
        where: { id: rentalId },
        select: rentalDueRentalSelect,
      });
      if (!rental) {
        throw new AppError("Rental not found", 404);
      }

      // Same lock as generate, so a waiver cannot race a billing run.
      await tx.$queryRaw`SELECT id FROM rentals WHERE id = ${rental.id} FOR UPDATE`;

      const due = await tx.rentalDue.findUnique({
        where: { rentalId },
        select: {
          id: true,
          billedThrough: true,
          amountCollected: true,
          waivers: true,
        },
      });
      if (!due) {
        throw new AppError("Generate dues before applying a waiver", 409);
      }

      const periods = buildDuePeriods({
        startDate: rental.startDate,
        period: rental.collectionPeriod,
        throughDate: due.billedThrough,
        includePartial: true,
      });
      const period = periods.find(
        (candidate) =>
          candidate.periodStart.getTime() === input.periodStart.getTime()
      );
      if (!period) {
        throw new AppError(
          "periodStart is not a billed period for this rental",
          400
        );
      }

      const maxDays = daysInPeriod(period.periodStart, period.periodEnd);
      if (input.days > maxDays) {
        throw new AppError(
          `days cannot exceed ${maxDays} for this period`,
          400
        );
      }

      const amountCollected = toDecimal(due.amountCollected);
      const currentView = buildRentalDueView({
        rentalStartDate: rental.startDate,
        period: rental.collectionPeriod,
        billedThrough: due.billedThrough,
        rates: ratesOf(rental),
        amountCollected,
        waivers: due.waivers,
      });
      const currentPeriod = currentView.periods.find(
        (candidate) =>
          candidate.periodStart.getTime() === input.periodStart.getTime()
      )!;

      const key = period.periodStart.toISOString();
      const others = parseWaivers(due.waivers).filter(
        (entry) => entry.periodStart !== key
      );
      let waivers: StoredWaiver[] = others;
      if (input.days > 0) {
        if (!rental.dailyRate) {
          throw new AppError("Rental has no daily rate", 409);
        }
        const gross = calculateDueAmount({
          period: rental.collectionPeriod,
          periodStart: period.periodStart,
          periodEnd: period.periodEnd,
          rates: ratesOf(rental),
        });
        const amount = Prisma.Decimal.min(
          toDecimal(rental.dailyRate).mul(input.days),
          gross
        ).toDecimalPlaces(2);
        waivers = [
          ...others,
          {
            periodStart: key,
            days: input.days,
            amount: amount.toFixed(2),
            reason: input.reason ?? null,
            updatedById: actor.userId,
            updatedAt: new Date().toISOString(),
          },
        ];
      }

      const view = buildRentalDueView({
        rentalStartDate: rental.startDate,
        period: rental.collectionPeriod,
        billedThrough: due.billedThrough,
        rates: ratesOf(rental),
        amountCollected,
        waivers,
      });
      const nextPeriod = view.periods.find(
        (candidate) =>
          candidate.periodStart.getTime() === input.periodStart.getTime()
      )!;

      if (currentPeriod.paid.gt(nextPeriod.amount)) {
        throw new AppError(
          "This period already has collections above the waived amount",
          409
        );
      }

      await tx.rentalDue.update({
        where: { id: due.id },
        data: {
          waivers: waivers as Prisma.InputJsonValue,
          amountDue: view.amountDue,
          outstandingAmount: view.outstanding,
          status: view.status,
          oldestUnpaidPeriodEnd: view.oldestUnpaidPeriodEnd,
        },
        select: { id: true },
      });

      await logAudit({
        ...actor,
        action: "UPDATE",
        resource: "RentalDue",
        resourceId: rental.id,
        newData: {
          rentalNumber: rental.rentalNumber,
          periodStart: period.periodStart,
          days: input.days,
          waiverAmount: nextPeriod.waiverAmount,
          reason: input.reason ?? null,
        },
        summary: `${actor.userName} set a ${input.days}-day waiver on rental ${rental.rentalNumber} for ${period.periodStart
          .toISOString()
          .slice(0, 10)}.`,
        db: tx,
        throwOnError: true,
      });

      const updated = await tx.rentalDue.findUniqueOrThrow({
        where: { rentalId },
        select: rentalDueSelect,
      });

      return {
        rentalDue: { ...updated, waiverAmount: view.waiverAmount },
        periods: view.periods,
      };
    });
  } catch (err) {
    throw AppError.fromPrisma(err, "Waiver could not be applied") ?? err;
  }
}

export async function generateDues(rentalId: string, actor: AuditActor) {
  try {
    return await prisma.$transaction(async (tx) =>
      generateRentalDues(tx, {
        rentalId,
        throughDate: new Date(),
        actor,
      })
    );
  } catch (err) {
    throw AppError.fromPrisma(err, "Collection dues could not be generated") ?? err;
  }
}

export async function getRentalFinancialSummary(tx: Tx, rentalId: string) {
  const [dues, collections] = await Promise.all([
    tx.rentalDue.findMany({
      where: { rentalId },
      select: {
        amountDue: true,
        amountCollected: true,
        outstandingAmount: true,
        status: true,
      },
    }),
    tx.collection.findMany({
      where: { rentalDue: { rentalId } },
      select: { amount: true },
    }),
  ]);

  const summary = dues.reduce(
    (acc, due) => ({
      totalCharges: acc.totalCharges.add(toDecimal(due.amountDue)),
      totalCollectedOnDues: acc.totalCollectedOnDues.add(
        toDecimal(due.amountCollected)
      ),
      outstanding: acc.outstanding.add(toDecimal(due.outstandingAmount)),
    }),
    {
      totalCharges: new Prisma.Decimal(0),
      totalCollectedOnDues: new Prisma.Decimal(0),
      outstanding: new Prisma.Decimal(0),
    }
  );

  const confirmedCollections = collections.reduce(
    (total, collection) => total.add(toDecimal(collection.amount)),
    new Prisma.Decimal(0)
  );

  return {
    totalCharges: summary.totalCharges,
    totalCollectedOnDues: summary.totalCollectedOnDues,
    confirmedCollections,
    outstanding: summary.outstanding,
    dueCount: dues.length,
    openDueCount: dues.filter((due) => due.status !== "PAID").length,
  };
}
