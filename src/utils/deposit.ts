import { Prisma } from "../generated/prisma/client.js";

export const SECURITY_DEPOSIT_AMOUNT = "5000";
export const NON_REFUNDABLE_DEPOSIT_AMOUNT = "3000";

export function refundableBalance(
  balance: Prisma.Decimal,
  nonRefundableAmount: Prisma.Decimal
) {
  const refundable = balance.sub(nonRefundableAmount);
  return refundable.gt(0) ? refundable : new Prisma.Decimal(0);
}

export function depositSplit(amountRequired: Prisma.Decimal) {
  const nonRefundableAmount = Prisma.Decimal.min(
    amountRequired,
    new Prisma.Decimal(NON_REFUNDABLE_DEPOSIT_AMOUNT)
  );
  return {
    nonRefundableAmount,
    refundableAmount: amountRequired.sub(nonRefundableAmount),
  };
}
