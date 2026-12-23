-- Recreate DepositStatus enum with pruned values and PENDING instead of REQUIRED.
ALTER TABLE "deposits" ALTER COLUMN "status" DROP DEFAULT;
ALTER TYPE "DepositStatus" RENAME TO "DepositStatus_old";
CREATE TYPE "DepositStatus" AS ENUM ('PENDING', 'PARTIALLY_RECEIVED', 'RECEIVED', 'PARTIALLY_REFUNDED', 'REFUNDED');

ALTER TABLE "deposits"
  ALTER COLUMN "status" TYPE "DepositStatus"
  USING (
    CASE "status"::text
      WHEN 'REQUIRED' THEN 'PENDING'
      WHEN 'PENDING_RECEIPT' THEN 'PENDING'
      WHEN 'PARTIALLY_RECEIVED' THEN 'PARTIALLY_RECEIVED'
      WHEN 'RECEIVED' THEN 'RECEIVED'
      WHEN 'PARTIALLY_REFUNDED' THEN 'PARTIALLY_REFUNDED'
      WHEN 'REFUNDED' THEN 'REFUNDED'
      WHEN 'FORFEITED' THEN 'REFUNDED'
      WHEN 'CLOSED' THEN 'REFUNDED'
      ELSE 'PENDING'
    END
  )::"DepositStatus";

ALTER TABLE "deposits" ALTER COLUMN "status" SET DEFAULT 'PENDING';
DROP TYPE "DepositStatus_old";

-- Backfill statuses from ledger totals.
UPDATE "deposits" d
SET "status" = 'PENDING'
WHERE NOT EXISTS (
  SELECT 1 FROM "deposit_ledger_entries" e WHERE e."depositId" = d."id"
);

UPDATE "deposits" d
SET "status" = CASE
  WHEN t.credits - COALESCE(t.debits, 0) >= d."amountRequired" THEN 'RECEIVED'
  WHEN COALESCE(t.debits, 0) > 0 THEN
    CASE
      WHEN t.credits - t.debits > d."nonRefundableAmount" THEN 'PARTIALLY_REFUNDED'
      ELSE 'REFUNDED'
    END
  ELSE 'PARTIALLY_RECEIVED'
END::"DepositStatus"
FROM (
  SELECT
    "depositId",
    COALESCE(SUM(CASE WHEN "direction" = 'CREDIT' THEN "amount" ELSE 0 END), 0) AS credits,
    COALESCE(SUM(CASE WHEN "direction" = 'DEBIT' THEN "amount" ELSE 0 END), 0) AS debits
  FROM "deposit_ledger_entries"
  GROUP BY "depositId"
) t
WHERE d."id" = t."depositId";
