# Router recovery verification worker

Router reboot and RouterOS upgrade commands are dispatched once by the API. A durable `router_recovery_check` job is then enqueued in the existing PostgreSQL automation queue. The worker performs **read-only** `systemHealth` checks and never repeats the maintenance command.

## Production process requirement

Run the existing automation worker as a separate, continuously running process using the same release, database, and runtime secrets as the API:

```bash
npm run automation:worker
```

The API process alone does not consume queued jobs. If the worker is not running, operations remain in `dispatched` until a worker is started. Configure this as a separate worker service/process in the hosting platform; do not replace the API's normal `npm start` command.

The worker also processes the existing `expiry_cron` automation jobs, so deploy one or more worker instances only where the queue's shared PostgreSQL lease semantics are available. Multiple instances are safe to claim work concurrently.

## Recovery behavior

- The API atomically records the dispatch event and enqueues a tenant-scoped job after RouterOS accepts reboot/upgrade.
- The first health check is delayed briefly to allow the router to restart.
- The worker reconnects through the existing RouterOS service, including WireGuard tunnel routing.
- It records `verified` only after live system data is returned.
- Failed read-only checks are retried with a short bounded delay. After the configured ten attempts, the operation becomes `verification_timeout`.
- A missing/deleted device or an operation already in a terminal state is safely skipped.
- Lease expiry and `FOR UPDATE SKIP LOCKED` protect against concurrent workers and stale claims.

## Operations and troubleshooting

1. Confirm migrations `010_durable_automation_queue.sql` and `011_router_operation_history.sql` have been applied.
2. Confirm the worker process is running and can connect to PostgreSQL.
3. Check `automation_jobs` for `router_recovery_check` rows and their status/last_error.
4. Check `router_operations` and `router_operation_events` for the user-facing audit state.
5. If verification times out, inspect router reachability, RouterOS API enablement, API credentials, firewall rules, and WireGuard tunnel state. Do not repeat reboot/upgrade solely because verification timed out.

No production router command is issued by the worker; only the original authenticated API action can dispatch maintenance.

## Guided configuration audit

Guided router configuration mutations are also recorded in the tenant's router operation history. The audit stores the section, operation, RouterOS item identifier, allowlisted scalar attributes, actor, and linked pre-change backup/automatic rollback job IDs when applicable. Free-text `comment` values are deliberately omitted from the audit to avoid persisting arbitrary text that could contain sensitive information. Existing snapshot-before-change and timed rollback behavior remains in place.

## Read-only firmware maintenance inventory

The tenant-facing Router maintenance page exposes a read-only fleet inventory at `/network/maintenance`. It checks at most three routers concurrently and caps one report at 200 devices. The endpoint is tenant-scoped and returns only router identity, connectivity, installed/latest RouterOS version, update channel, update availability and bounded error details. Encrypted API credentials are loaded internally for connection setup and are never returned in the inventory response.

The report can be exported as CSV from the browser. It is generated on demand and is not persisted as a historical snapshot. An unreachable router or an incomplete RouterOS update response is marked for review; the UI does not assume that missing version data means an update is available.

This stage does not change update channels, install packages, reboot routers or schedule maintenance. Compatibility decisions and scheduled maintenance require a separate approval workflow with per-router preflight checks, backup validation, maintenance windows, explicit operator approval and durable recovery tracking.

The inventory also reads RouterOS architecture and board identity plus RouterBOOT current/upgrade firmware values when the hardware exposes them. A RouterBOOT firmware difference is reported separately from a RouterOS package update; this page does not execute `/system/routerboard/upgrade`. These values are preflight evidence, not a definitive hardware support verdict. Unsupported RouterBOARD metadata remains unknown rather than being treated as a failure.

## Maintenance planning and administrator approval

Migration `012_router_maintenance_windows.sql` adds tenant-scoped maintenance windows and router task assignments. Migration `013_router_maintenance_approval.sql` adds administrator approval metadata and per-task execution-state placeholders. Operators can create future plans for firmware review, RouterOS upgrade, RouterBOOT firmware upgrade, reboot or configuration backup, and cancel a plan. The API validates explicit timezone-bearing timestamps, a future start, a maximum 24-hour window, tenant ownership of every router, duplicate tasks and overlapping planned windows for the same router.

An administrator can explicitly approve a planned window. Approval is tenant-scoped, recorded with the approving administrator and timestamp, and rejected for expired windows or windows without tasks. Repeated approval is idempotent. New plans allow one task per router per window so the same router is not subjected to concurrent maintenance jobs.

The approved-task scheduler is `npm run maintenance:scheduler`; run it every minute as a separate scheduled process. It enqueues only approved, currently active window tasks into the durable PostgreSQL queue. The existing `npm run automation:worker` process now handles those task jobs as well as expiry and recovery jobs.

Execution safeguards:
- Every task rechecks tenant ownership, approval, cancellation and window boundaries while locking the window/task rows before claiming the task.
- Each maintenance task job has one attempt. A worker interruption or ambiguous result is sent to manual review; disruptive commands are never blindly replayed.
- Firmware review is read-only. Configuration backup stores a fresh RouterOS export in the existing backup table.
- RouterOS upgrade performs a fresh update check and requires an available update plus a successful fresh configuration backup.
- Reboot also requires a successful fresh configuration backup.
- RouterOS reboot/upgrade operations are recorded before dispatch and enqueue the existing read-only recovery verification job after dispatch.
- Cancellation is blocked while a task is running or awaiting recovery verification.
- RouterBOOT upgrade remains deliberately unsupported and is marked for manual review without sending a command.

Before enabling the scheduler in production, apply migration 013, deploy the matching API and worker release, confirm the automation worker is running, and then schedule `npm run maintenance:scheduler` once per minute. No production migration, deployment or live router action has been performed by this development work.
