import { describe, expect, it } from "vitest";
import {
  approvalDecisionSchema,
  listApprovalsQuerySchema,
  rentalDepositShortfallRequestSchema,
} from "./approval.js";

const CLIENT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const RIDER = "9b2f0c8a-1d34-4e56-8f90-123456789abc";
const HUB = "9b2f0c8a-1d34-4e56-8f90-123456789abd";
const VEHICLE = "9b2f0c8a-1d34-4e56-8f90-123456789abe";
const RATE_CARD = "9b2f0c8a-1d34-4e56-8f90-123456789abf";

const request = {
  rentalType: "B2C",
  b2cMode: "INDIVIDUAL_RIDER",
  riderId: RIDER,
  hubId: HUB,
  rateCardId: RATE_CARD,
  startDate: "2026-12-01",
  deposit: { amount: "3000", paymentMethod: "CASH" },
  reason: "Rider paid partial deposit",
};

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join("."));

describe("rentalDepositShortfallRequestSchema", () => {
  it("accepts a partial deposit request", () => {
    const result = rentalDepositShortfallRequestSchema.safeParse(request);
    expect(result.success).toBe(true);
    expect(result.data?.deposit.amount).toBe("3000");
  });

  it("accepts zero deposit without a payment method", () => {
    const result = rentalDepositShortfallRequestSchema.safeParse({
      ...request,
      deposit: { amount: "0" },
    });
    expect(result.success).toBe(true);
  });

  it("rejects missing deposit and invalid classification", () => {
    const { deposit: _deposit, ...withoutDeposit } = request;
    const missing = rentalDepositShortfallRequestSchema.safeParse(withoutDeposit);
    expect(missing.success).toBe(false);
    expect(issuePaths(missing)).toContain("deposit");

    const invalid = rentalDepositShortfallRequestSchema.safeParse({
      ...request,
      clientId: CLIENT,
    });
    expect(invalid.success).toBe(false);
    expect(issuePaths(invalid)).toContain("clientId");
  });

  it("rejects unknown fields and vehicleId", () => {
    expect(
      rentalDepositShortfallRequestSchema.safeParse({
        ...request,
        approved: true,
      }).success
    ).toBe(false);
    expect(
      rentalDepositShortfallRequestSchema.safeParse({
        ...request,
        vehicleId: VEHICLE,
      }).success
    ).toBe(false);
  });
});

describe("approvalDecisionSchema", () => {
  it("defaults to an empty decision and accepts a note", () => {
    expect(approvalDecisionSchema.parse(undefined)).toEqual({});
    expect(approvalDecisionSchema.parse({ note: "checked" })).toEqual({
      note: "checked",
    });
  });

  it("rejects empty and unknown fields", () => {
    expect(approvalDecisionSchema.safeParse({ note: " " }).success).toBe(false);
    expect(approvalDecisionSchema.safeParse({ status: "APPROVED" }).success).toBe(
      false
    );
  });
});

describe("listApprovalsQuerySchema", () => {
  it("parses filters and defaults pagination", () => {
    const result = listApprovalsQuerySchema.parse({
      status: "PENDING",
      type: "RENTAL_DEPOSIT_SHORTFALL",
    });
    expect(result.page).toBe(1);
    expect(result.limit).toBe(20);
    expect(result.status).toBe("PENDING");
  });

  it("rejects unknown status and removed CANCELLED status", () => {
    expect(listApprovalsQuerySchema.safeParse({ status: "OPEN" }).success).toBe(
      false
    );
    expect(
      listApprovalsQuerySchema.safeParse({ status: "CANCELLED" }).success
    ).toBe(false);
  });
});
