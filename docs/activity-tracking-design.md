# Device Activity Tracking — Architecture & Schema (STEP 1, pending approval)

Decisions locked: integrate into this repo (Express + pg + built-in RADIUS) · ClickHouse for raw
flow/DNS · pmacct/nfacctd collector · EU/GDPR-style privacy. Domain-level logging only — no URLs,
no TLS interception, ever.

## 1. Architecture (text diagram)

```
                        MikroTik routers (per tenant, behind NAT/CGNAT)
                        ├── PPPoE / hotspot customers
                        │
   WireGuard (wg-billing, existing onboarding)
        │
        ├── Traffic Flow exports (NetFlow v9, UDP 2100, pre-NAT src IP)
        │        │
        │        ▼
        │   ┌──────────┐  JSON to Kafka topic "flows"   ┌───────────┐   Kafka engine + MV   ┌────────────────┐
        │   │ nfacctd  │ ─────────────────────────────► │ Redpanda  │ ────────────────────► │   ClickHouse   │
        │   │ (pmacct) │                                │ (1 cont.) │                       │ activity.*     │
        │   └──────────┘                                └───────────┘                       │  flow_raw      │
        │                                                                                    │  dns_raw       │
        ├── DNS: clients use the server's Unbound (routed via WG; hotspot DNS exempt          │  ip_leases     │
        │   from NAT — see §4)        │                                                       │  domain_rules  │
        │                             ▼                                                       └───────┬────────┘
        │                        ┌─────────┐  query log (client IP, qname, time)                     │
        │                        │ Unbound │ ──► file ──► dns-tailer (activity-worker) ──► batch ────┤
        │                        │  + RPZ  │           (category blocking happens IN Unbound         │
        │                        └─────────┘            via RPZ zones generated per filter profile) │
        │                                                                                             │
        └── RADIUS auth/acct (existing built-in server)                                               │
                     │                                                                                │
                     ▼                                                                                ▼
        PostgreSQL (existing): sessions, accounting_records ──► lease-sync worker ──► CH ip_leases
                     │                                                  (activity-worker, every 30–60s)
                     │
                     ├── usage_hourly / usage_daily        ◄── roll-up workers (hourly/daily):
                     ├── domain_rules / app_categories         CH JOIN flow_raw × ip_leases ×
                     ├── activity_alerts                       domain_rules → aggregate → PG summaries
                     └── tenants.* activity settings
                     │
                     ▼
        Express API (existing server.js, tenant middleware + JWT roles):
          /api/activity/...  (staff; every detail view audit-logged)
          /api/customer/me/activity/...  (customer self-view)
          /api/activity/live/:customerId  → SSE stream (no Socket.IO dependency in this repo;
                                            SSE is one-way, dependency-free, same UX for gauges)
                     │
                     ▼
        React frontend (existing app, Recharts already in package.json):
          Activity page (staff) + Portal usage page (customer) — shared TS types in
          frontend/src/lib/types.ts; backend documented with JSDoc DTO comments.
```

New docker-compose services: `clickhouse`, `redpanda`, `nfacctd`, `unbound`, `activity-worker`.
The collector path is out-of-process by construction (nfacctd is C, worker is separate Node) —
the Express API never parses packets.

**Why pmacct/nfacctd + Kafka bridge:** NetFlow v9/IPFIX is template-stateful; maintained pure-Node
parsers are thin/aging. pmacct is the de-facto ISP-standard collector. It has no reliable native
ClickHouse writer, so the documented, supported path is its Kafka plugin → ClickHouse `Kafka`
engine table + materialized view. Redpanda (single binary, Kafka API) keeps that hop to one small
container. Backpressure: Kafka absorbs bursts; ClickHouse MV consumes at its own pace; nfacctd
aggregates in memory before export. Dropped-packet visibility via nfacctd stats + a `collector_heartbeat`
row the worker checks.

**Lighter fallback (if Redpanda is unacceptable):** nfacctd `print` plugin → rotated JSON files →
Node tailer → ClickHouse HTTP inserts. Same CH schema; weaker burst tolerance. Flag if you prefer this.

## 2. Identity mapping (the hard part, solved without ClickHouse mutations)

Problem: flows/DNS carry IPs, not customers; IPs are reused over time (PPPoE re-dials, hotspot leases).

- The existing RADIUS layer already records the truth: `sessions` (customer_id, session_id,
  calling_station_id MAC, framed_ip_address, nas_ip, start_time, stop_time, tenant_id, device_id).
- **lease-sync worker** mirrors those rows into ClickHouse `ip_leases` as *append-only versions*
  (ReplacingMergeTree): `(ip, lease_start, lease_end NULL while active, customer_id, tenant_id,
  device_key, router_id, session_id)`. Re-insert on close; queries use `FINAL`/argMax.
- Raw rows are stored **unattributed**; attribution is a JOIN at aggregation time:
  `flow_raw.src_addr = ip_leases.ip AND event_time BETWEEN lease_start AND lease_end`.
  No mutations, IP reuse is handled correctly by the time-window join.
- Roll-ups materialize the join once per hour/day into PostgreSQL summaries → dashboards never
  join raw tables. Live-throughput SSE runs the join over the last 60s window only.
- `device_key` = MAC for hotspot (NetFlow `IN_SRC_MAC`, exported when Traffic Flow is bound to the
  hotspot/LAN interface), PPPoE interface/username otherwise. Per-device granularity within one
  customer is best-effort: if the router doesn't export MACs, data rolls up to customer level and
  the UI says so. (Verify against your RouterOS version in the build step.)
- Cross-tenant isolation: every CH query is filtered by `tenant_id` resolved from the lease join;
  rows that never attribute (scanners, infra) are tenant 0 and invisible to all tenants.

## 3. Schema

### 3.1 ClickHouse (`activity` database)

```sql
-- Ingest from Kafka (nfacctd JSON)
CREATE TABLE activity.flow_queue (
  event_type   String,
  src_addr     IPv4,  dst_addr IPv4,
  src_port     UInt16, dst_port UInt16,
  proto        UInt8,
  packets      UInt64, bytes UInt64,
  timestamp    DateTime64(3),
  exporter_ip  IPv4,            -- router (tunnel IP) that sent the flow
  src_mac      String DEFAULT '',
  if_in        String DEFAULT '', if_out String DEFAULT ''
) ENGINE = Kafka
SETTINGS kafka_broker_list = 'redpanda:9092',
         kafka_topic_list = 'flows',
         kafka_group_name = 'ch-flow-consumer',
         kafka_format = 'JSONEachRow';

-- Raw flows, 14-day default TTL (per-tenant overrides enforced by purge job, §3.4)
CREATE TABLE activity.flow_raw (
  event_time  DateTime64(3, 'UTC'),
  router_id   Nullable(UUID),
  src_addr    IPv4,  src_port UInt16,
  dst_addr    IPv4,  dst_port UInt16,
  proto       UInt8,
  packets     UInt64, bytes UInt64,
  src_mac     LowCardinality(String),
  direction   Enum8('unknown'=0,'up'=1,'down'=2)
) ENGINE = MergeTree
PARTITION BY toYYYYMMDD(event_time)
ORDER BY (src_addr, event_time, dst_addr)
TTL toDateTime(event_time) + INTERVAL 14 DAY DELETE
SETTINGS index_granularity = 8192;

CREATE MATERIALIZED VIEW activity.flow_mv TO activity.flow_raw AS
SELECT
  timestamp AS event_time,
  NULL AS router_id,               -- resolved by lease join (exporter_ip → device)
  src_addr, src_port, dst_addr, dst_port, proto, packets, bytes, src_mac,
  CAST('unknown', "Enum8('unknown'=0,'up'=1,'down'=2)") AS direction
FROM activity.flow_queue;

-- DNS queries (domain-level ONLY)
CREATE TABLE activity.dns_raw (
  event_time  DateTime64(3, 'UTC'),
  client_addr IPv4,
  router_id   Nullable(UUID),
  qname       LowCardinality(String),   -- registered domain, lowercased
  qtype       LowCardinality(String),
  rcode       LowCardinality(String),
  blocked     UInt8 DEFAULT 0,
  block_category LowCardinality(String) DEFAULT ''
) ENGINE = MergeTree
PARTITION BY toYYYYMMDD(event_time)
ORDER BY (client_addr, event_time)
TTL toDateTime(event_time) + INTERVAL 14 DAY DELETE;

-- IP lease windows mirrored from PostgreSQL sessions (append-only versions)
CREATE TABLE activity.ip_leases (
  version     UInt64,                   -- lease_end epoch or insert ts; dedupe key part
  ip          IPv4,
  lease_start DateTime64(3, 'UTC'),
  lease_end   Nullable(DateTime64(3, 'UTC')),
  customer_id UUID,
  tenant_id   UUID,
  device_key  LowCardinality(String),
  router_id   Nullable(UUID),
  session_id  String
) ENGINE = ReplacingMergeTree(version)
ORDER BY (ip, lease_start, session_id);

-- Denormalized app/category dimension, synced from PostgreSQL
CREATE TABLE activity.domain_rules (
  domain    String,                     -- match suffix: 'ytimg.com' covers '*.ytimg.com'
  app       LowCardinality(String),
  category  LowCardinality(String),     -- filtering category ('ads','malware','adult','')
  tenant_id Nullable(UUID),             -- NULL = global default
  updated_at DateTime
) ENGINE = ReplacingMergeTree(updated_at)
ORDER BY (domain, tenant_id);
```

Roll-up queries (executed by the worker, results → PostgreSQL):
join `flow_raw × ip_leases (FINAL) × domain_rules` on src/time-window and dst-domain, group by
tenant/customer/device_key/hour; DNS-based app attribution uses `dns_raw` (authoritative for
"which app"), flow bytes attribute to the app via the domains resolved in the same window
(documented heuristic, good enough for top-apps charts — exact byte-per-app needs SNI, which
we do NOT capture by design).

### 3.2 PostgreSQL (existing DB — added via schema.sql, idempotent)

```sql
-- Dimension: applications + filtering categories
CREATE TABLE IF NOT EXISTS app_categories (
  id SERIAL PRIMARY KEY,
  name VARCHAR(50) UNIQUE NOT NULL,          -- youtube, tiktok, whatsapp, netflix, gaming…
  kind VARCHAR(20) NOT NULL DEFAULT 'app',   -- app | filter   (filter: malware, adult, ads)
  display_name VARCHAR(100), icon VARCHAR(10)
);

CREATE TABLE IF NOT EXISTS domain_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id UUID REFERENCES tenants(id),     -- NULL = global built-in/imported list
  domain VARCHAR(255) NOT NULL,              -- suffix-match, no leading dot
  app_id INTEGER REFERENCES app_categories(id),
  filter_category VARCHAR(20),               -- NULL | malware | adult | ads | …
  filter_action VARCHAR(10) NOT NULL DEFAULT 'allow',  -- allow | block
  source VARCHAR(20) NOT NULL DEFAULT 'manual',        -- manual | import | builtin
  created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (tenant_id, domain)
);

-- Per-tenant switches & retention (GDPR knobs)
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS domain_logging_enabled BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS activity_raw_retention_days INTEGER NOT NULL DEFAULT 14;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS activity_summary_retention_days INTEGER NOT NULL DEFAULT 365;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS dns_filter_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE plans   ADD COLUMN IF NOT EXISTS dns_filter_profile VARCHAR(20) NOT NULL DEFAULT 'none'; -- none|basic|strict

-- Summaries (what every dashboard/API actually reads)
CREATE TABLE IF NOT EXISTS usage_hourly (
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  customer_id UUID NOT NULL,
  device_key  VARCHAR(64) NOT NULL DEFAULT '',   -- '' = customer aggregate
  hour        TIMESTAMPTZ NOT NULL,
  bytes_up    BIGINT NOT NULL DEFAULT 0,
  bytes_down  BIGINT NOT NULL DEFAULT 0,
  flows_count BIGINT NOT NULL DEFAULT 0,
  top_domains JSONB NOT NULL DEFAULT '[]',       -- [{domain,app,bytes}] ≤10
  top_apps    JSONB NOT NULL DEFAULT '[]',       -- [{app,bytes}] ≤8
  PRIMARY KEY (tenant_id, customer_id, device_key, hour)
);
CREATE INDEX IF NOT EXISTS idx_usage_hourly_time ON usage_hourly (tenant_id, hour DESC);

CREATE TABLE IF NOT EXISTS usage_daily (
  tenant_id   UUID NOT NULL REFERENCES tenants(id),
  customer_id UUID NOT NULL,
  device_key  VARCHAR(64) NOT NULL DEFAULT '',
  day         DATE NOT NULL,
  bytes_up    BIGINT NOT NULL DEFAULT 0,
  bytes_down  BIGINT NOT NULL DEFAULT 0,
  peak_hour   SMALLINT,                          -- 0-23, busiest hour by bytes
  top_domains JSONB NOT NULL DEFAULT '[]',       -- ≤25
  top_apps    JSONB NOT NULL DEFAULT '[]',
  timeline    JSONB NOT NULL DEFAULT '[]',       -- domain-level activity timeline buckets
  PRIMARY KEY (tenant_id, customer_id, device_key, day)
);

-- Alerts raised by the roll-up workers
CREATE TABLE IF NOT EXISTS activity_alerts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  tenant_id UUID NOT NULL REFERENCES tenants(id),
  customer_id UUID, device_key VARCHAR(64),
  alert_type VARCHAR(40) NOT NULL,   -- traffic_spike | unusual_destination | possible_compromise | heavy_user
  severity VARCHAR(10) NOT NULL DEFAULT 'medium',
  message TEXT NOT NULL,
  evidence JSONB,                    -- baseline vs observed, sample domains/destinations
  detected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acknowledged BOOLEAN NOT NULL DEFAULT false,
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_activity_alerts_tenant ON activity_alerts (tenant_id, detected_at DESC);

-- Audit: staff views of per-customer activity are written explicitly by the
-- API handlers (GETs aren't covered by the mutation audit middleware)
-- → reuses existing audit_log table with action='view_activity'.
```

No Prisma in this repo — migrations stay in `schema.sql` (+ `scripts/migrate.js`) exactly like
everything else.

### 3.3 Alert heuristics (run inside roll-up jobs, thresholds per tenant in a settings JSONB later)

- **traffic_spike**: hour bytes > max(median×6, p95×2) of the customer's trailing 14-day baseline.
- **heavy_user**: daily bytes above tenant-configurable threshold (default: top 1% of tenant).
- **unusual_destination**: DNS hits on domains in `malware` category, or >50% NXDOMAIN ratio in an
  hour (DGA/compromise signal), or brand-new never-seen TLD burst.
- **possible_comp compromise**: combination — sustained NXDOMAIN beaconing + constant small flows
  to one dst at regular intervals (beacon detection on flow_raw, 5-min buckets).

### 3.4 Retention (GDPR)

- ClickHouse table TTL = hard ceiling (14 days raw). Per-tenant shorter retention: purge job runs
  `ALTER TABLE … DELETE WHERE tenant_id = X AND event_time < cutoff` nightly (mutations are fine
  at this cadence) — or per-tenant partitions if volume grows.
- Summaries: purge job deletes `usage_hourly`/`usage_daily` older than `activity_summary_retention_days`.
- `tenants.domain_logging_enabled = false` ⇒ lease-sync stops exporting that tenant's customers into
  attribution (raw rows stay unattributed → invisible → TTL'd) and roll-ups skip it. Existing
  summaries are deleted on disable. Toggle is tenant-admin only and audit-logged.
- Portal notice + ToS clause wording: delivered with the API/dashboard step, GDPR-flavored
  (what: domains + volumes, never URLs/content; why: service quality & security; how long:
  raw ≤14 days, summaries ≤ configured retention; who: your ISP staff under role + audit).

## 4. MikroTik / network prerequisites (details + exact commands come in the build step)

- **Traffic Flow**: enabled with `active-flow-timeout≈1m`, targets = server tunnel IP, NetFlow v9,
  UDP 2100, bound to customer-facing interfaces so the exported src IP is **pre-NAT**.
- **DNS routing for attribution** — the physical constraint: if the router NATs hotspot DNS, Unbound
  sees only the router's IP and per-customer DNS attribution is impossible. Solution built into
  onboarding: assign each router a **unique hotspot subnet** (added to the WG peer's AllowedIPs and
  the server's return routes), exempt UDP/53-to-Unbound from masquerade. PPPoE networks are already
  routed → work as-is. The WireGuard onboarding script gains a DNS block for this.
- **DNS bypass blocking** (keeps logging reliable): firewall rules dropping outbound UDP/53 and
  TCP/443-to-known-DoH from customers except toward Unbound; documented trade-off (DoH over
  arbitrary IPs can't be fully blocked without SNI filtering, which we do not do).
- **Category filtering**: Unbound RPZ zones generated from `domain_rules` per filter profile;
  the activity-worker regenerates + reloads zones on change.

## 5. Build order (after your approval of this step)

1. Infra: docker-compose services (ClickHouse, Redpanda, nfacctd, Unbound) + CH schema + PG schema
2. Collector verification with a MikroTik CHR virtual router (test flow export end-to-end)
3. lease-sync + dns-tailer (identity mapping)
4. Roll-up workers + retention/purge jobs
5. Express API (staff + customer portal + SSE live) + audit logging
6. React dashboard (staff Activity page + portal usage page)
7. Alerts + DNS filtering (RPZ generation)
8. Privacy docs: portal notice + ToS clause wording

## 6. Open questions before I start

1. Kafka bridge via **Redpanda** acceptable, or do you want the lighter nfacctd→file→tailer fallback?
2. Hotspot subnets: OK to require/assign a **unique subnet per router** at onboarding (needed for
   per-customer DNS attribution)? PPPoE-only deployments are unaffected.
3. Built-in domain→app list: seed with a curated top-500 apps/domains list (I generate it), and
   optional import of a public blocklist (e.g. StevenBlack/hosts) for the ads/malware categories —
   acceptable, or manual-only?
