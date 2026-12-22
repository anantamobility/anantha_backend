import { z } from "zod";
import { paginationQuerySchema } from "./common.js";
import {
  createRentalBaseSchema,
  validateRentalClassification,
} from "./rental.js";

export const approvalStatusSchema = z.enum([
  "PENDING",
  "APPROVED",
  "REJECTED",
  "CANCELLED",
]);

export const approvalTypeSchema = z.enum(["RENTAL_DEPOSIT_SHORTFALL"]);

export const rentalDepositShortfallRequestSchema = createRentalBaseSchema
  .extend({
    reason: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .superRefine(validateRentalClassification);

export const approvalDecisionSchema = z
  .object({
    note: z.string().trim().min(1).max(1000).optional(),
  })
  .strict()
  .default({});

export const listApprovalsQuerySchema = paginationQuerySchema.extend({
  status: approvalStatusSchema.optional(),
  type: approvalTypeSchema.optional(),
});

export type RentalDepositShortfallInput = z.infer<
  typeof rentalDepositShortfallRequestSchema
>;
export type ApprovalDecisionInput = z.infer<typeof approvalDecisionSchema>;
export type ListApprovalsQuery = z.infer<typeof listApprovalsQuerySchema>;
