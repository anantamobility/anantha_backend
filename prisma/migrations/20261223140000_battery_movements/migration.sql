-- Battery assets and install/remove history. Replaces the legacy vehicle
-- battery columns (no production data in them).
CREATE TABLE "batteries" (
    "id" TEXT NOT NULL,
    "batteryNumber" TEXT NOT NULL,
    "modelNumber" TEXT,
    "brand" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "batteries_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "battery_movements" (
    "id" TEXT NOT NULL,
    "batteryId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "slot" INTEGER NOT NULL,
    "status" "AssignmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "startDate" TIMESTAMPTZ(3) NOT NULL,
    "endDate" TIMESTAMPTZ(3),
    "installedById" TEXT,
    "removedById" TEXT,
    "reason" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "battery_movements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "batteries_batteryNumber_key" ON "batteries"("batteryNumber");
CREATE INDEX "battery_movements_batteryId_status_idx" ON "battery_movements"("batteryId", "status");
CREATE INDEX "battery_movements_vehicleId_slot_status_idx" ON "battery_movements"("vehicleId", "slot", "status");

ALTER TABLE "battery_movements" ADD CONSTRAINT "battery_movements_batteryId_fkey" FOREIGN KEY ("batteryId") REFERENCES "batteries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "battery_movements" ADD CONSTRAINT "battery_movements_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "battery_movements" ADD CONSTRAINT "battery_movements_installedById_fkey" FOREIGN KEY ("installedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "battery_movements" ADD CONSTRAINT "battery_movements_removedById_fkey" FOREIGN KEY ("removedById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "vehicles" DROP COLUMN "batteryNumber", DROP COLUMN "batteryModelNumber", DROP COLUMN "batteryBrand";
