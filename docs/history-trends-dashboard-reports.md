# Dashboard and Reports

This module adds read-only operational and financial reporting on top of the
existing vehicle, rider, rental, collection, service, inventory and staff
workflows. All endpoints are authenticated and authorized through the existing
RBAC middleware.

Status history time-series trends were removed. Vehicle, rider and service
status mutations stamp `statusChangedAt` on the record instead of appending
history rows.

## Permissions

| Permission | ADMIN | SUPERVISOR |
| --- | --- | --- |
| `dashboard:read` | yes | yes |
| `report:read` | yes | yes |

New permissions are registered in `src/registry/perm.ts` and granted by
`getRolePermissionBuckets`. Dashboard and reports aggregate financial data, so
they are limited to `ADMIN` and `SUPERVISOR`.

## Dashboard

```http
GET /dashboard
```

Returns a live snapshot in one read. It takes no query parameters and is not
date-filtered.

```json
{
  "success": true,
  "data": {
    "vehicles": { "active": 42, "idle": 10, "service": 3, "damaged": 1, "total": 56 },
    "riders": { "active": 38, "idle": 7, "total": 45 },
    "collections": {
      "total": "125000.00",
      "received": "98000.00",
      "pendingRiders": "18000.00",
      "overdueRiders": "9000.00"
    }
  }
}
```

| Section | Field | Definition |
| --- | --- | --- |
| `vehicles` | `active` | Non-deleted, active vehicles with status `DEPLOYED` |
| | `idle` | Status `IDLE` |
| | `service` | Status `IN_SERVICE` |
| | `damaged` | Status `DAMAGED` |
| | `total` | Sum of the four statuses |
| `riders` | `active` | Non-deleted riders with `user.status = ACTIVE` and an `ACTIVE` deployment |
| | `idle` | Same active riders with no `ACTIVE` deployment |
| | `total` | `active + idle` |
| `collections` | `total` | Sum of `RentalDue.amountDue` for B2C (rider) rentals |
| | `received` | Sum of `RentalDue.amountCollected` for B2C dues |
| | `pendingRiders` | Sum of B2C `outstandingAmount` not yet past due |
| | `overdueRiders` | Sum of B2C `outstandingAmount` where `oldestUnpaidPeriodEnd` is before today (UTC) |

Collection amounts cover generated rent dues only. Deposit receipts are
excluded, and the `received`, `pendingRiders` and `overdueRiders` buckets add up
to `total`. Overdue is derived from the calendar day of
`oldestUnpaidPeriodEnd`, so it does not depend on the last persisted
`RentalDue.status`. Money is returned as a 2-decimal string.

The per-section routes remain available. Their legacy response keys are kept for
existing clients (`deployed` maps to `active`, `inService` maps to `service`):

| Route | Response |
| --- | --- |
| `GET /dashboard/vehicles` | `{ total, idle, deployed, inService, damaged }` |
| `GET /dashboard/riders` | `{ total, deployed, idle }` |
| `GET /dashboard/rentals` | B2B and B2C active rental splits |

## Reports

Authenticated `GET /reports/*` endpoints return tabular JSON (or CSV via
`format=csv`) for riders, vehicles, hubs, staff, rentals, collections,
services, spares and inventory. Date windows use the shared
`resolveTrendRange` helper.
