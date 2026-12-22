import { z } from "zod";
import { paginationQuerySchema } from "./common.js";
import { paymentMethodSchema } from "./collection.js";

const decimalString = z
  .union([z.string(), z.number()])
  .transform((value) => (typeof value === "number" ? String(value) : value.trim()));

function moneySchema(scale: number, label: string, positive = true) {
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
      (value) => !positive || Number(value) > 0,
      `${label} must be greater than 0`
    );
}

export const receiveDepositSchema = z
  .object({
    amount: moneySchema(2, "amount"),
    paymentMethod: paymentMethodSchema,
    payerType: z.enum(["RIDER", "CLIENT"]).optional(),
    reference: z.string().trim().min(1).max(200).nullable().optional(),
    reason: z.string().trim().min(1).max(500).nullable().optional(),
    receivedAt: z.coerce.date().optional(),
  })
  .strict();

export const rentalDepositSchema = z
  .object({
    amount: moneySchema(2, "deposit amount", false),
    paymentMethod: paymentMethodSchema.optional(),
    payerType: z.enum(["RIDER", "CLIENT"]).optional(),
    reference: z.string().trim().min(1).max(200).nullable().optional(),
    receivedAt: z.coerce.date().optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (Number(value.amount) > 0 && !value.paymentMethod) {
      ctx.addIssue({
        code: "custom",
        path: ["paymentMethod"],
        message: "paymentMethod is required when amount is greater than 0",
      });
    }
  });

const depositDeductionSchema = z
  .object({
    amount: moneySchema(2, "deduction amount"),
    reason: z.string().trim().min(1).max(500),
  })
  .strict();

export const refundDepositSchema = z
  .object({
    amount: moneySchema(2, "amount"),
    reference: z.string().trim().min(1).max(200).nullable().optional(),
    reason: z.string().trim().min(1).max(500).nullable().optional(),
    deduction: depositDeductionSchema.nullable().optional(),
  })
  .strict();

export const depositLedgerQuerySchema = paginationQuerySchema;

export type ReceiveDepositInput = z.infer<typeof receiveDepositSchema>;
export type RentalDepositInput = z.infer<typeof rentalDepositSchema>;
export type RefundDepositInput = z.infer<typeof refundDepositSchema>;
export type DepositLedgerQuery = z.infer<typeof depositLedgerQuerySchema>;
