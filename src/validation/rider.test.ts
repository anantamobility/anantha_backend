import { describe, expect, it } from "vitest";
import { createRiderSchema } from "./rider.js";

const base = {
  fullName: "Test Rider",
  phoneNumber: "9000000000",
  rentalType: "B2C",
  b2cMode: "INDIVIDUAL_RIDER",
};

describe("createRiderSchema b2cMode", () => {
  it("accepts a B2C individual rider", () => {
    expect(createRiderSchema.safeParse(base).success).toBe(true);
  });

  it("rejects the removed B2C AML_RIDER mode", () => {
    expect(
      createRiderSchema.safeParse({ ...base, b2cMode: "AML_RIDER" }).success
    ).toBe(false);
  });
});
