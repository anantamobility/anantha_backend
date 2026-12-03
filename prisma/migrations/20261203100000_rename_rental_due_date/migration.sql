-- The field is the end of the oldest unpaid period, not a deadline for the whole balance.
ALTER TABLE "rental_dues" RENAME COLUMN "dueDate" TO "oldestUnpaidPeriodEnd";
ALTER INDEX "rental_dues_status_dueDate_idx" RENAME TO "rental_dues_status_oldestUnpaidPeriodEnd_idx";
