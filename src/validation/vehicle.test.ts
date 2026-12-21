import { describe, expect, it } from "vitest";
import {
  assignHubVehiclesSchema,
  createVehicleSchema,
  updateVehicleSchema,
} from "./vehicle.js";
import { vehicleImportRowSchema } from "./vehicleImport.js";

const HUB = "0199f5a0-0000-7000-8000-000000000001";
const VEHICLE_A = "0199f5a0-0000-7000-8000-000000000011";
const VEHICLE_B = "0199f5a0-0000-7000-8000-000000000012";

describe("vehicle hub validation", () => {
  it("rejects hub fields on create and update", () => {
    for (const field of ["hubId", "assignedHubId", "baseLocationId"]) {
      expect(
        createVehicleSchema.safeParse({ registrationNumber: "KA01AB1234", [field]: HUB }).success
      ).toBe(false);
      expect(updateVehicleSchema.safeParse({ [field]: HUB }).success).toBe(false);
    }
  });

  it("accepts a strict create body without hub fields", () => {
    expect(createVehicleSchema.safeParse({ registrationNumber: "KA01AB1234" }).success).toBe(
      true
    );
  });

  it("validates bulk assignment vehicle ids", () => {
    expect(assignHubVehiclesSchema.safeParse({ vehicleIds: [VEHICLE_A, VEHICLE_B] }).success).toBe(
      true
    );
    expect(assignHubVehiclesSchema.safeParse({ vehicleIds: [] }).success).toBe(false);
    expect(assignHubVehiclesSchema.safeParse({ vehicleIds: [VEHICLE_A, VEHICLE_A] }).success).toBe(
      false
    );
    expect(
      assignHubVehiclesSchema.safeParse({ vehicleIds: [VEHICLE_A], hubId: HUB }).success
    ).toBe(false);
  });

  it("rejects hubCode and hub fields on import rows", () => {
    for (const field of ["hubCode", "hubId", "assignedHubId", "baseLocationId"]) {
      expect(
        vehicleImportRowSchema.safeParse({ registrationNumber: "KA01AB1234", [field]: HUB })
          .success
      ).toBe(false);
    }
    expect(vehicleImportRowSchema.safeParse({ registrationNumber: "KA01AB1234" }).success).toBe(
      true
    );
  });
});
