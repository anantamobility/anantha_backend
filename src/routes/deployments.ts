import { Router } from "express";
import { verifyToken } from "../middleware/verifyToken.js";
import { authorize } from "../middleware/pbac.js";
import { validate } from "../middleware/validate.js";
import { idParamSchema } from "../validation/common.js";
import {
  deployInSchema,
  deployOutSchema,
  listDeploymentsQuerySchema,
} from "../validation/deployment.js";
import {
  deploymentIn,
  deploymentOut,
  getDeploymentById,
  getDeployments,
} from "../controllers/deployment/deployment.js";

const r = Router();

r.post(
  "/deploy-out",
  verifyToken,
  // Why: path has no rental id; rentalId is in the body and checked in the service.
  authorize("rental", "assign", { policy: false }),
  validate(deployOutSchema),
  deploymentOut
);

r.post(
  "/:id/deploy-in",
  verifyToken,
  validate(idParamSchema, "params"),
  // Why: :id is VehicleDeployment id, not Rental — PBAC rental lookup would 404.
  authorize("rental", "close", { policy: false }),
  validate(deployInSchema),
  deploymentIn
);

r.get(
  "/",
  verifyToken,
  authorize("rental", "read", { policy: false }),
  validate(listDeploymentsQuerySchema, "query"),
  getDeployments
);

r.get(
  "/:id",
  verifyToken,
  validate(idParamSchema, "params"),
  // Why: :id is deployment id; do not PBAC-fetch as rental.
  authorize("rental", "read", { policy: false }),
  getDeploymentById
);

export default r;
