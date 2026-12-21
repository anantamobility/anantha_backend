import { z } from "zod";

// Reuse the same field helpers / base shape ideas from vehicle create.
// We import createVehicleSchema and adjust it for Excel rows.
import { createVehicleSchema } from "./vehicle.js";

/**
 * One row from the Excel/CSV file.
 * Vehicles are created unassigned; tyres are omitted for v1.
 */
export const vehicleImportRowSchema = createVehicleSchema
  .omit({ tyres: true })
  .strict();

/**
 * The whole API body: a list of rows.
 * min(1) = at least one row
 * max(500) = don't allow huge accidental uploads in v1
 */
export const vehicleImportBodySchema = z
  .object({
    rows: z
      .array(vehicleImportRowSchema)
      .min(1, "rows must contain at least one row")
      .max(500, "rows cannot exceed 500"),
  })
  .strict();

// Types for TypeScript (other files will use these later)
export type VehicleImportRowInput = z.infer<typeof vehicleImportRowSchema>;
export type VehicleImportBody = z.infer<typeof vehicleImportBodySchema>;