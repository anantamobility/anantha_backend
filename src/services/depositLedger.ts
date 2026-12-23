import { Prisma, type PaymentMethod } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import { logAudit, type AuditActor } from "../utils/log.js";
import { toDecimal } from "./rental-schedule.js";
import { depositSplit, refundableBalance } from "../utils/deposit.js";
import type {
  DepositLedgerQuery,
  ReceiveDepositInput,
  RefundDepositInput,
} from "../validation/deposit.js";

type Tx = Prisma.TransactionClient;

export const depositSelect = {
  id: true,
  riderId: true,
  amountRequired: true,
  nonRefundableAmount: true,
  refundableAmount: true,
  status: true,
  dueDate: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
} as const;

function deriveDepositStatus(
  input: { required: Prisma.Decimal; nonRefundableAmount: Prisma.Decimal; credits: Prisma.Decimal; debits: Prisma.Decimal; balance: Prisma.Decimal; }
) {
  const { required, nonRefundableAmount, credits, debits, balance } = input;
  if (credits.lte(0) && debits.lte(0)) return "PENDING";
  if (balance.gte(required)) return "RECEIVED";
  if (debits.gt(0)) {
    return balance.gt(nonRefundableAmount)
      ? "PARTIALLY_REFUNDED"
      : "REFUNDED";
  }
  return "PARTIALLY_RECEIVED";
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

export async function getDepositBalanceByRider(tx: Tx, riderId: string) {
  const deposit = await tx.deposit.findUnique({
    where: { riderId },
    select: { id: true, nonRefundableAmount: true },
  });
  if (!deposit) {
    return {
      credits: new Prisma.Decimal(0),
      debits: new Prisma.Decimal(0),
      balance: new Prisma.Decimal(0),
      refundableBalance: new Prisma.Decimal(0),
    };
  }
  const totals = await depositTotals(tx, deposit.id);
  return {
    ...totals,
    refundableBalance: refundableBalance(
      totals.balance,
      toDecimal(deposit.nonRefundableAmount)
    ),
  };
}

export async function getDepositBalanceByDeposit(tx: Tx, depositId: string) {
  return depositTotals(tx, depositId);
}

export async function getOrCreateDepositForRider(tx: Tx, riderId: string) {
  const existing = await tx.deposit.findUnique({
    where: { riderId },
    select: depositSelect,
  });
  if (existing) return existing;

  const rider = await tx.rider.findUnique({
    where: { id: riderId },
    select: { securityDepositAmount: true },
  });
  if (!rider) {
    throw new AppError("Rider not found", 404);
  }

  const amountRequired = toDecimal(rider.securityDepositAmount);
  if (amountRequired.lte(0)) {
    throw new AppError(
      "Security deposit is not set for this rider",
      409
    );
  }

  return tx.deposit.upsert({
    where: { riderId },
    create: {
      riderId,
      amountRequired,
      ...depositSplit(amountRequired),
      status: "PENDING",
    },
    update: {},
    select: depositSelect,
  });
}

/**
 * Keep the rider deposit's required amount in step with the rider record.
 * The amount can only change while nothing is held; a refunded deposit may
 * be re-priced for the next rental.
 */
export async function syncRiderDepositAmount(
  tx: Tx,
  riderId: string,
  amountRequired: Prisma.Decimal
) {
  const existing = await tx.deposit.findUnique({
    where: { riderId },
    select: {
      id: true,
      amountRequired: true,
      nonRefundableAmount: true,
      refundableAmount: true,
    },
  });

  if (!existing) {
    if (amountRequired.lte(0)) return null;
    return tx.deposit.create({
      data: {
        riderId,
        amountRequired,
        ...depositSplit(amountRequired),
        status: "PENDING",
      },
      select: depositSelect,
    });
  }

  const split = depositSplit(amountRequired);
  if (
    toDecimal(existing.amountRequired).eq(amountRequired) &&
    toDecimal(existing.nonRefundableAmount).eq(split.nonRefundableAmount) &&
    toDecimal(existing.refundableAmount).eq(split.refundableAmount)
  ) {
    return existing;
  }

  const totals = await depositTotals(tx, existing.id);
  if (totals.balance.gt(0)) {
    throw new AppError(
      "Security deposit has a balance; refund it before changing the amount",
      409
    );
  }

  return tx.deposit.update({
    where: { id: existing.id },
    data: { amountRequired, ...split },
    select: depositSelect,
  });
}

export async function lockRiderDeposit(
  tx: Tx,
  riderId: string,
  amountRequired: Prisma.Decimal
) {
  const deposit = await syncRiderDepositAmount(tx, riderId, amountRequired);
  if (!deposit) {
    throw new AppError("Security deposit is not set for this rider", 409);
  }

  await tx.$queryRaw`SELECT id FROM deposits WHERE id = ${deposit.id} FOR UPDATE`;

  const totals = await depositTotals(tx, deposit.id);
  const remaining = toDecimal(deposit.amountRequired).sub(totals.balance);
  return {
    deposit,
    balance: totals.balance,
    remaining: remaining.gt(0) ? remaining : new Prisma.Decimal(0),
  };
}

async function assertActiveRental(tx: Tx, riderId: string) {
  const active = await tx.rental.count({
    where: { riderId, status: "ACTIVE" },
  });
  if (active === 0) {
    throw new AppError("No active rental for this rider", 409);
  }
}

async function riderIdForRental(tx: Tx, rentalId: string) {
  const rental = await tx.rental.findUnique({
    where: { id: rentalId },
    select: { riderId: true },
  });
  if (!rental) {
    throw new AppError("Rental not found", 404);
  }
  if (!rental.riderId) {
    throw new AppError("Rental has no rider", 409);
  }
  return rental.riderId;
}

export async function recordDepositLedgerEntry(
  tx: Tx,
  input: { riderId: string; type: "RECEIPT" | "REFUND" | "DEDUCTION"; direction: "CREDIT" | "DEBIT"; amount: Prisma.Decimal; payerType?: "RIDER" | "CLIENT"; paymentMethod?: PaymentMethod; reference?: string | null; reason?: string | null; occurredAt?: Date; payStatementId?: string | null; actor: AuditActor; }
) {
  const deposit = await getOrCreateDepositForRider(tx, input.riderId);

  await tx.$queryRaw`SELECT id FROM deposits WHERE id = ${deposit.id} FOR UPDATE`;

  const before = await depositTotals(tx, deposit.id);

  if (
    input.direction === "CREDIT" &&
    before.balance.add(input.amount).gt(toDecimal(deposit.amountRequired))
  ) {
    throw new AppError(
      "Security deposit receipt exceeds the required deposit amount",
      409
    );
  }

  if (input.direction === "DEBIT") {
    const available = refundableBalance(
      before.balance,
      toDecimal(deposit.nonRefundableAmount)
    );
    if (available.lt(input.amount)) {
      throw new AppError(
        "Security deposit refundable balance is insufficient for this transaction",
        409
      );
    }
  }

  const payrollReceipt =
    input.type === "RECEIPT" && Boolean(input.payStatementId);

  if (input.type === "RECEIPT" && !input.paymentMethod && !payrollReceipt) {
    throw new AppError("Payment method is required for a deposit receipt", 400);
  }

  const receivedAt = input.occurredAt ?? new Date();
  const payerType = input.payerType ?? "RIDER";

  let clientId: string | null = null;
  if (input.type === "RECEIPT" && !payrollReceipt && payerType === "CLIENT") {
    const rider = await tx.rider.findUnique({
      where: { id: input.riderId },
      select: { clientId: true },
    });
    if (!rider?.clientId) {
      throw new AppError(
        "Rider is not linked to a client, so the client cannot pay the deposit",
        409
      );
    }
    clientId = rider.clientId;
  }

  const collection =
    input.type === "RECEIPT" && !payrollReceipt
      ? await tx.collection.create({
          data: {
            purpose: "DEPOSIT",
            payerType,
            clientId,
            riderId: clientId ? null : input.riderId,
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
    nonRefundableAmount: toDecimal(deposit.nonRefundableAmount),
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
      riderId: input.riderId,
      type: input.type,
      direction: input.direction,
      payerType: input.type === "RECEIPT" ? payerType : null,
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

  const refundable = refundableBalance(
    afterTotals.balance,
    toDecimal(deposit.nonRefundableAmount)
  );
  return {
    deposit: updatedDeposit,
    transaction,
    balance: afterTotals.balance,
    refundable,
    nonRefundable: afterTotals.balance.sub(refundable),
    credits: afterTotals.credits,
    debits: afterTotals.debits,
    duplicate: false,
  };
}

async function receive(tx: Tx, riderId: string, input: ReceiveDepositInput, actor: AuditActor) {
  await assertActiveRental(tx, riderId);
  return recordDepositLedgerEntry(tx, {
    riderId,
    type: "RECEIPT",
    direction: "CREDIT",
    amount: new Prisma.Decimal(input.amount),
    payerType: input.payerType ?? "RIDER",
    paymentMethod: input.paymentMethod,
    reference: input.reference ?? null,
    reason: input.reason ?? null,
    occurredAt: input.receivedAt,
    actor,
  });
}

export async function receiveDeposit(
  rentalId: string,
  input: ReceiveDepositInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) =>
      receive(tx, await riderIdForRental(tx, rentalId), input, actor)
    );
  } catch (err) {
    throw AppError.fromPrisma(err, "This deposit transaction already exists") ?? err;
  }
}

export async function receiveRiderDeposit(
  riderId: string,
  input: ReceiveDepositInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) =>
      receive(tx, riderId, input, actor)
    );
  } catch (err) {
    throw AppError.fromPrisma(err, "This deposit transaction already exists") ?? err;
  }
}

async function refund(tx: Tx, riderId: string, input: RefundDepositInput, actor: AuditActor) {
  await assertActiveRental(tx, riderId);

  const deduction = input.deduction
    ? await recordDepositLedgerEntry(tx, {
        riderId,
        type: "DEDUCTION",
        direction: "DEBIT",
        amount: new Prisma.Decimal(input.deduction.amount),
        reason: input.deduction.reason,
        actor,
      })
    : null;

  const refund = await recordDepositLedgerEntry(tx, {
    riderId,
    type: "REFUND",
    direction: "DEBIT",
    amount: new Prisma.Decimal(input.amount),
    reference: input.reference ?? null,
    reason: input.reason ?? null,
    actor,
  });

  return { ...refund, deduction: deduction?.transaction ?? null };
}

export async function refundDeposit(
  rentalId: string,
  input: RefundDepositInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) =>
      refund(tx, await riderIdForRental(tx, rentalId), input, actor)
    );
  } catch (err) {
    throw AppError.fromPrisma(err, "This deposit transaction already exists") ?? err;
  }
}

export async function refundRiderDeposit(
  riderId: string,
  input: RefundDepositInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) =>
      refund(tx, riderId, input, actor)
    );
  } catch (err) {
    throw AppError.fromPrisma(err, "This deposit transaction already exists") ?? err;
  }
}

async function depositResponse(riderId: string) {
  const deposit = await prisma.deposit.findUnique({
    where: { riderId },
    select: depositSelect,
  });

  if (!deposit) {
    throw new AppError("Security deposit not found for this rider", 404);
  }

  const totals = await prisma.$transaction(async (tx) =>
    depositTotals(tx, deposit.id)
  );
  const refundable = refundableBalance(
    totals.balance,
    toDecimal(deposit.nonRefundableAmount)
  );

  return {
    deposit,
    balance: totals.balance,
    refundable,
    nonRefundable: totals.balance.sub(refundable),
    totalCredits: totals.credits,
    totalDebits: totals.debits,
  };
}

export async function getRiderDeposit(riderId: string) {
  return depositResponse(riderId);
}

export async function getRentalDeposit(rentalId: string) {
  const rental = await prisma.rental.findUnique({
    where: { id: rentalId },
    select: { riderId: true },
  });

  if (!rental?.riderId) {
    throw new AppError("Security deposit not found for this rental", 404);
  }

  return depositResponse(rental.riderId);
}

export async function getDepositLedger(depositId: string, query: DepositLedgerQuery) {
  const deposit = await prisma.deposit.findUnique({
    where: { id: depositId },
    select: { id: true, nonRefundableAmount: true },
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

  const refundable = refundableBalance(
    totals.balance,
    toDecimal(deposit.nonRefundableAmount)
  );

  return {
    depositId: deposit.id,
    balance: totals.balance,
    refundable,
    nonRefundable: totals.balance.sub(refundable),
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
