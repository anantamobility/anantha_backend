-- Move deposits from rider-owned to one deposit per rental.
-- Wipe existing rider-owned deposit data first (no backfill).
UPDATE "deposit_ledger_entries" SET "reversesEntryId" = NULL WHERE "reversesEntryId" IS NOT NULL;
DELETE FROM "deposit_ledger_entries";
DELETE FROM "collections" WHERE "purpose" = 'DEPOSIT';
DELETE FROM "deposits";

ALTER TABLE "deposits" DROP CONSTRAINT "deposits_riderId_fkey";
DROP INDEX "deposits_riderId_key";
ALTER TABLE "deposits" DROP COLUMN "riderId";
ALTER TABLE "deposits" ADD COLUMN "rentalId" TEXT NOT NULL;

CREATE UNIQUE INDEX "deposits_rentalId_key" ON "deposits"("rentalId");
ALTER TABLE "deposits" ADD CONSTRAINT "deposits_rentalId_fkey" FOREIGN KEY ("rentalId") REFERENCES "rentals"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
