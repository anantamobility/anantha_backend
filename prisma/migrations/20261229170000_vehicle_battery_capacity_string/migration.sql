-- Store battery capacity as text, e.g. "40Ah".
ALTER TABLE "vehicles" ALTER COLUMN "batteryCapacity" TYPE TEXT USING "batteryCapacity"::TEXT;
