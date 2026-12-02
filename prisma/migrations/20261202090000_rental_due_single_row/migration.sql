-- One rental due per rental. The period breakdown is derived from the rental,
-- not stored. No data carries over; the table is recreated empty.

DELETE FROM "collections" WHERE "rentalDueId" IS NOT NULL;
DELETE FROM "rental_dues";

DROP INDEX "rental_dues_rentalId_periodStart_periodEnd_key";
DROP INDEX "rental_dues_rentalId_status_dueDate_idx";

ALTER TABLE "rental_dues" DROP COLUMN "periodStart";
ALTER TABLE "rental_dues" DROP COLUMN "periodEnd";
ALTER TABLE "rental_dues" ADD COLUMN "billedThrough" TIMESTAMPTZ(3) NOT NULL;

CREATE UNIQUE INDEX "rental_dues_rentalId_key" ON "rental_dues"("rentalId");
