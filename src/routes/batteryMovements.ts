import { Router } from "express";
import { verifyToken } from "../middleware/verifyToken.js";
import { authorize } from "../middleware/pbac.js";
import { validate } from "../middleware/validate.js";
import { idParamSchema } from "../validation/common.js";
import {
  installBatterySchema,
  removeBatterySchema,
} from "../validation/battery.js";
import {
  installBattery,
  removeBattery,
} from "../controllers/battery/battery.js";

const r = Router();

r.post(
  "/install",
  verifyToken,
  authorize("battery", "update", { policy: false }),
  validate(installBatterySchema),
  installBattery
);

r.post(
  "/:id/remove",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("battery", "update", { policy: false }),
  validate(removeBatterySchema),
  removeBattery
);

export default r;
