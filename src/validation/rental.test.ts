import { describe, expect, it } from "vitest";
import {
  collectionPeriodSchema as rateCardCollectionPeriodSchema,
} from "./ratecard.js";
import { collectionPeriodSchema, createRentalSchema } from "./rental.js";

const CLIENT = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const RIDER = "9b2f0c8a-1d34-4e56-8f90-123456789abc";
const HUB = "9b2f0c8a-1d34-4e56-8f90-123456789abd";
const VEHICLE = "9b2f0c8a-1d34-4e56-8f90-123456789abe";
const RATE_CARD = "9b2f0c8a-1d34-4e56-8f90-123456789abf";

const base = {
  hubId: HUB,
  rateCardId: RATE_CARD,
  startDate: "2026-12-01",
  deposit: { amount: "5000", paymentMethod: "CASH" },
};

const b2c = {
  ...base,
  rentalType: "B2C",
  b2cMode: "INDIVIDUAL_RIDER",
  riderId: RIDER,
};

const b2b = {
  ...base,
  rentalType: "B2B",
  b2bRiderMgmt: "CLIENT_MANAGED",
  riderId: RIDER,
};

const issuePaths = (result: { error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.error?.issues.map((issue) => issue.path.join("."));

describe("createRentalSchema clientId", () => {
  it("accepts a B2C rental without a client", () => {
    const result = createRentalSchema.safeParse(b2c);
    expect(result.success).toBe(true);
    expect(result.data?.clientId).toBeUndefined();
  });

  it("accepts a B2C rental with a null client", () => {
    const result = createRentalSchema.safeParse({ ...b2c, clientId: null });
    expect(result.success).toBe(true);
    expect(result.data?.clientId).toBeNull();
  });

  it("rejects a client on a B2C rental", () => {
    const result = createRentalSchema.safeParse({ ...b2c, clientId: CLIENT });
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain("clientId");
  });

  it("requires a client for a B2B rental", () => {
    const result = createRentalSchema.safeParse(b2b);
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain("clientId");
  });

  it("requires a rider for a B2B rental", () => {
    const result = createRentalSchema.safeParse({
      ...b2b,
      clientId: CLIENT,
      riderId: undefined,
    });
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain("riderId");
  });

  it("accepts a B2B rental with a client", () => {
    expect(
      createRentalSchema.safeParse({ ...b2b, clientId: CLIENT }).success
    ).toBe(true);
  });
});

describe("createRentalSchema deposit", () => {
  it("requires a deposit block", () => {
    const { deposit: _deposit, ...withoutDeposit } = b2c;
    const result = createRentalSchema.safeParse(withoutDeposit);
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain("deposit");
  });

  it("accepts zero deposit without a payment method", () => {
    const result = createRentalSchema.safeParse({
      ...b2c,
      deposit: { amount: "0" },
    });
    expect(result.success).toBe(true);
    expect(result.data?.deposit.amount).toBe("0");
  });

  it("rejects a positive deposit without a payment method", () => {
    const result = createRentalSchema.safeParse({
      ...b2c,
      deposit: { amount: "3000" },
    });
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain("deposit.paymentMethod");
  });

  it("rejects unknown deposit fields", () => {
    const result = createRentalSchema.safeParse({
      ...b2c,
      deposit: { amount: "3000", paymentMethod: "CASH", extra: true },
    });
    expect(result.success).toBe(false);
  });

  it("rejects vehicleId on rental create", () => {
    expect(
      createRentalSchema.safeParse({ ...b2c, vehicleId: VEHICLE }).success
    ).toBe(false);
  });
});

describe("collectionPeriodSchema", () => {
  it("accepts FIFTEEN_DAYS on rentals and rate cards", () => {
    expect(collectionPeriodSchema.parse("FIFTEEN_DAYS")).toBe("FIFTEEN_DAYS");
    expect(rateCardCollectionPeriodSchema.parse("FIFTEEN_DAYS")).toBe(
      "FIFTEEN_DAYS"
    );
  });
});

describe("createRentalSchema b2cMode", () => {
  it("rejects the removed B2C AML_RIDER mode", () => {
    const result = createRentalSchema.safeParse({ ...b2c, b2cMode: "AML_RIDER" });
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toContain("b2cMode");
  });
});
