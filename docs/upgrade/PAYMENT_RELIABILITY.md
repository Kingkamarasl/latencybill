# Payment reliability and Platform Admin integrations

## Scope

This upgrade adds a platform-owned Stripe configuration record, a permission-gated Platform Admin screen, server-side invoice-balance validation, retryable webhook event handling, and stricter payment settlement checks.

Tenant administrators do not manage provider credentials. The supported provider adapter in this code snapshot is Stripe; additional providers must implement the same provider contract and receive provider-specific signature, idempotency, reconciliation, and settlement tests before activation.

## Prerequisites

1. Back up the database and rehearse migration 011 against a sanitized copy.
2. Ensure `CREDS_ENC_KEY` is configured and stable before storing any provider credentials. Generate a key with `npm run keygen` and keep it in the deployment secret store. Losing this key makes encrypted provider credentials unrecoverable.
3. The Stripe adapter loads the `stripe` Node SDK optionally. Install and lock the Stripe SDK in the deployment build before enabling Stripe in Platform Admin. The adapter intentionally fails closed if the SDK is unavailable.
4. Ensure the platform staff member has the `finance.gateway_keys` permission. The system owner role receives all catalogued permissions; credential management should otherwise be granted sparingly.

## Migration and rollout

1. Apply `npm run migrate` during a controlled maintenance window. Migration 011 is additive and does not rewrite existing payment, invoice, wallet, or webhook rows.
2. Deploy the application code after the migration.
3. Open Platform Admin → Payment Integrations.
4. Enter the Stripe secret key and webhook signing secret. Values are encrypted with AES-256-GCM before storage and are never returned by the API.
5. Save the integration disabled first if you want to stage credentials, then enable it after verifying the Stripe webhook endpoint and the provider account.
6. Configure the Stripe webhook destination as `/api/webhooks/stripe` and subscribe to `checkout.session.completed`.
7. Run a low-value test invoice and verify that the pending payment becomes completed, the invoice is settled only when its full balance is covered, and webhook retries do not create a second payment.

## Payment safety behavior

- Checkout amount is derived from the invoice total less completed payments. A client-supplied amount is optional for compatibility but must match the server-calculated outstanding balance.
- Invoice currency must match the active gateway currency.
- A stable checkout idempotency key is derived from invoice, currency, and outstanding amount.
- Webhook settlement requires a matching pending payment row created by the application. Metadata alone cannot create or settle a payment.
- Provider amount, currency, customer, tenant, invoice, and intent must match the stored pending attempt.
- Completed payment attempts are idempotent. A retry after a process failure can finish the webhook event without double-crediting the invoice.
- Webhook events that fail settlement remain unprocessed and can be retried. Attempt count, last attempt, and a safe diagnostic are retained.
- Manual payments must match the invoice currency and cannot exceed its remaining balance.

## Operational limitations

- The queue and webhook delivery model is retry-safe, not mathematically exactly-once across external provider side effects.
- If a customer pays manually after a hosted checkout has already been created, the later provider callback is rejected when it would overpay the invoice. The provider charge then requires operator reconciliation; do not silently mark it as a normal invoice payment.
- This Stage 4 snapshot did not implement automated refunds, provider settlement reconciliation, or scheduled webhook retries. Stage 5 adds bounded Stripe webhook delivery recovery; see [WEBHOOK_RECOVERY.md](./WEBHOOK_RECOVERY.md). Provider-balance reconciliation and audited operator controls remain separate follow-up work.
- Do not enable live payments until the Stripe SDK is present in the deployment artifact, a test webhook has passed, and the existing database migration has been rehearsed.
- No production migration, deployment, payment capture, or refund is performed by this pull request.
