import type { Request, Response } from "express";
import { success } from "../../utils/http.js";
import { getAuditActor } from "../../utils/log.js";
import * as approvalService from "../../services/approval.js";
import type {
  ApprovalDecisionInput,
  ListApprovalsQuery,
  RentalDepositShortfallInput,
} from "../../validation/approval.js";

export const createRentalDepositShortfallApproval = async (
  req: Request,
  res: Response
) => {
  const result = await approvalService.createRentalDepositShortfallApproval(
    req.body as RentalDepositShortfallInput,
    getAuditActor(req)
  );
  return success(res, result, 201);
};

export const getApprovals = async (req: Request, res: Response) => {
  const result = await approvalService.listApprovals(
    req.query as unknown as ListApprovalsQuery
  );
  return success(res, result);
};

export const getApprovalById = async (req: Request, res: Response) => {
  const result = await approvalService.getApprovalById(req.params.id as string);
  return success(res, result);
};

export const approveApproval = async (req: Request, res: Response) => {
  const result = await approvalService.approveApproval(
    req.params.id as string,
    req.body as ApprovalDecisionInput,
    getAuditActor(req)
  );
  return success(res, result);
};

export const rejectApproval = async (req: Request, res: Response) => {
  const result = await approvalService.rejectApproval(
    req.params.id as string,
    req.body as ApprovalDecisionInput,
    getAuditActor(req)
  );
  return success(res, result);
};
