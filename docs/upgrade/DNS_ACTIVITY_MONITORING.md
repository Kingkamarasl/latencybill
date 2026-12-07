# DNS activity monitoring

## Scope

This feature stores DNS query events sent by registered MikroTik routers. It can show queried domain names, query type, client IP, router, time and the RADIUS customer associated with that IP/session when a matching accounting session exists.

A DNS lookup is **not proof that a person opened a website**. It does not reveal a page URL path, HTTPS content, messages or search terms, and it does not reliably identify every application. VPNs, encrypted DNS (DoH/DoT), cached answers and hard-coded IP addresses reduce visibility.

Use this capability only for legitimate network operations, with appropriate subscriber notice, access controls and retention limits.

## Architecture

- MikroTik sends remote `dns,!packet` log messages over UDP.
- The separate `dns:syslog` process listens on UDP port 5514 by default.
- The collector accepts messages only from source IPs matching an active tenant router's `ip_address` or `wg_tunnel_ip`.
- The tenant must explicitly enable collection in the DNS Activity page; otherwise events are discarded.
- Query events are linked to a RADIUS session by tenant, router, client IP and event time.
- The cleanup process enforces the tenant's retention setting (1–30 days, default 7).

## Server deployment

Set the collector environment variables:

- `DNS_SYSLOG_HOST`: interface address to bind (default `0.0.0.0`).
- `DNS_SYSLOG_PORT`: UDP listener port (default `5514`).
- `DNS_SYSLOG_ADVERTISE_HOST`: private/WireGuard server IP or hostname reachable from MikroTik routers; this is used in the generated router script.

Run the listener as a separate supervised process:

```bash
npm run dns:syslog
```

Allow inbound UDP 5514 only from registered router addresses or the WireGuard network. Do not expose the collector broadly to the public internet. The syslog protocol is UDP and is not authenticated or encrypted; use a trusted private network/tunnel and firewall source restrictions.

## MikroTik setup

1. Confirm clients use the MikroTik router as their DNS server. RouterOS DNS static entries and DNS logging do not see lookups sent directly to other resolvers.
2. In LatencyBill, open Network → DNS Activity and enable collection.
3. Copy the generated script and run it on each registered MikroTik router.
4. Confirm UDP 5514 can reach the collector over the private/WireGuard path.
5. Generate a test DNS lookup from a connected client and refresh the DNS Activity page.

The generated script creates/updates a remote logging action named `latencybill-dns` and adds a `dns,!packet` logging rule. Excluding `packet` avoids duplicate packet-level and query-level entries.

## Data handling

- Events are tenant-scoped and source routers must match an active registered router.
- Query history is retained for the configured number of days (1–30); default is 7.
- The collector stores only client IP, domain, query type, query ID, router and timestamp. It does not store DNS response payloads or user passwords.
- Customer matching is best-effort and depends on RADIUS accounting records being present and accurate.
- No HTTPS interception or TLS decryption is performed.

## Application restrictions

Domain and application restrictions are a separate policy stage. RouterOS can use DNS static FWD entries with firewall address lists, and RADIUS can return the MikroTik-Address-List attribute to place an authenticated client's IP in a policy address list. Those mechanisms will be added with explicit preflight, per-policy firewall rules, and reversible application controls; this collector does not apply restrictions by itself.

## References

- RouterOS DNS: https://manual.mikrotik.com/docs/network-management/dns/
- RouterOS RADIUS attributes: https://manual.mikrotik.com/docs/authentication-authorization-accounting/radius/
- RouterOS address lists: https://manual.mikrotik.com/docs/firewall-and-quality-of-service/firewall/address-lists/
- Example of MikroTik DNS remote-log format and analytics: https://github.com/publi0/mikrotik-dns
