# Stripe webhook recovery worker

## Scope

Migration 012 adds bounded retry scheduling and expiring retry leases to the existing `webhook_events` records. The one-shot worker retrieves the original event from Stripe's authenticated Events API and reuses the existing transactional invoice settlement function. It does not trust a payload supplied by a caller and does not create a new payment attempt.

## Deployment sequence

1. Back up the database and rehearse the additive migration against a sanitized copy.
2. Apply migrations with `npm run migrate` during a controlled maintenance window.
3. Deploy the application code.
4. Confirm the Stripe integration is enabled in Platform Admin and that the server has the Stripe SDK installed.
5. Schedule `npm run payment:webhook-retry` every 2 minutes using the same environment and database credentials as the application.
6. Monitor worker output and the existing Platform Admin payment/webhook diagnostics before enabling live payment traffic.

Example cron entry:

```cron
*/2 * * * * cd /path/to/latencybill && npm run payment:webhook-retry >> /var/log/latencybill-webhook-retry.log 2>&1
```

The command is one-shot and safe to run on multiple instances. Database row locks and lease tokens fence concurrent workers. Configure `STRIPE_WEBHOOK_RETRY_BATCH_SIZE` (1-100, default 20) and `STRIPE_WEBHOOK_RETRY_LEASE_SECONDS` (30-900, default 120) only when operationally necessary.

## Retry behavior

- Only failed, unprocessed Stripe events are eligible.
- Retry claims use `FOR UPDATE SKIP LOCKED` and a time-limited lease token.
- Retry delay grows exponentially from 30 seconds and is capped at one hour.
- A maximum of eight worker retries is allowed; exhausted events are retained and marked dead for operator investigation.
- Stripe event retrieval is supported for events still available through Stripe's Events API (currently 30 days).
- Settlement still requires a matching pending local payment attempt and verifies invoice, tenant, customer, amount, currency, and paid status.
- If a manual payment or another settlement has already consumed the invoice balance, the retry is rejected rather than creating an overpayment.
- A stale worker cannot finalize an event after its lease has been replaced.

## Important limitations

- This is webhook delivery recovery, not a full provider-balance reconciliation process. It does not scan Stripe balance transactions or automatically resolve charges that have no matching local pending payment.
- The Stripe Node SDK remains an optional runtime dependency in this branch; install and lock a reviewed SDK release in the deployment build before enabling the worker. The worker fails closed if the SDK is unavailable.
- No live payment, refund, production migration, or deployment is performed by this change.
