import { z } from "zod";
import { paginationQuerySchema, searchQuerySchema } from "./common.js";

export const rentalTypeSchema = z.enum(["B2C", "B2B"]);
export const b2cModeSchema = z.enum(["AML_RIDER", "INDIVIDUAL_RIDER"]);
export const b2bRiderMgmtSchema = z.enum(["CLIENT_MANAGED", "AML_MANAGED"]);
export const collectionPeriodSchema = z.enum([
  "WEEKLY",
  "MONTHLY",
]);
export const rentalStatusSchema = z.enum([
  "ACTIVE",
  "COMPLETED",
  "TERMINATED",
  "CANCELLED",
]);

const decimalString = z
  .union([z.string(), z.number()])
  .transform((value) => (typeof value === "number" ? String(value) : value.trim()));

function moneySchema(
  scale: number,
  label: string,
  options: { positive?: boolean } = {}
) {
  const pattern = new RegExp(`^\\d+(\\.\\d{1,${scale}})?$`);
  return decimalString
    .refine(
      (value) => pattern.test(value),
      `${label} must be a non-negative decimal with at most ${scale} decimal places`
    )
    .refine(
      (value) => Number(value) <= 9_999_999_999.99,
      `${label} is too large`
    )
    .refine(
      (value) => !options.positive || Number(value) > 0,
      `${label} must be greater than 0`
    );
}

const optionalNullableUuid = (field: string) =>
  z.uuid(`${field} must be a valid UUID`).nullable().optional();

const optionalNullableString = (max: number) =>
  z.string().trim().min(1).max(max).nullable().optional();

const createRentalBaseSchema = z
  .object({
    rentalType: rentalTypeSchema,
    b2cMode: b2cModeSchema.nullable().optional(),
    b2bRiderMgmt: b2bRiderMgmtSchema.nullable().optional(),
    clientId: optionalNullableUuid("clientId"),
    riderId: optionalNullableUuid("riderId"),
    hubId: z.uuid("hubId must be a valid UUID"),
    vehicleId: z.uuid("vehicleId must be a valid UUID"),
    rateCardId: z.uuid("rateCardId must be a valid UUID"),
    startDate: z.coerce.date(),
    notes: optionalNullableString(2000),
  })
  .strict();

function validateRentalClassification(
  value: {
    rentalType: "B2C" | "B2B";
    b2cMode?: "AML_RIDER" | "INDIVIDUAL_RIDER" | null;
    b2bRiderMgmt?: "CLIENT_MANAGED" | "AML_MANAGED" | null;
    clientId?: string | null;
    riderId?: string | null;
  },
  ctx: z.RefinementCtx
) {
  if (value.rentalType === "B2C") {
    if (!value.b2cMode) {
      ctx.addIssue({
        code: "custom",
        path: ["b2cMode"],
        message: "b2cMode is required for B2C rentals",
      });
    }
    if (value.b2bRiderMgmt) {
      ctx.addIssue({
        code: "custom",
        path: ["b2bRiderMgmt"],
        message: "b2bRiderMgmt is not applicable to B2C rentals",
      });
    }
    if (value.clientId) {
      ctx.addIssue({
        code: "custom",
        path: ["clientId"],
        message: "clientId is not applicable to B2C rentals",
      });
    }
    if (!value.riderId) {
      ctx.addIssue({
        code: "custom",
        path: ["riderId"],
        message: "riderId is required for B2C rentals",
      });
    }
  }

  if (value.rentalType === "B2B") {
    if (!value.b2bRiderMgmt) {
      ctx.addIssue({
        code: "custom",
        path: ["b2bRiderMgmt"],
        message: "b2bRiderMgmt is required for B2B rentals",
      });
    }
    if (!value.clientId) {
      ctx.addIssue({
        code: "custom",
        path: ["clientId"],
        message: "clientId is required for B2B rentals",
      });
    }
    if (!value.riderId) {
      ctx.addIssue({
        code: "custom",
        path: ["riderId"],
        message: "riderId is required for B2B rentals",
      });
    }
    if (value.b2cMode) {
      ctx.addIssue({
        code: "custom",
        path: ["b2cMode"],
        message: "b2cMode is not applicable to B2B rentals",
      });
    }
  }

}

export const createRentalSchema = createRentalBaseSchema.superRefine(
  validateRentalClassification
);

export const listRentalsQuerySchema = paginationQuerySchema
  .extend(searchQuerySchema.shape)
  .extend({
    rentalType: rentalTypeSchema.optional(),
    status: rentalStatusSchema.optional(),
    clientId: z.uuid("clientId must be a valid UUID").optional(),
    riderId: z.uuid("riderId must be a valid UUID").optional(),
    hubId: z.uuid("hubId must be a valid UUID").optional(),
    collectionPeriod: collectionPeriodSchema.optional(),
    sortBy: z
      .enum([
        "rentalNumber",
        "startDate",
        "status",
        "createdAt",
        "updatedAt",
      ])
      .default("createdAt"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
  });

const refundSchema = z
  .object({
    amount: moneySchema(2, "amount", { positive: true }),
    reference: z.string().trim().min(1).max(200).optional(),
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict();

export const closeRentalSchema = z
  .object({
    depositRefund: refundSchema.nullable().optional(),
    notes: z.string().trim().min(1).max(2000).optional(),
  })
  .strict()
  .default({});

export type CreateRentalInput = z.infer<typeof createRentalSchema>;
export type ListRentalsQuery = z.infer<typeof listRentalsQuerySchema>;
export type CloseRentalInput = z.infer<typeof closeRentalSchema>;
export type CollectionPeriod = z.infer<typeof collectionPeriodSchema>;
