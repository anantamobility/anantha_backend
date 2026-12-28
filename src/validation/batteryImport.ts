import { z } from "zod";
import { createBatterySchema } from "./battery.js";

/** Battery import is create-only; batteries are created uninstalled. */
export const batteryImportRowSchema = createBatterySchema;

export const batteryImportBodySchema = z
  .object({
    rows: z
      .array(batteryImportRowSchema)
      .min(1, "rows must contain at least one row")
      .max(500, "rows cannot exceed 500"),
  })
  .strict();

export type BatteryImportRowInput = z.infer<typeof batteryImportRowSchema>;
export type BatteryImportBody = z.infer<typeof batteryImportBodySchema>;
