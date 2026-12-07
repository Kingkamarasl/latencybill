# Durable automation worker operations

## Architecture

- `automation_jobs` is the durable queue. Enqueue uses a caller-supplied idempotency key.
- Workers claim one job at a time with PostgreSQL `FOR UPDATE SKIP LOCKED`, a random lease token and an expiring lease.
- A worker must renew its lease. It can complete or fail a job only while it owns the lease token.
- Expired leases are reclaimed. An attempt is recorded in `automation_job_runs`; abandoned running history is marked failed when a lease expires.
- Retries use bounded exponential backoff. After the configured attempt limit, a job moves to `dead` and is not automatically executed again.
- Job types are allowlisted in `lib/automation/job-queue.js`. Payloads are validated before they enter the worker. Never execute shell commands or arbitrary module names from a payload.
- The expiry handler has a second PostgreSQL advisory lock per tenant scope, preventing concurrent CLI and queue executions from overlapping.

## Currently registered handler

Only `expiry_cron` is enabled. Its wallet renewal path uses database transactions and stale-expiry guards; notification sends use per-recipient claims/cooldowns; suspension and overdue updates are state-based. Email delivery remains at-least-once: a provider may accept a message just before a process crashes, so an eventual retry can send a duplicate in that narrow failure window.

Do not register payment capture, refunds, external provisioning, or other irreversible handlers until their own provider idempotency keys, reconciliation path and compensation behavior are implemented and tested.

## Deployment model

After migration 010 has been rehearsed and applied to the target database:

1. Rehearse and apply migration 010 before deploying application code that reads the queue tables.
2. Deploy the worker service, but do not enable the queue scheduler yet.
3. Disable the legacy direct expiry cron so it cannot contend for the expiry-cycle advisory lock.
4. Start one long-lived worker service: `npm run automation:worker`.
5. Run the scheduler from cron every five minutes: `*/5 * * * * cd /app && npm run automation:schedule`.
6. The scheduler uses a UTC-hour idempotency key and checks for an existing queued/running expiry job, preventing duplicate and overlapping hourly cycles.
7. Monitor worker process health, database connectivity, queued age, failed attempts and dead-letter count.

Worker configuration (optional):
- `AUTOMATION_WORKER_ID`: stable operator-readable worker name; defaults to a process-specific ID.
- `AUTOMATION_LEASE_SECONDS`: 30–900, default 120.
- `AUTOMATION_POLL_MS`: 1,000–30,000, default 5,000.
- `AUTOMATION_JOB_TIMEOUT_MS`: 60,000–3,600,000, default 2,700,000.

## Safety and rollout

- Migration 010 is additive and introduces only queue metadata plus a nullable foreign key on automation run history.
- Apply it first to a sanitized copy of the existing database and inspect row counts, constraints and query plans.
- Deploy worker and scheduler as separate processes after the migration is confirmed.
- Start with one worker and observe a complete expiry cycle before increasing concurrency.
- Do not enable manual retry for dead jobs until operator authorization, audit events and explicit retry eligibility checks are implemented.
- No production migration or deployment is performed by this branch.
