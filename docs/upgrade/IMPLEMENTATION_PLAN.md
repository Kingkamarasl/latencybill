# LatencyBill Upgrade Plan

## Upgrade decisions

- Scope: complete platform upgrade
- Delivery: staged
- First priority: automation
- Compatibility: preserve existing functionality and customer/business data
- Base branch: `main`
- Development branch: `upgrade/automation-stage-1`

## Safety rules

1. All work is isolated to this branch until reviewed and merged.
2. Never run migrations against production from development tooling.
3. Migrations must be additive and idempotent where possible; never drop customer, invoice, wallet, voucher, RADIUS, router, reseller, or tenant data.
4. Every schema change must have a documented rollback or compensating procedure.
5. Take and verify a database backup before applying migrations to any shared or production database.
6. Tenant-owned jobs must carry an explicit tenant context. Platform-wide jobs require a platform-level permission and an explicit scope.
7. Billing, wallet debits, renewals, invoice state changes, payment webhooks, and RADIUS disconnects must be idempotent and auditable.
8. No production deployment, production migration, or merge to `main` is part of this work without a separate review and approval.

## Staged delivery

### Stage 0 — Baseline and safety
- Record the current default branch and application structure.
- Review package scripts, existing smoke tests, migration runner, schema conventions, billing and RADIUS paths.
- Establish this development branch and document compatibility constraints.
- Capture baseline test results in the first implementation report.

### Stage 1 — Automation foundation (first priority)
- Replace ad-hoc timer/cron assumptions with a durable job execution model.
- Persist job definitions, execution attempts, status, timestamps, tenant scope, and safe error summaries.
- Add atomic job claiming/locking so multiple app instances cannot execute the same billing job concurrently.
- Add retries with bounded backoff, timeouts, dead-letter/failure visibility, and operator re-run controls.
- Make expiry and renewal operations idempotent at the database level.
- Ensure wallet debit, renewal invoice creation, subscription extension, and audit record are one consistent transaction.
- Enforce tenant scoping for API-triggered and scheduled jobs.
- Preserve current expiry behavior while moving execution behind the safer runner.

### Stage 2 — Billing automation workflows
- Expiry warning schedules and deduplication.
- Auto-renewal with wallet balance checks and duplicate protection.
- Payment success/failure follow-ups and invoice reminders.
- Low-wallet notifications, overdue handling, and voucher lifecycle events.
- Per-tenant enable/disable, schedules, quiet hours, and execution history.
- Explicit approval gates for suspensions, refunds, and bulk account changes where configured.

### Stage 3 — Platform Integration Manager
- Central Platform Admin configuration for payment, email, SMS, WhatsApp, and other providers.
- Encrypt provider secrets at rest; never return secret values to tenant-facing APIs.
- Provider adapters, test mode, connection checks, webhook verification, event deduplication, and delivery logs.
- Keep tenant OAuth grants separate from platform-wide provider credentials.
- Do not remove existing provider/environment configuration until a backward-compatible migration path is proven.

### Stage 4 — Network operations automation
- Router online/offline events, reachability and latency checks, packet-loss monitoring, bandwidth thresholds, and interface alerts.
- Scheduled configuration backups with retention and change comparison.
- Safe MikroTik actions with role checks, tenant ownership checks, audit trails, and confirmation for disruptive changes.

### Stage 5 — Customer and reseller workflows
- Renewal links, receipts, wallet top-ups, customer notifications, voucher delivery, reseller commissions, and self-service history.
- Preserve existing customer and reseller portals and API contracts.

### Stage 6 — AI operations assistant
- Read-only operational summaries and anomaly explanations first.
- Human approval before any payment, suspension, or router command.
- Provider usage limits, cost visibility, and platform-managed credentials.

### Stage 7 — Release hardening
- Regression, tenant-isolation, concurrency, migration, webhook, and RADIUS tests.
- Staging rollout and migration rehearsal using a recent sanitized backup.
- Document deployment, monitoring, and rollback steps before release.

## Initial audit findings to address

1. `scripts/expiry-cron.js` treats an absent `TENANT_ID` as all-tenant scope. API-triggered runs must not inherit this unsafe default for tenant administrators.
2. Auto-renewal currently creates the invoice before calling the wallet renewal service. The sequence needs transactional/idempotent protection against overlapping workers and partial failures.
3. Expiry warnings use a read-then-send deduplication check; concurrent workers can race. Enforce a durable deduplication key/claim.
4. The migration runner supports ordered SQL migrations in individual transactions. New migrations must follow its filename and rollback-comment convention.
5. Existing smoke tests are chained by `npm test`; preserve and extend them rather than replacing them.

## Stage 1 acceptance gates

- Two workers attempting the same job cannot both claim it.
- A repeated renewal attempt cannot create a second charge/debit or duplicate paid invoice.
- A failure between invoice creation and wallet debit leaves no inconsistent paid invoice.
- Tenant-scoped API users cannot trigger cross-tenant expiry/suspension work.
- Expiry notifications are deduplicated under concurrent execution.
- Existing RADIUS, wallet, onboarding, auth, and Platform Admin smoke tests remain passing.
- Migration status can be checked without applying changes; migration is additive and tested against both an empty database and a copy of the existing schema.

## Current execution status

- [x] Confirm repository and default branch.
- [x] Create isolated development branch.
- [x] Review package scripts, migration runner, expiry job, wallet service, and key server paths.
- [x] Add the staged implementation plan.
- [x] Add a transaction-scoped PostgreSQL advisory-lock helper.
- [x] Add and register offline smoke tests for lock acquisition, busy locks, rollback, and resource release.
- [x] Add a GitHub Actions workflow for the automation and full regression suites.
- [x] Open draft pull request #2 for Stage 1 review.
- [x] Run the new lock smoke test locally with Node.js 22; all 14 checks passed.
- [x] Full existing regression suite passed in GitHub Actions run #13 on the previous implementation snapshot.
- [x] Wallet renewal is protected by a transaction-scoped PostgreSQL advisory lock and customer row lock.
- [x] Legacy invoiceId-based renewal calls return the prior transaction instead of debiting twice.
- [x] Stale renewal candidates are rejected after another worker has extended expiry.
- [x] API-triggered expiry automation now receives the authenticated tenant ID and fails closed without tenant context.
- [x] WalletService batch renewal requires an explicit tenant ID.
- [x] Confirm CI after tenant-scope changes: GitHub Actions run #17 passed the full existing regression suite.
- [x] Add race-safe expiry-notification claims with a 20-hour cooldown and 15-minute lease.
- [x] Add durable expiry-cron job history with succeeded/failed status and summary JSON.
- [x] Add migration 009 for automation job history and notification claims, with manual rollback instructions.
- [x] Add PostgreSQL integration tests for competing notification claims, advisory locks, and job history persistence.
- [x] GitHub Actions run #58 passed migration 009 on disposable PostgreSQL, notification/advisory-lock integration tests, and the full regression suite.
- [ ] Rehearse migration 009 against a sanitized copy of an existing installation before production release.

## Explicitly out of scope until separately approved

- Production database changes or deployment.
- Merging into `main`.
- Destructive schema/data changes.
- Replacing the existing RADIUS, billing, customer, reseller, or router systems wholesale.
