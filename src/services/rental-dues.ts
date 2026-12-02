import { Prisma } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import { logAudit, type AuditActor } from "../utils/log.js";
import {
  buildDuePeriods,
  buildRentalDueView,
  calculateDueAmount,
  toDecimal,
} from "./rental-schedule.js";
import { recordLedgerEntry } from "./ledger.js";
import type {
  GenerateDuesInput,
} from "../validation/collection.js";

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
  dueDate: true,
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
      throughDate: input.throughDate,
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
  });

  const due = await tx.rentalDue.upsert({
    where: { rentalId: rental.id },
    create: {
      rentalId: rental.id,
      billedThrough: new Date(cutoffMs),
      dueDate: view.dueDate,
      amountDue: view.amountDue,
      amountCollected,
      outstandingAmount: view.outstanding,
      status: view.status,
    },
    update: {
      billedThrough: new Date(cutoffMs),
      dueDate: view.dueDate,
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
    throughDate: input.throughDate,
    periodsProcessed: periods.length,
    generated: billable.length,
    rentalDue: due,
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
    select: rentalDueSelect,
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
  });

  return {
    rentalDue: { ...due, status: view.status, dueDate: view.dueDate },
    periods: view.periods,
  };
}

export async function generateDues(
  rentalId: string,
  input: GenerateDuesInput,
  actor: AuditActor
) {
  const throughDate = input.throughDate ?? new Date();

  try {
    return await prisma.$transaction(async (tx) =>
      generateRentalDues(tx, {
        rentalId,
        throughDate,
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
