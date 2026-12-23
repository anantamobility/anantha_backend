import { describe, expect, it } from "vitest";
import { generatePayStatementSchema } from "./payStatement.js";

const RENTAL = "9b2f0c8a-1d34-4e56-8f90-123456789abf";
const RIDER = "9b2f0c8a-1d34-4e56-8f90-123456789abc";

const base = {
  riderId: RIDER,
  periodStart: "2026-12-07",
  grossCredits: "5000",
};

describe("generatePayStatementSchema", () => {
  it("requires the rental", () => {
    const result = generatePayStatementSchema.safeParse(base);
    expect(result.success).toBe(false);
    expect(
      result.error?.issues.map((issue) => issue.path.join("."))
    ).toContain("rentalId");
  });

  it("accepts a statement with a rental", () => {
    expect(
      generatePayStatementSchema.safeParse({ ...base, rentalId: RENTAL }).success
    ).toBe(true);
  });

  it("accepts a manual rent deduction", () => {
    const result = generatePayStatementSchema.safeParse({
      ...base,
      rentalId: RENTAL,
      manualDeductions: [
        {
          lineType: "RENT_DEDUCTION",
          amount: "100",
          description: "Manual rent deduction",
          rentalId: RENTAL,
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects depositId on a rent deduction", () => {
    const result = generatePayStatementSchema.safeParse({
      ...base,
      rentalId: RENTAL,
      manualDeductions: [
        {
          lineType: "RENT_DEDUCTION",
          amount: "100",
          description: "Manual rent deduction",
          depositId: RIDER,
        },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("requires depositId on a deposit deduction", () => {
    const result = generatePayStatementSchema.safeParse({
      ...base,
      rentalId: RENTAL,
      manualDeductions: [
        {
          lineType: "DEPOSIT_DEDUCTION",
          amount: "100",
          description: "Deposit top-up",
        },
      ],
    });
    expect(result.success).toBe(false);
  });
});
