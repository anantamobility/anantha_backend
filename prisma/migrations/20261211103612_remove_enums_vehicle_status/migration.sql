/*
  Warnings:

  - The values [UNDER_REPAIR,OUT_OF_SERVICE,RETIRED] on the enum `VehicleStatus` will be removed. If these variants are still used in the database, this will fail.

*/
-- AlterEnum
BEGIN;
CREATE TYPE "VehicleStatus_new" AS ENUM ('IDLE', 'DEPLOYED', 'IN_SERVICE', 'DAMAGED');
ALTER TABLE "public"."vehicles" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "vehicles" ALTER COLUMN "status" TYPE "VehicleStatus_new" USING ("status"::text::"VehicleStatus_new");
ALTER TABLE "services" ALTER COLUMN "previousVehicleStatus" TYPE "VehicleStatus_new" USING ("previousVehicleStatus"::text::"VehicleStatus_new");
ALTER TYPE "VehicleStatus" RENAME TO "VehicleStatus_old";
ALTER TYPE "VehicleStatus_new" RENAME TO "VehicleStatus";
DROP TYPE "public"."VehicleStatus_old";
ALTER TABLE "vehicles" ALTER COLUMN "status" SET DEFAULT 'IDLE';
COMMIT;
