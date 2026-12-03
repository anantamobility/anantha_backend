import { Prisma } from "../generated/prisma/client.js";
import { AppError } from "../utils/errors.js";
import type { CollectionPeriod } from "../validation/rental.js";

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function toDecimal(
  value: string | number | Prisma.Decimal | null | undefined
): Prisma.Decimal {
  if (value === null || value === undefined) return new Prisma.Decimal(0);
  return new Prisma.Decimal(value);
}

export function addDaysUtc(date: Date, days: number): Date {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

export function addMonthsUtc(date: Date, months: number): Date {
  const result = new Date(date.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(
    Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)
  ).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

export function periodStartFor(
  rentalStartDate: Date,
  period: CollectionPeriod,
  index: number
): Date {
  if (period === "WEEKLY") return addDaysUtc(rentalStartDate, index * 7);
  if (period === "FORTNIGHTLY") {
    return addDaysUtc(rentalStartDate, index * 14);
  }
  return addMonthsUtc(rentalStartDate, index);
}

export type DuePeriod = { periodStart: Date; periodEnd: Date };

export type DuePeriodView = DuePeriod & {
  grossAmount: Prisma.Decimal;
  waiverDays: number;
  waiverAmount: Prisma.Decimal;
  amount: Prisma.Decimal; // gross minus waiver
  paid: Prisma.Decimal;
  outstanding: Prisma.Decimal;
  status: "PENDING" | "PARTIALLY_PAID" | "PAID" | "OVERDUE";
};

export type StoredWaiver = {
  periodStart: string;
  days: number;
  amount: string;
  reason?: string | null;
  updatedById?: string | null;
  updatedAt?: string;
};

function isStoredWaiver(value: unknown): value is StoredWaiver {
  if (!value || typeof value !== "object") return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.periodStart === "string" &&
    typeof entry.days === "number" &&
    typeof entry.amount === "string"
  );
}

export function parseWaivers(value: unknown): StoredWaiver[] {
  return Array.isArray(value) ? value.filter(isStoredWaiver) : [];
}

/**
 * Rebuilds the whole due from stored totals: per-period amounts at the rental's
 * own rates, minus any waiver on that period, then collections applied oldest
 * period first.
 *
 * `billedThrough` is the cutoff of the last generate/close. A close that stops
 * mid-period leaves a partial period, so callers always allow the partial.
 */
export function buildRentalDueView(input: {
  rentalStartDate: Date;
  period: CollectionPeriod;
  billedThrough: Date;
  rates: RentalRateFields;
  amountCollected: Prisma.Decimal;
  waivers?: unknown;
  now?: Date;
}): {
  periods: DuePeriodView[];
  amountDue: Prisma.Decimal;
  waiverAmount: Prisma.Decimal;
  outstanding: Prisma.Decimal;
  status: "PENDING" | "PARTIALLY_PAID" | "PAID" | "OVERDUE";
  oldestUnpaidPeriodEnd: Date;
} {
  const periods = buildDuePeriods({
    startDate: input.rentalStartDate,
    period: input.period,
    throughDate: input.billedThrough,
    includePartial: true,
  });

  const waivers = new Map(
    parseWaivers(input.waivers).map((waiver) => [
      new Date(waiver.periodStart).toISOString(),
      waiver,
    ])
  );

  let remaining = input.amountCollected;
  let amountDue = new Prisma.Decimal(0);
  let waiverTotal = new Prisma.Decimal(0);
  let outstanding = new Prisma.Decimal(0);
  let oldestUnpaidPeriodEnd = input.billedThrough;
  let oldestUnpaidPeriodEndSet = false;

  const views = periods.map((period) => {
    const grossAmount = calculateDueAmount({
      period: input.period,
      periodStart: period.periodStart,
      periodEnd: period.periodEnd,
      rates: input.rates,
    });
    const waiver = waivers.get(period.periodStart.toISOString());
    const waiverDays = waiver?.days ?? 0;
    const waiverAmount = waiver
      ? Prisma.Decimal.min(toDecimal(waiver.amount), grossAmount)
      : new Prisma.Decimal(0);
    const amount = grossAmount.sub(waiverAmount);

    const paid = Prisma.Decimal.min(amount, remaining);
    remaining = remaining.sub(paid);
    const periodOutstanding = amount.sub(paid);

    amountDue = amountDue.add(amount);
    waiverTotal = waiverTotal.add(waiverAmount);
    outstanding = outstanding.add(periodOutstanding);
    if (!oldestUnpaidPeriodEndSet && periodOutstanding.gt(0)) {
      oldestUnpaidPeriodEnd = period.periodEnd;
      oldestUnpaidPeriodEndSet = true;
    }

    return {
      ...period,
      grossAmount,
      waiverDays,
      waiverAmount,
      amount,
      paid,
      outstanding: periodOutstanding,
      status: deriveDueStatus({
        amountCollected: paid,
        outstandingAmount: periodOutstanding,
        dueDate: period.periodEnd,
        now: input.now,
      }),
    };
  });

  return {
    periods: views,
    amountDue,
    waiverAmount: waiverTotal,
    outstanding,
    status: deriveDueStatus({
      amountCollected: input.amountCollected,
      outstandingAmount: outstanding,
      dueDate: oldestUnpaidPeriodEnd,
      now: input.now,
    }),
    oldestUnpaidPeriodEnd,
  };
}

/**
 * Builds deterministic, non-overlapping billing periods.
 *
 * A period is generated only when it has completed on or before `throughDate`.
 * With `includePartial`, the unfinished period is appended from its start up to
 * `throughDate`, so rental close can bill the days actually used.
 */
export function buildDuePeriods(input: {
  startDate: Date;
  period: CollectionPeriod;
  throughDate: Date;
  maxPeriods?: number;
  includePartial?: boolean;
}): DuePeriod[] {
  const { startDate, period, throughDate } = input;
  const maxPeriods = input.maxPeriods ?? 1000;
  const periods: DuePeriod[] = [];

  for (let index = 0; index < maxPeriods; index += 1) {
    const periodStart = periodStartFor(startDate, period, index);
    const periodEnd = periodStartFor(startDate, period, index + 1);
    if (periodEnd.getTime() > throughDate.getTime()) break;

    periods.push({ periodStart, periodEnd });
  }

  if (input.includePartial) {
    const partialStart = periods.length
      ? periods[periods.length - 1].periodEnd
      : startDate;
    if (partialStart.getTime() < throughDate.getTime()) {
      periods.push({ periodStart: partialStart, periodEnd: throughDate });
    }
  }

  return periods;
}

export function daysInPeriod(periodStart: Date, periodEnd: Date): number {
  // A started day is billable.
  return Math.ceil(
    (periodEnd.getTime() - periodStart.getTime()) / MS_PER_DAY
  );
}

export type RentalRateFields = {
  dailyRate: unknown;
  weeklyRate?: unknown;
  fortnightlyRate?: unknown;
  monthlyRate?: unknown;
};

/**
 * Amount for one due period.
 *
 * Convention:
 * - WEEKLY uses weeklyRate for a full 7-day period.
 * - FORTNIGHTLY uses fortnightlyRate for a full 14-day period.
 * - MONTHLY uses monthlyRate for a full calendar-month period.
 * - Anything else falls back to dailyRate * number of days in the period.
 *
 * Calendar-month and 30-day billing are deliberately not treated as identical:
 * monthly periods advance by UTC calendar month and the fallback uses actual
 * days in that calendar period.
 */
export function calculateDueAmount(input: {
  period: CollectionPeriod;
  periodStart: Date;
  periodEnd: Date;
  rates: RentalRateFields;
}): Prisma.Decimal {
  const { period, periodStart, periodEnd, rates } = input;
  const days = daysInPeriod(periodStart, periodEnd);

  if (period === "WEEKLY" && rates.weeklyRate != null && days === 7) {
    return toDecimal(rates.weeklyRate as string).toDecimalPlaces(2);
  }

  if (
    period === "FORTNIGHTLY" &&
    rates.fortnightlyRate != null &&
    days === 14
  ) {
    return toDecimal(rates.fortnightlyRate as string).toDecimalPlaces(2);
  }

  if (period === "MONTHLY" && rates.monthlyRate != null) {
    const fullMonthEnd = addMonthsUtc(periodStart, 1);
    if (fullMonthEnd.getTime() === periodEnd.getTime()) {
      return toDecimal(rates.monthlyRate as string).toDecimalPlaces(2);
    }
  }

  if (rates.dailyRate == null) {
    throw new AppError(
      "Rental has no daily rate and no matching period rate for due generation",
      409
    );
  }

  return toDecimal(rates.dailyRate as string)
    .mul(days)
    .toDecimalPlaces(2);
}

// Overdue is a calendar-day rule so a bill dated today is not overdue today.
function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function deriveDueStatus(input: {
  amountCollected: Prisma.Decimal;
  outstandingAmount: Prisma.Decimal;
  dueDate: Date;
  now?: Date;
}): "PENDING" | "PARTIALLY_PAID" | "PAID" | "OVERDUE" {
  const now = input.now ?? new Date();
  if (input.outstandingAmount.lte(0)) return "PAID";
  if (utcDay(input.dueDate) < utcDay(now)) return "OVERDUE";
  if (input.amountCollected.gt(0)) return "PARTIALLY_PAID";
  return "PENDING";
}
