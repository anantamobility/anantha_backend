import { Prisma } from "../generated/prisma/client.js";
import prisma from "../database/prismaClient.js";
import { AppError } from "../utils/errors.js";
import { logAudit, type AuditActor } from "../utils/log.js";
import {
  getDepositBalanceByRider,
  getRiderDeposit,
} from "./depositLedger.js";
import { createRentalInTx } from "./rental.js";
import { toDecimal } from "./rental-schedule.js";
import { rentalDepositShortfallRequestSchema } from "../validation/approval.js";
import type {
  ApprovalDecisionInput,
  ListApprovalsQuery,
  RentalDepositShortfallInput,
} from "../validation/approval.js";
import type { CreateRentalInput } from "../validation/rental.js";

type Tx = Prisma.TransactionClient;

const approvalUserSelect = {
  id: true,
  phoneNumber: true,
  staffProfile: { select: { fullName: true } },
} as const;

export const approvalSelect = {
  id: true,
  type: true,
  status: true,
  payload: true,
  requestedById: true,
  requestedAt: true,
  decidedById: true,
  decidedAt: true,
  decisionNote: true,
  rentalId: true,
  createdAt: true,
  updatedAt: true,
  requestedBy: { select: approvalUserSelect },
  decidedBy: { select: approvalUserSelect },
} as const satisfies Prisma.ApprovalRequestSelect;

async function lockApproval(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM approval_requests WHERE id = ${id} FOR UPDATE`;
  const approval = await tx.approvalRequest.findUnique({
    where: { id },
    select: approvalSelect,
  });
  if (!approval) {
    throw new AppError("Approval request not found", 404);
  }
  return approval;
}

function assertPending(approval: { status: string }) {
  if (approval.status !== "PENDING") {
    throw new AppError(
      `Approval request is already ${approval.status}`,
      409
    );
  }
}

export async function createRentalDepositShortfallApproval(
  input: RentalDepositShortfallInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) => {
      if (!input.riderId) {
        throw new AppError("riderId is required", 400);
      }

      const rider = await tx.rider.findUnique({
        where: { id: input.riderId },
        select: { id: true, securityDepositAmount: true, deletedAt: true },
      });
      if (!rider || rider.deletedAt) {
        throw new AppError("Rider not found", 404);
      }
      const amountRequired = toDecimal(rider.securityDepositAmount);
      if (amountRequired.lte(0)) {
        throw new AppError(
          "Rider has no security deposit set; set it before requesting approval",
          409
        );
      }

      const balance = await getDepositBalanceByRider(tx, rider.id);
      const remaining = amountRequired.sub(balance.balance);
      const amount = new Prisma.Decimal(input.deposit.amount);
      if (remaining.lte(0) || amount.gte(remaining)) {
        throw new AppError(
          "Security deposit covers the required amount; create the rental directly",
          400
        );
      }

      const payload = JSON.parse(JSON.stringify(input)) as Prisma.InputJsonValue;
      const approval = await tx.approvalRequest.create({
        data: {
          type: "RENTAL_DEPOSIT_SHORTFALL",
          status: "PENDING",
          payload,
          requestedById: actor.userId,
        },
        select: approvalSelect,
      });

      await logAudit({
        ...actor,
        action: "CREATE",
        resource: "ApprovalRequest",
        resourceId: approval.id,
        newData: {
          type: approval.type,
          status: approval.status,
          request: payload,
        },
        summary: `${actor.userName} requested approval for a security deposit shortfall.`,
        db: tx,
        throwOnError: true,
      });

      return { approval };
    });
  } catch (err) {
    throw (
      AppError.fromPrisma(err, "Approval request could not be created") ?? err
    );
  }
}

export async function listApprovals(query: ListApprovalsQuery) {
  const { page, limit, status, type } = query;
  const where: Prisma.ApprovalRequestWhereInput = {};
  if (status) where.status = status;
  if (type) where.type = type;

  const [approvals, total] = await Promise.all([
    prisma.approvalRequest.findMany({
      where,
      select: approvalSelect,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.approvalRequest.count({ where }),
  ]);

  return {
    approvals,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  };
}

export async function getApprovalById(id: string) {
  const approval = await prisma.approvalRequest.findUnique({
    where: { id },
    select: approvalSelect,
  });
  if (!approval) {
    throw new AppError("Approval request not found", 404);
  }
  return { approval };
}

export async function approveApproval(
  id: string,
  input: ApprovalDecisionInput,
  actor: AuditActor
) {
  try {
    const result = await prisma.$transaction(async (tx) => {
      const approval = await lockApproval(tx, id);
      assertPending(approval);
      if (approval.requestedById === actor.userId) {
        throw new AppError(
          "Requester cannot decide their own approval request",
          403
        );
      }
      if (approval.type !== "RENTAL_DEPOSIT_SHORTFALL") {
        throw new AppError("Unsupported approval type", 409);
      }

      const parsed = rentalDepositShortfallRequestSchema.safeParse(
        approval.payload
      );
      if (!parsed.success) {
        throw new AppError("Stored approval request payload is invalid", 409);
      }
      const { reason: _reason, ...rentalInput } = parsed.data;
      const rental = await createRentalInTx(
        tx,
        rentalInput as CreateRentalInput,
        actor,
        { allowDepositShortfall: true }
      );

      const updated = await tx.approvalRequest.update({
        where: { id },
        data: {
          status: "APPROVED",
          decidedById: actor.userId,
          decidedAt: new Date(),
          decisionNote: input.note ?? null,
          rentalId: rental.id,
        },
        select: approvalSelect,
      });

      await logAudit({
        ...actor,
        action: "APPROVE",
        resource: "ApprovalRequest",
        resourceId: id,
        oldData: { status: approval.status },
        newData: {
          status: updated.status,
          type: updated.type,
          rentalId: rental.id,
          decisionNote: updated.decisionNote,
        },
        summary: `${actor.userName} approved approval request ${id}.`,
        db: tx,
        throwOnError: true,
      });

      return { approval: updated, rental };
    });

    const deposit = result.rental.riderId
      ? await getRiderDeposit(result.rental.riderId)
      : null;
    return { ...result, deposit };
  } catch (err) {
    throw (
      AppError.fromPrisma(err, "Approval request could not be approved") ?? err
    );
  }
}

export async function rejectApproval(
  id: string,
  input: ApprovalDecisionInput,
  actor: AuditActor
) {
  try {
    return await prisma.$transaction(async (tx) => {
      const approval = await lockApproval(tx, id);
      assertPending(approval);
      if (approval.requestedById === actor.userId) {
        throw new AppError(
          "Requester cannot decide their own approval request",
          403
        );
      }

      const updated = await tx.approvalRequest.update({
        where: { id },
        data: {
          status: "REJECTED",
          decidedById: actor.userId,
          decidedAt: new Date(),
          decisionNote: input.note ?? null,
        },
        select: approvalSelect,
      });

      await logAudit({
        ...actor,
        action: "REJECT",
        resource: "ApprovalRequest",
        resourceId: id,
        oldData: { status: approval.status },
        newData: {
          status: updated.status,
          decisionNote: updated.decisionNote,
        },
        summary: `${actor.userName} rejected approval request ${id}.`,
        db: tx,
        throwOnError: true,
      });

      return { approval: updated };
    });
  } catch (err) {
    throw (
      AppError.fromPrisma(err, "Approval request could not be rejected") ?? err
    );
  }
}
