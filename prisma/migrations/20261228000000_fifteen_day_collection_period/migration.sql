-- Add 15-day collection period.
ALTER TYPE "CollectionPeriod" ADD VALUE IF NOT EXISTS 'FIFTEEN_DAYS';
