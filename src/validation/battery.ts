import { z } from "zod";

const optionalNullableString = (max: number) =>
  z.string().trim().min(1).max(max).nullable().optional();

const reasonSchema = z.string().trim().min(1).max(500).optional();

export const createBatterySchema = z
  .object({
    batteryNumber: z
      .string()
      .trim()
      .min(1, "batteryNumber is required")
      .max(100, "batteryNumber must be at most 100 characters"),
    modelNumber: optionalNullableString(100),
    brand: optionalNullableString(100),
    isActive: z.boolean().optional(),
  })
  .strict();

export const updateBatterySchema = z
  .object({
    modelNumber: optionalNullableString(100),
    brand: optionalNullableString(100),
    isActive: z.boolean().optional(),
  })
  .strict();

export const installBatterySchema = z
  .object({
    batteryId: z.uuid("batteryId must be a valid UUID"),
    vehicleId: z.uuid("vehicleId must be a valid UUID"),
    slot: z
      .number()
      .int("slot must be an integer")
      .min(1, "slot must be 1 or 2")
      .max(2, "slot must be 1 or 2"),
    reason: reasonSchema,
  })
  .strict();

export const removeBatterySchema = z
  .object({
    reason: reasonSchema,
  })
  .strict()
  .default({});

export type CreateBatteryInput = z.infer<typeof createBatterySchema>;
export type UpdateBatteryInput = z.infer<typeof updateBatterySchema>;
export type InstallBatteryInput = z.infer<typeof installBatterySchema>;
export type RemoveBatteryInput = z.infer<typeof removeBatterySchema>;
