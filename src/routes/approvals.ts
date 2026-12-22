import { Router } from "express";
import { verifyToken } from "../middleware/verifyToken.js";
import { authorize } from "../middleware/pbac.js";
import { validate } from "../middleware/validate.js";
import { idParamSchema } from "../validation/common.js";
import {
  approvalDecisionSchema,
  listApprovalsQuerySchema,
  rentalDepositShortfallRequestSchema,
} from "../validation/approval.js";
import {
  approveApproval,
  createRentalDepositShortfallApproval,
  getApprovalById,
  getApprovals,
  rejectApproval,
} from "../controllers/approval/approval.js";

const r = Router();

r.post(
  "/rental-deposit-shortfall",
  verifyToken,
  authorize("rental", "create", { policy: false }),
  authorize("deposit", "receive", { policy: false }),
  validate(rentalDepositShortfallRequestSchema),
  createRentalDepositShortfallApproval
);

r.get(
  "/",
  verifyToken,
  authorize("approval", "read", { policy: false }),
  validate(listApprovalsQuerySchema, "query"),
  getApprovals
);

r.get(
  "/:id",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("approval", "read", { policy: false }),
  getApprovalById
);

r.post(
  "/:id/approve",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("approval", "decide", { policy: false }),
  validate(approvalDecisionSchema),
  approveApproval
);

r.post(
  "/:id/reject",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("approval", "decide", { policy: false }),
  validate(approvalDecisionSchema),
  rejectApproval
);

export default r;
