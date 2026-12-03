-- Rentals run until closed; there is no expected end.
ALTER TABLE "rentals" DROP COLUMN "expectedEndDate";
