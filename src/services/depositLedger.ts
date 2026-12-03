import { Prisma, type PaymentMethod } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import { logAudit, type AuditActor } from "../utils/log.js";
import { toDecimal } from "./rental-schedule.js";
import type {
  DepositLedgerQuery,
  ReceiveDepositInput,
  RefundDepositInput,
} from "../validation/deposit.js";

type Tx = Prisma.TransactionClient;

export const depositSelect = {
  id: true,
  payerType: true,
  clientId: true,
  riderId: true,
  rentalId: true,
  amountRequired: true,
  status: true,
  dueDate: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
} as const;

function deriveDepositStatus(input: {
  required: Prisma.Decimal;
  credits: Prisma.Decimal;
  debits: Prisma.Decimal;
  balance: Prisma.Decimal;
}) {
  const { required, credits, debits, balance } = input;
  if (required.lte(0) && credits.lte(0) && debits.lte(0)) return "CLOSED";

  if (balance.lte(0)) {
    if (debits.gt(0)) return "REFUNDED";
    return required.gt(0) ? "PENDING_RECEIPT" : "CLOSED";
  }

  if (balance.lt(required)) {
    return debits.gt(0) ? "PARTIALLY_REFUNDED" : "PARTIALLY_RECEIVED";
  }

  return "RECEIVED";
}

async function depositTotals(tx: Tx, depositId: string) {
  const rows = await tx.depositLedger.findMany({
    where: { depositId },
    select: { direction: true, amount: true },
  });

  return rows.reduce(
    (acc, row) => {
      if (row.direction === "CREDIT") acc.credits = acc.credits.add(toDecimal(row.amount));
      else acc.debits = acc.debits.add(toDecimal(row.amount));
      acc.balance = acc.credits.sub(acc.debits);
      return acc;
    },
    {
      credits: new Prisma.Decimal(0),
      debits: new Prisma.Decimal(0),
      balance: new Prisma.Decimal(0),
    }
  );
}

export async function getOrCreateDepositForRental(tx: Tx, rentalId: string) {
  const existing = await tx.deposit.findUnique({
    where: { rentalId },
    select: { ...depositSelect, amountRequired: true },
  });
  if (existing) return existing;

  const rental = await tx.rental.findUnique({
    where: { id: rentalId },
    select: {
      id: true,
      rentalType: true,
      clientId: true,
      riderId: true,
      startDate: true,
      securityDepositRequired: true,
    },
  });

  if (!rental) {
    throw new AppError("Rental not found", 404);
  }

  const amountRequired = toDecimal(rental.securityDepositRequired);

  if (amountRequired.lte(0)) {
    throw new AppError(
      "Security deposit is not required for this rental",
      409
    );
  }

  const isRiderPayer = rental.rentalType === "B2C";

  return tx.deposit.upsert({
    where: { rentalId },
    create: {
      payerType: isRiderPayer ? "RIDER" : "CLIENT",
      clientId: isRiderPayer ? null : rental.clientId,
      riderId: isRiderPayer ? rental.riderId : null,
      rentalId: rental.id,
      amountRequired,
      status: "REQUIRED",
      dueDate: rental.startDate,
    },
    update: {},
    select: { ...depositSelect, amountRequired: true },
  });
}

export async function getDepositBalanceByRental(tx: Tx, rentalId: string) {
  const deposit = await tx.deposit.findUnique({
    where: { rentalId },
    select: { id: true },
  });
  if (!deposit) {
    return {
      credits: new Prisma.Decimal(0),
      debits: new Prisma.Decimal(0),
      balance: new Prisma.Decimal(0),
    };
  }
  return depositTotals(tx, deposit.id);
}

export async function recordDepositLedgerEntry(
  tx: Tx,
  input: {
    rentalId: string;
    type: "RECEIPT" | "REFUND" | "DEDUCTION";
    direction: "CREDIT" | "DEBIT";
    amount: Prisma.Decimal;
    paymentMethod?: PaymentMethod;
    reference?: string | null;
    reason?: string | null;
    occurredAt?: Date;
    payStatementId?: string | null;
    actor: AuditActor;
  }
) {
  const deposit = await getOrCreateDepositForRental(tx, input.rentalId);

  if (input.direction === "DEBIT") {
    await tx.$queryRaw`SELECT id FROM deposits WHERE id = ${deposit.id} FOR UPDATE`;
  }

  const before = await depositTotals(tx, deposit.id);

  if (input.direction === "DEBIT" && before.balance.lt(input.amount)) {
    throw new AppError(
      "Security deposit balance is insufficient for this transaction",
      409
    );
  }

  const payrollReceipt =
    input.type === "RECEIPT" && Boolean(input.payStatementId);

  if (input.type === "RECEIPT" && !input.paymentMethod && !payrollReceipt) {
    throw new AppError("Payment method is required for a deposit receipt", 400);
  }

  const receivedAt = input.occurredAt ?? new Date();

  const collection =
    input.type === "RECEIPT" && !payrollReceipt
      ? await tx.collection.create({
          data: {
            purpose: "DEPOSIT",
            payerType: deposit.payerType,
            clientId: deposit.clientId,
            riderId: deposit.riderId,
            rentalDueId: null,
            amount: input.amount,
            paymentMethod: input.paymentMethod!,
            referenceNumber: input.reference ?? null,
            receivedAt,
            receivedById: input.actor.userId,
            notes: input.reason ?? null,
          },
          select: { id: true },
        })
      : null;

  const transaction = await tx.depositLedger.create({
    data: {
      depositId: deposit.id,
      type: input.type,
      direction: input.direction,
      amount: input.amount,
      reference: input.reference ?? null,
      reason: input.reason ?? null,
      collectionId: collection?.id ?? null,
      payStatementId: input.payStatementId ?? null,
      authorizedById: input.actor.userId,
      ...(input.occurredAt ? { createdAt: input.occurredAt } : {}),
    },
  });

  const afterTotals =
    input.direction === "CREDIT"
      ? {
          credits: before.credits.add(input.amount),
          debits: before.debits,
          balance: before.balance.add(input.amount),
        }
      : {
          credits: before.credits,
          debits: before.debits.add(input.amount),
          balance: before.balance.sub(input.amount),
        };

  const status = deriveDepositStatus({
    required: toDecimal(deposit.amountRequired),
    ...afterTotals,
  });

  const updatedDeposit = await tx.deposit.update({
    where: { id: deposit.id },
    data: { status },
    select: depositSelect,
  });

  await logAudit({
    ...input.actor,
    action:
      input.type === "RECEIPT"
        ? "DEPOSIT_RECEIPT"
        : input.type === "REFUND"
          ? "DEPOSIT_REFUND"
          : "DEPOSIT_DEDUCTION",
    resource: "Deposit",
    resourceId: deposit.id,
    newData: {
      rentalId: input.rentalId,
      type: input.type,
      direction: input.direction,
      amount: input.amount,
      reference: input.reference ?? null,
      reason: input.reason ?? null,
      collectionId: collection?.id ?? null,
      payStatementId: input.payStatementId ?? null,
      balanceAfter: afterTotals.balance,
    },
    summary: `${input.actor.userName} recorded ${input.type.toLowerCase()} of ${input.amount} on security deposit ${deposit.id}.`,
    db: tx,
    throwOnError: true,
  });

  return {
    deposit: updatedDeposit,
    transaction,
    balance: afterTotals.balance,
    credits: afterTotals.credits,
    debits: afterTotals.debits,
    duplicate: false,
  };
}

export async function receiveDeposit(
  rentalId: string,
  input: ReceiveDepositInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) =>
      recordDepositLedgerEntry(tx, {
        rentalId,
        type: "RECEIPT",
        direction: "CREDIT",
        amount: new Prisma.Decimal(input.amount),
        paymentMethod: input.paymentMethod,
        reference: input.reference ?? null,
        reason: input.reason ?? null,
        occurredAt: input.receivedAt,
        actor,
      })
    );
  } catch (err) {
    throw AppError.fromPrisma(err, "This deposit transaction already exists") ?? err;
  }
}

export async function refundDeposit(
  rentalId: string,
  input: RefundDepositInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) => {
      const deduction = input.deduction
        ? await recordDepositLedgerEntry(tx, {
            rentalId,
            type: "DEDUCTION",
            direction: "DEBIT",
            amount: new Prisma.Decimal(input.deduction.amount),
            reason: input.deduction.reason,
            actor,
          })
        : null;

      const refund = await recordDepositLedgerEntry(tx, {
        rentalId,
        type: "REFUND",
        direction: "DEBIT",
        amount: new Prisma.Decimal(input.amount),
        reference: input.reference ?? null,
        reason: input.reason ?? null,
        actor,
      });

      return { ...refund, deduction: deduction?.transaction ?? null };
    });
  } catch (err) {
    throw AppError.fromPrisma(err, "This deposit transaction already exists") ?? err;
  }
}

export async function getRentalDeposit(rentalId: string) {
  const deposit = await prisma.deposit.findUnique({
    where: { rentalId },
    select: depositSelect,
  });

  if (!deposit) {
    throw new AppError(
      "Security deposit not found for this rental",
      404
    );
  }

  const totals = await prisma.$transaction(async (tx) =>
    depositTotals(tx, deposit.id)
  );

  return {
    deposit,
    balance: totals.balance,
    totalCredits: totals.credits,
    totalDebits: totals.debits,
  };
}

export async function getDepositLedger(
  depositId: string,
  query: DepositLedgerQuery
) {
  const deposit = await prisma.deposit.findUnique({
    where: { id: depositId },
    select: { id: true },
  });

  if (!deposit) {
    throw new AppError("Security deposit not found", 404);
  }

  const { page, limit } = query;
  const where: Prisma.DepositLedgerWhereInput = {
    depositId: deposit.id,
  };

  const [transactions, total, totals] = await Promise.all([
    prisma.depositLedger.findMany({
      where,
      include: { collection: { select: { paymentMethod: true } } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.depositLedger.count({ where }),
    depositTotals(prisma as unknown as Tx, deposit.id),
  ]);

  return {
    depositId: deposit.id,
    balance: totals.balance,
    totalCredits: totals.credits,
    totalDebits: totals.debits,
    transactions,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}
