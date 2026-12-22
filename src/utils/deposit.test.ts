import { describe, expect, it } from "vitest";
import { Prisma } from "../generated/prisma/client.js";
import { depositSplit, refundableBalance } from "./deposit.js";

const dec = (value: string) => new Prisma.Decimal(value);

describe("deposit rules", () => {
  it("splits a 5000 deposit into 3000 non-refundable and 2000 refundable", () => {
    const split = depositSplit(dec("5000"));
    expect(split.nonRefundableAmount.toFixed(2)).toBe("3000.00");
    expect(split.refundableAmount.toFixed(2)).toBe("2000.00");
  });

  it("treats only the balance above 3000 as refundable", () => {
    expect(refundableBalance(dec("5000"), dec("3000")).toFixed(2)).toBe("2000.00");
    expect(refundableBalance(dec("3100"), dec("3000")).toFixed(2)).toBe("100.00");
    expect(refundableBalance(dec("3000"), dec("3000")).toFixed(2)).toBe("0.00");
    expect(refundableBalance(dec("2000"), dec("3000")).toFixed(2)).toBe("0.00");
  });
});
