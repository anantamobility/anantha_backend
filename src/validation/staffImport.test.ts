import { describe, expect, it } from "vitest";
import { staffImportBodySchema } from "./staffImport.js";

const row = {
  fullName: "Anita Rao",
  gender: "FEMALE",
  phoneNumber: "9876543210",
  roleName: "SUPERVISOR",
};

describe("staffImportBodySchema", () => {
  it("accepts a row with only the required fields", () => {
    expect(staffImportBodySchema.safeParse({ rows: [row] }).success).toBe(true);
  });

  it("rejects an empty import", () => {
    expect(staffImportBodySchema.safeParse({ rows: [] }).success).toBe(false);
  });

  it("reports the failing row and field", () => {
    const result = staffImportBodySchema.safeParse({
      rows: [row, { ...row, phoneNumber: "abc" }],
    });
    expect(result.success).toBe(false);
    expect(
      result.error?.issues.map((issue) => issue.path.join("."))
    ).toContain("rows.1.phoneNumber");
  });

  it("rejects unknown fields", () => {
    const result = staffImportBodySchema.safeParse({
      rows: [{ ...row, password: "secret" }],
    });
    expect(result.success).toBe(false);
  });
});
