# Connected-user access controls

## What the Sessions page now does

The live session table includes the owning customer ID and account status so operators can act on the correct customer record rather than confusing the session-row ID with the customer ID.

- **Kick** sends the existing RADIUS Disconnect-Request for the customer.
- **Block** changes the customer status to `suspended` and then attempts to disconnect the active session.
- **Unblock** restores the customer status to `active`.
- CoA and disconnect actions use the customer ID expected by the existing API.
- UI actions are hidden for roles that the backend does not authorize (admin/operator for access control and disconnect; admin for CoA).

The RADIUS authentication path only accepts customers whose status is `active`, so suspension prevents subsequent authentication. If a router does not acknowledge the disconnect, the account remains suspended and the existing session may persist until the router/session times out; the UI reports this partial outcome instead of claiming a successful kick.

## Data and privacy boundary

The current RADIUS accounting records provide session start/stop, customer, NAS, calling-station/MAC, framed IP and upload/download byte counters. They do **not** identify the exact websites visited or reliably identify applications. HTTPS encryption, QUIC, VPNs and DNS-over-HTTPS limit what a router can infer from packet metadata.

Reliable network activity visibility is a separate stage requiring explicit traffic-flow/DNS telemetry, retention controls, tenant permissions and clear customer disclosure. It must not be presented as full browsing history based only on RADIUS accounting.
