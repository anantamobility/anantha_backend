-- Per-period rent waivers on the single rental due.
-- Invoice discount is now named for what it carries: waivers.

ALTER TABLE "rental_dues" ADD COLUMN "waivers" JSONB;
ALTER TABLE "invoices" RENAME COLUMN "discountAmount" TO "waiverAmount";
