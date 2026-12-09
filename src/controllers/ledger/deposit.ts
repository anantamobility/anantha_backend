import type { NextFunction, Request, Response } from "express";
import { success } from "../../utils/http.js";
import { getAuditActor } from "../../utils/log.js";
import * as ledgerService from "../../services/depositLedger.js";
import type {
  DepositLedgerQuery,
  ReceiveDepositInput,
  RefundDepositInput,
} from "../../validation/deposit.js";

export const getRiderDeposit = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result = await ledgerService.getRiderDeposit(
      req.params.id as string
    );
    return success(res, result);
  } catch (err) {
    next(err);
  }
};

export const receiveRiderDeposit = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result = await ledgerService.receiveRiderDeposit(
      req.params.id as string,
      req.body as ReceiveDepositInput,
      getAuditActor(req)
    );
    return success(res, result, 201);
  } catch (err) {
    next(err);
  }
};

export const refundRiderDeposit = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result = await ledgerService.refundRiderDeposit(
      req.params.id as string,
      req.body as RefundDepositInput,
      getAuditActor(req)
    );
    return success(res, result, 201);
  } catch (err) {
    next(err);
  }
};

export const getRentalDeposit = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result = await ledgerService.getRentalDeposit(
      req.params.id as string
    );
    return success(res, result);
  } catch (err) {
    next(err);
  }
};

export const getDepositLedger = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result = await ledgerService.getDepositLedger(
      req.params.id as string,
      req.query as unknown as DepositLedgerQuery
    );
    return success(res, result);
  } catch (err) {
    next(err);
  }
};

export const receiveDeposit = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result = await ledgerService.receiveDeposit(
      req.params.id as string,
      req.body as ReceiveDepositInput,
      getAuditActor(req)
    );
    return success(res, result, 201);
  } catch (err) {
    next(err);
  }
};

export const refundDeposit = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result = await ledgerService.refundDeposit(
      req.params.id as string,
      req.body as RefundDepositInput,
      getAuditActor(req)
    );
    return success(res, result, 201);
  } catch (err) {
    next(err);
  }
};
