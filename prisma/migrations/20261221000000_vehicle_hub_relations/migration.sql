-- AlterTable
ALTER TABLE "vehicles"
ADD COLUMN "assignedHubId" TEXT,
ADD COLUMN "baseLocationId" TEXT;

-- Backfill existing vehicle hub into both relations
UPDATE "vehicles"
SET "assignedHubId" = "hubId", "baseLocationId" = "hubId"
WHERE "hubId" IS NOT NULL;

-- DropForeignKey
ALTER TABLE "vehicles" DROP CONSTRAINT "vehicles_hubId_fkey";

-- DropIndex
DROP INDEX "vehicles_hubId_idx";

-- AlterTable
ALTER TABLE "vehicles" DROP COLUMN "hubId";

-- CreateIndex
CREATE INDEX "vehicles_assignedHubId_idx" ON "vehicles"("assignedHubId");
CREATE INDEX "vehicles_baseLocationId_idx" ON "vehicles"("baseLocationId");

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_assignedHubId_fkey" FOREIGN KEY ("assignedHubId") REFERENCES "hubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_baseLocationId_fkey" FOREIGN KEY ("baseLocationId") REFERENCES "hubs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
