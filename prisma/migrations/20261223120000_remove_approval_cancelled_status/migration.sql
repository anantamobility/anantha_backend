-- Remove CANCELLED from ApprovalStatus.
ALTER TABLE "approval_requests" ALTER COLUMN "status" DROP DEFAULT;
ALTER TYPE "ApprovalStatus" RENAME TO "ApprovalStatus_old";
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
ALTER TABLE "approval_requests" ALTER COLUMN "status" TYPE "ApprovalStatus" USING "status"::text::"ApprovalStatus";
ALTER TABLE "approval_requests" ALTER COLUMN "status" SET DEFAULT 'PENDING';
DROP TYPE "ApprovalStatus_old";

-- Requesters do not get approval queue access.
DELETE FROM "_PermissionToRole"
WHERE "A" IN (
  SELECT "id" FROM "permissions" WHERE "resource" = 'approval' AND "action" = 'read'
)
AND "B" IN (
  SELECT "id" FROM "roles" WHERE "name" = 'SUPERVISOR'
);
