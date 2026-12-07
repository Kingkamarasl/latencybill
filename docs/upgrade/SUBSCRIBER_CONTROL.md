# Subscriber control center

## Included

- Tenant-scoped block and unblock endpoints for subscriber accounts.
- Blocking moves the account to `suspended`, stores who/when/why metadata, audits the change, and sends a RADIUS Disconnect-Request to every active session.
- A failed Disconnect-Request does not falsely mark the session inactive; it remains visible for retry/inspection.
- The RADIUS authentication path already accepts only active customers, so a blocked subscriber cannot create a new session.
- Unblock checks expiry/grace-period and overdue invoices before restoring the account to `active`.
- The connected-session list includes customer ID/status, router, IP, MAC, counters, search, and block/unblock/activity actions.
- A subscriber activity endpoint/page shows RADIUS session history, accounting events and byte counters.

## Activity visibility boundaries

This stage reports connection/session activity and RADIUS accounting. It does not record exact websites, page URLs, private messages, or encrypted application content.

Domain-level telemetry requires a configured DNS resolver/logging integration (for example, AdGuard Home or Technitium) that records client IP and queried domain. Even then, a DNS query is not proof that a page was viewed, and HTTPS hides page paths/content. Application restrictions should be enforced by a resolver or router policy engine with explicit per-subscriber mapping; they should not be presented as guaranteed when a protocol or shared CDN makes the app unidentifiable.

## Data safety

The migration is additive. Existing customers, sessions, accounting records, vouchers and invoices are preserved. Blocking does not delete a customer or session history.
