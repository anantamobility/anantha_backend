import { z } from "zod";
import {
  addressSchema,
  genderSchema,
  paginationQuerySchema,
  pastDateSchema,
  searchQuerySchema,
} from "./common.js";

export const riderStatusSchema = z.enum([
  "ONBOARDING",
  "ACTIVE",
  "SUSPENDED",
  "INACTIVE",
  "TERMINATED",
]);

export const rentalTypeSchema = z.enum(["B2C", "B2B"]);
export const b2cModeSchema = z.enum(["AML_RIDER", "INDIVIDUAL_RIDER"]);
export const b2bRiderMgmtSchema = z.enum(["CLIENT_MANAGED", "AML_MANAGED"]);
export const documentTypeSchema = z.enum([
  "ID_PROOF",
  "ADDRESS_PROOF",
  "DRIVING_LICENSE",
  "VEHICLE_PERMIT",
  "INSURANCE",
  "REGISTRATION",
  "CONTRACT",
  "PVC",
  "BGV",
  "OTHER",
]);

const optionalNullableUuid = (field: string) =>
  z.uuid(`${field} must be a valid UUID`).nullable().optional();

const optionalNullableString = (max: number) =>
  z.string().trim().min(1).max(max).nullable().optional();

const moneyString = z
  .union([z.string(), z.number()])
  .transform((value) => (typeof value === "number" ? String(value) : value.trim()))
  .refine(
    (value) => /^\d+(\.\d{1,2})?$/.test(value),
    "securityDepositAmount must be a non-negative decimal with at most 2 decimal places"
  );

const phoneNumberSchema = z
  .string()
  .trim()
  .regex(
    /^\+?[0-9]{7,15}$/,
    "phoneNumber must contain 7 to 15 digits, optionally prefixed with +"
  );

const optionalPhoneNumber = phoneNumberSchema.nullable().optional();

const emailSchema = z
  .string()
  .trim()
  .max(254)
  .email("email must be a valid email address")
  .nullable()
  .optional();

const riderBaseShape = {
  fullName: z.string().trim().min(1, "fullName is required").max(150),
  dateOfBirth: pastDateSchema,
  gender: genderSchema.nullable().optional(),
  address: addressSchema,
  emergencyContactName: optionalNullableString(150),
  emergencyContactPhone: optionalPhoneNumber,
  aadharNumber: optionalNullableString(20),
  panNumber: optionalNullableString(20),
  licenseNumber: optionalNullableString(30),
  medicalReportExpiryDate: z.coerce.date().nullable().optional(),
  agreementDate: z.coerce.date().nullable().optional(),
  policeVerificationValidUpto: z.coerce.date().nullable().optional(),
  backgroundVerificationExpiryDate: z.coerce.date().nullable().optional(),
  dateOfLastWorkingDay: z.coerce.date().nullable().optional(),
  bankName: optionalNullableString(100),
  branch: optionalNullableString(100),
  securityDepositAmount: moneyString.nullable().optional(),
  rentalType: rentalTypeSchema,
  b2cMode: b2cModeSchema.nullable().optional(),
  b2bRiderMgmt: b2bRiderMgmtSchema.nullable().optional(),
  clientId: optionalNullableUuid("clientId"),
  hubId: optionalNullableUuid("hubId"),
};

function validateClassification(
  value: {
    rentalType?: "B2C" | "B2B" | null;
    b2cMode?: "AML_RIDER" | "INDIVIDUAL_RIDER" | null;
    b2bRiderMgmt?: "CLIENT_MANAGED" | "AML_MANAGED" | null;
    clientId?: string | null;
  },
  ctx: z.RefinementCtx
) {
  if (value.rentalType === "B2C") {
    if (!value.b2cMode) {
      ctx.addIssue({
        code: "custom",
        path: ["b2cMode"],
        message: "b2cMode is required for B2C riders",
      });
    }
    if (value.b2bRiderMgmt) {
      ctx.addIssue({
        code: "custom",
        path: ["b2bRiderMgmt"],
        message: "b2bRiderMgmt is not applicable to B2C riders",
      });
    }
  }

  if (value.rentalType === "B2B") {
    if (!value.b2bRiderMgmt) {
      ctx.addIssue({
        code: "custom",
        path: ["b2bRiderMgmt"],
        message: "b2bRiderMgmt is required for B2B riders",
      });
    }
    if (!value.clientId) {
      ctx.addIssue({
        code: "custom",
        path: ["clientId"],
        message: "clientId is required for B2B riders",
      });
    }
    if (value.b2cMode) {
      ctx.addIssue({
        code: "custom",
        path: ["b2cMode"],
        message: "b2cMode is not applicable to B2B riders",
      });
    }
  }
}

export const createRiderSchema = z
  .object({
    ...riderBaseShape,
    phoneNumber: phoneNumberSchema,
    email: emailSchema,
  })
  .strict()
  .superRefine(validateClassification);

export const updateRiderSchema = z
  .object(riderBaseShape)
  .partial()
  .strict();

export const listRidersQuerySchema = paginationQuerySchema
  .extend(searchQuerySchema.shape)
  .extend({
    status: riderStatusSchema.optional(),
    rentalType: rentalTypeSchema.optional(),
    b2cMode: b2cModeSchema.optional(),
    b2bRiderMgmt: b2bRiderMgmtSchema.optional(),
    clientId: z.uuid("clientId must be a valid UUID").optional(),
    hubId: z.uuid("hubId must be a valid UUID").optional(),
    sortBy: z
      .enum([
        "fullName",
        "riderCode",
        "status",
        "rentalType",
        "createdAt",
        "updatedAt",
      ])
      .default("createdAt"),
    sortOrder: z.enum(["asc", "desc"]).default("desc"),
  });

export const changeRiderStatusSchema = z
  .object({
    status: riderStatusSchema,
    reason: z.string().trim().min(1).max(500).optional(),
    notes: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();

export const riderDocumentMetadataSchema = z
  .object({
    documentType: documentTypeSchema,
    title: z.string().trim().min(1, "title is required").max(200),
    issueDate: z.coerce.date().nullable().optional(),
    expiryDate: z.coerce.date().nullable().optional(),
    notes: z.string().trim().min(1).max(1000).optional(),
  })
  .strict();

export const listRiderDocumentsQuerySchema = paginationQuerySchema.extend({
  documentType: documentTypeSchema.optional(),
});

export const riderDocumentParamSchema = z.object({
  id: z.uuid("id must be a valid UUID"),
  documentId: z.uuid("documentId must be a valid UUID"),
});

export type CreateRiderInput = z.infer<typeof createRiderSchema>;
export type UpdateRiderInput = z.infer<typeof updateRiderSchema>;
export type ListRidersQuery = z.infer<typeof listRidersQuerySchema>;
export type ChangeRiderStatusInput = z.infer<typeof changeRiderStatusSchema>;
export type RiderDocumentMetadata = z.infer<
  typeof riderDocumentMetadataSchema
>;
export type ListRiderDocumentsQuery = z.infer<
  typeof listRiderDocumentsQuerySchema
>;
