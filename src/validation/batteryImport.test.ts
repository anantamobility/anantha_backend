import { describe, expect, it } from "vitest";
import { batteryImportBodySchema } from "./batteryImport.js";

const row = { batteryNumber: "BAT-0001", brand: "Exide", isActive: true };

describe("batteryImportBodySchema", () => {
  it("accepts a valid row", () => {
    expect(batteryImportBodySchema.safeParse({ rows: [row] }).success).toBe(true);
  });

  it("rejects an empty import", () => {
    expect(batteryImportBodySchema.safeParse({ rows: [] }).success).toBe(false);
  });

  it("reports a missing battery number on its row", () => {
    const result = batteryImportBodySchema.safeParse({
      rows: [row, { brand: "Exide" }],
    });
    expect(result.success).toBe(false);
    expect(
      result.error?.issues.map((issue) => issue.path.join("."))
    ).toContain("rows.1.batteryNumber");
  });

  it("rejects unknown fields", () => {
    const result = batteryImportBodySchema.safeParse({
      rows: [{ ...row, vehicleId: "x" }],
    });
    expect(result.success).toBe(false);
  });
});
