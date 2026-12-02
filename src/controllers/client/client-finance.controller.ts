import type { NextFunction, Request, Response } from "express";
import { success } from "../../utils/http.js";
import * as clientFinanceService from "../../services/client-finance.js";
import type { ListClientCollectionsQuery } from "../../validation/clientFinance.js";

export const getClientCollections = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const result = await clientFinanceService.listClientCollections(
      req.params.id as string,
      req.query as unknown as ListClientCollectionsQuery
    );
    return success(res, result);
  } catch (err) {
    next(err);
  }
};
