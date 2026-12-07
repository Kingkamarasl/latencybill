# Network activity monitoring — NetFlow v5/v9/IPFIX foundation

## What this increment provides

LatencyBill can optionally receive MikroTik RouterOS Traffic-Flow exports using NetFlow v5, NetFlow v9 and IPFIX over UDP. The collector:

- accepts NetFlow v5, NetFlow v9 and IPFIX datagrams over IPv4 UDP;
- learns v9/IPFIX templates and decodes supported standard fields, including IPv4/IPv6 endpoints, ports, protocol, interfaces, packet/byte counters and common flow timestamps;
- isolates template IDs by protocol version and expires cached templates after one hour without refresh;
- validates packet version, record count, datagram length and timestamps;
- accepts exporters only when the UDP source address uniquely matches an active router's registered `ip_address` or `wg_tunnel_ip`;
- attributes a flow to a customer only when one of the flow endpoint IPs matches an active RADIUS session on that same router and tenant;
- stores flow tuple, ports, protocol, TCP flags, packet/byte counters and timestamps;
- uses a deterministic fingerprint to ignore duplicate UDP exports;
- applies tenant scoping to all dashboard API reads;
- exposes collector status and a generated RouterOS setup script without changing the router automatically.

The collector does not capture packet payloads, decrypt HTTPS, or claim to know the exact website or application. Domain-level visibility requires a separate DNS telemetry stage. DNS event ingestion, retention controls and enforcement remain separate follow-up increments. IPv6 endpoints are supported in template-decoded flow records, but the UDP collector itself currently binds IPv4.

## Configuration

Set the following environment variables on the LatencyBill API host:

- `NETFLOW_ENABLED=true`
- `NETFLOW_BIND_ADDRESS=0.0.0.0` (or a specific interface address)
- `NETFLOW_PORT=2055`
- `NETFLOW_ADVERTISED_HOST=<collector IPv4 address reachable by routers>`

Keep the collector disabled until the host firewall and network perimeter are configured. Permit inbound UDP only from the known router exporter addresses. NetFlow v5 is an unauthenticated UDP protocol; matching a router source IP is a useful admission check but is not cryptographic authentication and does not prevent source-IP spoofing by an attacker able to spoof permitted addresses.

The collector uses the existing PostgreSQL database. Run `npm run migrate`; migration `014_network_flow_telemetry.sql` creates the additive `network_flows` table and indexes. PostgreSQL `INET` columns store both IPv4 and IPv6 endpoint addresses. No existing billing/session data is rewritten or deleted.

For exporter admission, the UDP source address observed by the API host must match the router's registered `mikrotik_devices.ip_address` or `wg_tunnel_ip`. If the router sends through a different source/NAT address, this first increment will reject it as an unknown exporter; do not weaken the source check globally. Use the WireGuard tunnel path or update the registered router address through the normal admin workflow before enabling export.

## RouterOS setup

The admin-only endpoint `GET /api/devices/:id/traffic-flow-setup` returns a copyable script only when the collector is enabled and an IPv4 advertised address is configured. The script enables Traffic-Flow and adds a NetFlow v5 target. It does not execute commands on the router.

Review the router's current configuration first, then apply the generated script manually. Verify with:

```routeros
/ip traffic-flow print
/ip traffic-flow target print
/ip traffic-flow monitor duration=5
```

RouterOS Traffic-Flow processes traffic handled by the router CPU. Hardware-offloaded switching/bridging traffic may not appear in exported flows. Interface scope and hardware offload behavior should be tested on the target router before treating totals as complete.

## API

- `GET /api/network/telemetry/status` — collector state and process counters; staff access.
- `GET /api/network/flows?from=<ISO timestamp>&deviceId=<UUID>&customerId=<UUID>&limit=100` — tenant-scoped flow records; staff access. Default window is the last 24 hours, maximum query window is 30 days, maximum page size is 500.
- `GET /api/devices/:id/traffic-flow-setup` — generated RouterOS commands; admin access.

Customer attribution is best-effort and occurs at ingest time against the active session IP mapping. Flows that cannot be mapped to an active customer session remain associated with the tenant/router only. The collector does not retroactively reassign them.

## Operational safeguards and next work

- Do not expose UDP 2055 publicly to the whole internet. Allowlist router exporter source IPs at the host firewall and, where possible, receive exports over WireGuard.
- Monitor collector counters for malformed packets, unknown exporters and duplicate records.
- Establish a tenant-configurable data-retention policy before enabling long-running production collection at scale.
- Template state is held in process memory and is not persisted. After a collector restart, a v9/IPFIX exporter must resend its templates before its data sets can be decoded. Template-based decoding currently handles fixed-length standard fields; variable-length IPFIX fields and enterprise-specific information elements are not decoded. Unsupported/unknown template data sets are ignored safely. Next increments: DNS query telemetry with privacy/retention controls, activity dashboard and domain enrichment, then policy enforcement with explicit operator approval and rollback.
