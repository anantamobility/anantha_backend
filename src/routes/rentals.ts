import { Router } from "express";
import { verifyToken } from "../middleware/verifyToken.js";
import { authorize } from "../middleware/pbac.js";
import { validate } from "../middleware/validate.js";
import { idParamSchema } from "../validation/common.js";
import {
  closeRentalSchema,
  createRentalSchema,
  listRentalsQuerySchema,
} from "../validation/rental.js";
import {
  generateDuesSchema,
  rentalDueWaiverSchema,
} from "../validation/collection.js";
import {
  closeRental,
  createRental,
  generateRentalDues,
  getRentalById,
  getRentalDues,
  getRentals,
  setRentalDueWaiver,
} from "../controllers/rental/rental.js";

const r = Router();

r.post(
  "/",
  verifyToken,
  authorize("rental", "create"),
  validate(createRentalSchema),
  createRental
);

r.get("/",verifyToken,authorize("rental", "read", { policy: false }),validate(listRentalsQuerySchema, "query"), getRentals);



r.get("/:id/dues",verifyToken,validate(idParamSchema, "params"),authorize("rentalDue", "read", { policy: false }),getRentalDues);

// needs a deep review
r.post(
  "/:id/dues/generate",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("rentalDue", "generate", { policy: false }),
  validate(generateDuesSchema),
  generateRentalDues
);

r.post(
  "/:id/dues/waiver",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("rentalDue", "waiver", { policy: false }),
  validate(rentalDueWaiverSchema),
  setRentalDueWaiver
);

// Lifecycle
r.patch(
  "/:id/close",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("rental", "close"),
  validate(closeRentalSchema),
  closeRental
);

r.get(
  "/:id",
  verifyToken,
  validate(idParamSchema, "params"),
  authorize("rental", "read"),
  getRentalById
);

export default r;