# Subscriber access and activity management

## Included
- Tenant-scoped live connected-user inventory from active RADIUS sessions.
- Per-session Disconnect-Request with explicit NAS acknowledgement handling.
- Customer block/unblock action. Blocking sets the customer to `suspended` (which the RADIUS Access-Request handler rejects) and attempts to disconnect all active sessions.
- Disconnect outcomes are stored in `coa_requests`; a session is marked inactive only after a Disconnect-ACK.
- Customer activity view with session history, client MAC/IP, router, connection times, RADIUS accounting update count and upload/download counters.
- Additive indexes for tenant-scoped session and accounting lookups.

## Important behavior
- Unblocking restores authorization for future connections; it does not silently reconnect a subscriber.
- A blocked subscriber may remain visible in Connected Users if the NAS did not acknowledge a disconnect. Staff can retry the specific session disconnect after checking the router.
- RADIUS accounting counters can lag according to the router's interim-update interval.
- Existing session records and raw accounting records are preserved.

## What this telemetry does not show
RADIUS accounting records connection metadata and byte counters; it does not record websites, page URLs, page contents, or reliably identify every mobile application. HTTPS encryption and encrypted DNS limit what a network operator can infer from traffic alone.

Domain-category controls and application restrictions require a separately configured DNS filtering or router firewall policy. Such controls should be disclosed to subscribers, limited to the service's legitimate network-management purpose, and audited. They are not silently enabled by this stage.

## Deployment
Apply migration `015_subscriber_access_activity.sql` with the normal migration runner before deploying this feature. No production migration, router command, or deployment has been performed by this branch.
