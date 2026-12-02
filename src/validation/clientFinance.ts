import { z } from "zod";
import { paginationQuerySchema } from "./common.js";
import { paymentMethodSchema } from "./collection.js";

export const listClientCollectionsQuerySchema = paginationQuerySchema.extend({
  paymentMethod: paymentMethodSchema.optional(),
  rentalId: z.string().uuid("rentalId must be a valid UUID").optional(),
  from: z.coerce.date().optional(),
  to: z.coerce.date().optional(),
  sortBy: z
    .enum(["receivedAt", "amount", "createdAt", "updatedAt"])
    .default("receivedAt"),
  sortOrder: z.enum(["asc", "desc"]).default("desc"),
});

export type ListClientCollectionsQuery = z.infer<
  typeof listClientCollectionsQuerySchema
>;
