import { describe, expect, it } from "vitest";
import {
  buildDuePeriods,
  buildRentalDueView,
  calculateDueAmount,
  daysInPeriod,
  deriveDueStatus,
  periodStartFor,
  toDecimal,
} from "./rental-schedule.js";

const d = (iso: string) => new Date(iso);
const START = d("2026-11-01T00:00:00Z");

function spans(periods: { periodStart: Date; periodEnd: Date }[]) {
  return periods.map(
    (p) => `${p.periodStart.toISOString()}..${p.periodEnd.toISOString()}`
  );
}

describe("buildDuePeriods", () => {
  it("tiles weekly periods in 7-day steps and stops at throughDate", () => {
    const periods = buildDuePeriods({
      startDate: START,
      period: "WEEKLY",
      throughDate: d("2026-12-01T00:00:00Z"),
    });

    expect(spans(periods)).toEqual([
      "2026-11-01T00:00:00.000Z..2026-11-08T00:00:00.000Z",
      "2026-11-08T00:00:00.000Z..2026-11-15T00:00:00.000Z",
      "2026-11-15T00:00:00.000Z..2026-11-22T00:00:00.000Z",
      "2026-11-22T00:00:00.000Z..2026-11-29T00:00:00.000Z",
    ]);
  });

  it("tiles fortnightly periods in 14-day steps", () => {
    const periods = buildDuePeriods({
      startDate: START,
      period: "FORTNIGHTLY",
      throughDate: d("2026-11-30T00:00:00Z"),
    });

    expect(spans(periods)).toEqual([
      "2026-11-01T00:00:00.000Z..2026-11-15T00:00:00.000Z",
      "2026-11-15T00:00:00.000Z..2026-11-29T00:00:00.000Z",
    ]);
  });

  it("includes a period whose end equals throughDate, excludes one millisecond later", () => {
    const onBoundary = buildDuePeriods({
      startDate: START,
      period: "WEEKLY",
      throughDate: d("2026-11-08T00:00:00Z"),
    });
    const oneMsBefore = buildDuePeriods({
      startDate: START,
      period: "WEEKLY",
      throughDate: new Date(d("2026-11-08T00:00:00Z").getTime() - 1),
    });

    expect(onBoundary).toHaveLength(1);
    expect(oneMsBefore).toHaveLength(0);
  });

  it("clamps calendar months without drifting from the original start day", () => {
    const periods = buildDuePeriods({
      startDate: d("2026-01-31T00:00:00Z"),
      period: "MONTHLY",
      throughDate: d("2026-04-01T00:00:00Z"),
    });

    expect(spans(periods)).toEqual([
      "2026-01-31T00:00:00.000Z..2026-02-28T00:00:00.000Z",
      "2026-02-28T00:00:00.000Z..2026-03-31T00:00:00.000Z",
    ]);
  });

  it("appends the partial period only when includePartial is set", () => {
    const full = buildDuePeriods({
      startDate: START,
      period: "WEEKLY",
      throughDate: d("2026-11-10T00:00:00Z"),
    });
    const withPartial = buildDuePeriods({
      startDate: START,
      period: "WEEKLY",
      throughDate: d("2026-11-10T00:00:00Z"),
      includePartial: true,
    });

    expect(spans(full)).toEqual([
      "2026-11-01T00:00:00.000Z..2026-11-08T00:00:00.000Z",
    ]);
    expect(spans(withPartial)).toEqual([
      "2026-11-01T00:00:00.000Z..2026-11-08T00:00:00.000Z",
      "2026-11-08T00:00:00.000Z..2026-11-10T00:00:00.000Z",
    ]);
  });

  it("emits no zero-length partial when throughDate lands on a boundary", () => {
    const periods = buildDuePeriods({
      startDate: START,
      period: "WEEKLY",
      throughDate: d("2026-11-08T00:00:00Z"),
      includePartial: true,
    });

    expect(periods).toHaveLength(1);
  });

  it("emits a partial period when no full period has completed", () => {
    const periods = buildDuePeriods({
      startDate: START,
      period: "WEEKLY",
      throughDate: d("2026-11-03T00:00:00Z"),
      includePartial: true,
    });

    expect(spans(periods)).toEqual([
      "2026-11-01T00:00:00.000Z..2026-11-03T00:00:00.000Z",
    ]);
  });
});

describe("periodStartFor", () => {
  it("keeps monthly starts on the original day after a short month", () => {
    expect(
      periodStartFor(d("2026-01-31T00:00:00Z"), "MONTHLY", 2).toISOString()
    ).toBe("2026-03-31T00:00:00.000Z");
  });
});

describe("daysInPeriod", () => {
  it("counts a started day as a full day", () => {
    expect(daysInPeriod(d("2026-11-08T00:00:00Z"), d("2026-11-09T12:00:00Z"))).toBe(2);
  });
});

describe("calculateDueAmount", () => {
  const rates = {
    dailyRate: "200",
    weeklyRate: "1200",
    fortnightlyRate: "5000",
    monthlyRate: "3000",
  };

  it("charges the weekly rate for a full 7-day period", () => {
    const amount = calculateDueAmount({
      period: "WEEKLY",
      periodStart: d("2026-11-01T00:00:00Z"),
      periodEnd: d("2026-11-08T00:00:00Z"),
      rates,
    });

    expect(amount.toFixed(2)).toBe("1200.00");
  });

  it("charges the daily rate for a partial week", () => {
    const amount = calculateDueAmount({
      period: "WEEKLY",
      periodStart: d("2026-11-08T00:00:00Z"),
      periodEnd: d("2026-11-09T12:00:00Z"),
      rates,
    });

    expect(amount.toFixed(2)).toBe("400.00");
  });

  it("falls back to the daily rate when no weekly rate is set", () => {
    const amount = calculateDueAmount({
      period: "WEEKLY",
      periodStart: d("2026-11-01T00:00:00Z"),
      periodEnd: d("2026-11-08T00:00:00Z"),
      rates: { ...rates, weeklyRate: null },
    });

    expect(amount.toFixed(2)).toBe("1400.00");
  });

  it("charges the fortnightly rate only for a full 14-day period", () => {
    const full = calculateDueAmount({
      period: "FORTNIGHTLY",
      periodStart: d("2026-11-01T00:00:00Z"),
      periodEnd: d("2026-11-15T00:00:00Z"),
      rates,
    });
    const short = calculateDueAmount({
      period: "FORTNIGHTLY",
      periodStart: d("2026-11-01T00:00:00Z"),
      periodEnd: d("2026-11-08T00:00:00Z"),
      rates,
    });

    expect(full.toFixed(2)).toBe("5000.00");
    expect(short.toFixed(2)).toBe("1400.00");
  });

  it("charges the monthly rate only for a full calendar month", () => {
    const full = calculateDueAmount({
      period: "MONTHLY",
      periodStart: d("2026-01-31T00:00:00Z"),
      periodEnd: d("2026-02-28T00:00:00Z"),
      rates,
    });
    const partial = calculateDueAmount({
      period: "MONTHLY",
      periodStart: d("2026-02-01T00:00:00Z"),
      periodEnd: d("2026-02-15T00:00:00Z"),
      rates,
    });

    expect(full.toFixed(2)).toBe("3000.00");
    expect(partial.toFixed(2)).toBe("2800.00");
  });

  it("rejects a partial period when the rental has no daily rate", () => {
    expect(() =>
      calculateDueAmount({
        period: "MONTHLY",
        periodStart: d("2026-02-01T00:00:00Z"),
        periodEnd: d("2026-02-15T00:00:00Z"),
        rates: { dailyRate: null },
      })
    ).toThrow(/no daily rate/i);
  });
});

describe("buildRentalDueView", () => {
  const rates = {
    dailyRate: "200",
    weeklyRate: "1200",
    fortnightlyRate: "5000",
    monthlyRate: "3000",
  };

  it("bills two full weeks then the partial days at the daily rate", () => {
    const view = buildRentalDueView({
      rentalStartDate: START,
      period: "WEEKLY",
      billedThrough: d("2026-11-17T00:00:00Z"),
      rates,
      amountCollected: toDecimal(0),
    });

    expect(spans(view.periods)).toEqual([
      "2026-11-01T00:00:00.000Z..2026-11-08T00:00:00.000Z",
      "2026-11-08T00:00:00.000Z..2026-11-15T00:00:00.000Z",
      "2026-11-15T00:00:00.000Z..2026-11-17T00:00:00.000Z",
    ]);
    expect(view.amountDue.toFixed(2)).toBe("2800.00");
    expect(view.periods.map((p) => p.amount.toFixed(2))).toEqual([
      "1200.00",
      "1200.00",
      "400.00",
    ]);
  });

  it("applies collections to the oldest period first", () => {
    const view = buildRentalDueView({
      rentalStartDate: START,
      period: "WEEKLY",
      billedThrough: d("2026-11-15T00:00:00Z"),
      rates,
      amountCollected: toDecimal(1500),
      now: d("2026-11-10T00:00:00Z"),
    });

    expect(view.periods.map((p) => p.outstanding.toFixed(2))).toEqual([
      "0.00",
      "900.00",
    ]);
    expect(view.periods.map((p) => p.status)).toEqual([
      "PAID",
      "PARTIALLY_PAID",
    ]);
    expect(view.outstanding.toFixed(2)).toBe("900.00");
    expect(view.oldestUnpaidPeriodEnd.toISOString()).toBe("2026-11-15T00:00:00.000Z");
  });

  it("marks the due OVERDUE when the first unpaid period has ended", () => {
    const view = buildRentalDueView({
      rentalStartDate: START,
      period: "WEEKLY",
      billedThrough: d("2026-11-15T00:00:00Z"),
      rates,
      amountCollected: toDecimal(0),
      now: d("2026-11-15T00:00:01Z"),
    });

    expect(view.status).toBe("OVERDUE");
    expect(view.oldestUnpaidPeriodEnd.toISOString()).toBe("2026-11-08T00:00:00.000Z");
  });

  it("is PAID when the collection covers every period", () => {
    const view = buildRentalDueView({
      rentalStartDate: START,
      period: "WEEKLY",
      billedThrough: d("2026-11-15T00:00:00Z"),
      rates,
      amountCollected: toDecimal(2400),
      now: d("2026-12-01T00:00:00Z"),
    });

    expect(view.outstanding.toFixed(2)).toBe("0.00");
    expect(view.status).toBe("PAID");
    expect(view.oldestUnpaidPeriodEnd.toISOString()).toBe("2026-11-15T00:00:00.000Z");
  });
});

describe("buildRentalDueView waivers", () => {
  const rates = {
    dailyRate: "200",
    weeklyRate: "1200",
    fortnightlyRate: "5000",
    monthlyRate: "3000",
  };

  it("subtracts the waiver from only the waived period", () => {
    const view = buildRentalDueView({
      rentalStartDate: START,
      period: "WEEKLY",
      billedThrough: d("2026-11-15T00:00:00Z"),
      rates,
      amountCollected: toDecimal(0),
      waivers: [
        { periodStart: "2026-11-08T00:00:00.000Z", days: 2, amount: "400.00" },
      ],
      now: d("2026-11-10T00:00:00Z"),
    });

    expect(view.periods.map((p) => p.grossAmount.toFixed(2))).toEqual([
      "1200.00",
      "1200.00",
    ]);
    expect(view.periods.map((p) => p.waiverAmount.toFixed(2))).toEqual([
      "0.00",
      "400.00",
    ]);
    expect(view.periods.map((p) => p.amount.toFixed(2))).toEqual([
      "1200.00",
      "800.00",
    ]);
    expect(view.amountDue.toFixed(2)).toBe("2000.00");
    expect(view.waiverAmount.toFixed(2)).toBe("400.00");
    expect(view.outstanding.toFixed(2)).toBe("2000.00");
  });

  it("caps a full-week waiver at the period gross", () => {
    const view = buildRentalDueView({
      rentalStartDate: START,
      period: "WEEKLY",
      billedThrough: d("2026-11-08T00:00:00Z"),
      rates,
      amountCollected: toDecimal(0),
      waivers: [
        { periodStart: "2026-11-01T00:00:00.000Z", days: 7, amount: "1400.00" },
      ],
      now: d("2026-11-02T00:00:00Z"),
    });

    expect(view.periods[0].waiverAmount.toFixed(2)).toBe("1200.00");
    expect(view.periods[0].amount.toFixed(2)).toBe("0.00");
    expect(view.amountDue.toFixed(2)).toBe("0.00");
    expect(view.status).toBe("PAID");
  });

  it("ignores malformed waiver entries", () => {
    const view = buildRentalDueView({
      rentalStartDate: START,
      period: "WEEKLY",
      billedThrough: d("2026-11-08T00:00:00Z"),
      rates,
      amountCollected: toDecimal(0),
      waivers: [{ periodStart: 1, days: "two", amount: null }],
      now: d("2026-11-02T00:00:00Z"),
    });

    expect(view.periods[0].waiverAmount.toFixed(2)).toBe("0.00");
    expect(view.amountDue.toFixed(2)).toBe("1200.00");
  });
});

describe("deriveDueStatus", () => {
  const now = d("2026-11-20T00:00:00Z");
  const base = {
    amountCollected: toDecimal(0),
    outstandingAmount: toDecimal(100),
    dueDate: d("2026-11-25T00:00:00Z"),
    now,
  };

  it("is PAID when nothing is outstanding, even past due", () => {
    expect(
      deriveDueStatus({
        ...base,
        dueDate: d("2026-11-01T00:00:00Z"),
        amountCollected: toDecimal(100),
        outstandingAmount: toDecimal(0),
      })
    ).toBe("PAID");
  });

  it("is OVERDUE when the due date has passed", () => {
    expect(
      deriveDueStatus({ ...base, dueDate: d("2026-11-19T00:00:00Z") })
    ).toBe("OVERDUE");
  });

  it("is PENDING on the due date itself", () => {
    expect(deriveDueStatus({ ...base, dueDate: now })).toBe("PENDING");
  });

  it("is PENDING later on the due date", () => {
    expect(
      deriveDueStatus({
        ...base,
        dueDate: d("2026-11-20T00:00:00Z"),
        now: d("2026-11-20T23:59:59Z"),
      })
    ).toBe("PENDING");
  });

  it("is PARTIALLY_PAID when something is collected and not yet due", () => {
    expect(
      deriveDueStatus({
        ...base,
        amountCollected: toDecimal(40),
        outstandingAmount: toDecimal(60),
      })
    ).toBe("PARTIALLY_PAID");
  });

  it("is PENDING when nothing is collected and not yet due", () => {
    expect(deriveDueStatus(base)).toBe("PENDING");
  });
});
