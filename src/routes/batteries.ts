import { Router } from "express";
import { verifyToken } from "../middleware/verifyToken.js";
import { authorize } from "../middleware/pbac.js";
import { validate } from "../middleware/validate.js";
import { idParamSchema } from "../validation/common.js";
import {
  createBatterySchema,
  updateBatterySchema,
} from "../validation/battery.js";
import {
  createBattery,
  getBatteries,
  getBatteryMovements,
  updateBattery,
} from "../controllers/battery/battery.js";

const r = Router();

r.post(
  "/",
  verifyToken,
  authorize("battery", "create", { policy: false }),
  validate(createBatterySchema),
  createBattery
);

r.get(
  "/",
  verifyToken,
  authorize("battery", "read", { policy: false }),
  getBatteries
);

r.patch(
  "/:id",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("battery", "update", { policy: false }),
  validate(updateBatterySchema),
  updateBattery
);

r.get(
  "/:id/movements",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("battery", "read", { policy: false }),
  getBatteryMovements
);

export default r;
