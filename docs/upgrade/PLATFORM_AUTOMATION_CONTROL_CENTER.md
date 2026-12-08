# Platform Automation Control Center

## Scope

The Platform Admin console exposes cross-tenant automation observability using the existing staff-session realm and the existing `jobs.view` RBAC permission.

This release is intentionally read-only. It provides:
- 24-hour and lifetime execution counters
- Current queued/running counts
- Recent failures with bounded, redacted error text
- Filterable execution history and stable cursor pagination
- Per-run detail, timestamps, duration, scope, attempts, result summary and idempotency key

## API

All endpoints are mounted below `/api/platform` and require a valid Platform Admin staff session plus `jobs.view`.

- `GET /automation/summary`
- `GET /automation/jobs?status=&jobKey=&tenantId=&limit=&cursor=`
- `GET /automation/jobs/:id`

Tenant IDs and run IDs are validated before querying. Filters use parameterized SQL. Page size is bounded to 100. Pagination uses an opaque base64url cursor containing the last row's timestamp and UUID; ordering is deterministic by `created_at DESC, id DESC`.

Error text is redacted and truncated before being returned. The API does not expose provider credentials, tenant secrets or raw environment variables.

## Retry policy decision

Retry controls are deliberately not exposed in this release. The current expiry cron is a CLI process rather than a durable worker queue. A safe retry implementation must first persist the original execution scope and attempt lineage, enforce a distributed per-job lock, cap attempts/backoff, and prove that every side effect is idempotent. A UI-only retry button would be unsafe and could trigger cross-tenant or duplicate billing actions.

The next automation-runner stage should introduce a durable retry request/claim model, worker leases, bounded exponential backoff, dead-letter visibility, and audit records before enabling operator-triggered retries.

## Verification

CI builds the Platform Admin frontend and runs the backend smoke suite. PostgreSQL migration and integration tests remain in the existing CI pipeline. Production migration and deployment are not part of this change.
