import { Router } from "express";
import { verifyToken } from "../middleware/verifyToken.js";
import { authorize } from "../middleware/pbac.js";
import {
  getDashboard,
  getRentalStatus,
  getRiderStatus,
  getVehicleStatus,
} from "../controllers/dashboard/dashboard.js";

const r = Router();

r.get(
  "/",
  verifyToken,
  authorize("dashboard", "read", { policy: false }),
  getDashboard
);

r.get(
  "/vehicles",
  verifyToken,
  authorize("dashboard", "read", { policy: false }),
  getVehicleStatus
);

r.get(
  "/riders",
  verifyToken,
  authorize("dashboard", "read", { policy: false }),
  getRiderStatus
);

r.get(
  "/rentals",
  verifyToken,
  authorize("dashboard", "read", { policy: false }),
  getRentalStatus
);

export default r;
