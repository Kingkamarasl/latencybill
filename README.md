# LatencyBill

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-20+-green.svg)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-blue.svg)](https://www.postgresql.org/)
[![Docker](https://img.shields.io/badge/Docker-Compose-blue.svg)](https://www.docker.com/)

**LatencyBill** is a multi-tenant billing and network-operations platform for ISPs and hotspot operators using MikroTik RouterOS. It combines RADIUS authentication and accounting, subscriber billing, prepaid wallets, vouchers, router onboarding, operational monitoring, and staff/customer portals.

Built with Node.js, Express, PostgreSQL, React, and TypeScript.

## Project status

LatencyBill is under active, staged development. The current mainline provides the billing, RADIUS, tenant, router onboarding, payment, and automation foundations. New router-management and subscriber/network-visibility capabilities are being developed in separate draft pull requests.

### Current mainline capabilities

- **RADIUS:** authentication (UDP 1812), accounting (UDP 1813), and Change of Authorization / Disconnect (UDP 3799).
- **Billing:** customers, plans, invoices, payments, prepaid wallets, renewals, expiry handling, and revenue reports.
- **Access products:** voucher generation and redemption, reseller accounts, commissions, and customer self-service.
- **Multi-tenancy:** tenant-scoped data, account signup, email verification, MFA, team invitations, session management, and role-based access.
- **Router connectivity:** RouterOS onboarding scripts, WireGuard configuration generation for routers behind NAT/CGNAT, router health diagnostics, and RADIUS-based liveness.
- **Operations:** audit logging, notifications, network alerts, and router maintenance/recovery workflows.
- **Platform administration:** separate staff access, permission controls, tenant administration, centrally managed payment-provider configuration, and automation monitoring.
- **Automation:** idempotent wallet renewal, duplicate-safe notification claims, PostgreSQL-backed job history, a durable worker queue, bounded retries, leases, and dead-letter handling.

### Active development — not yet part of the released mainline

These features are being delivered incrementally. They should be treated as **in progress** until their pull requests are reviewed and merged.

| Area | Work in progress |
|---|---|
| Subscriber controls | Subscriber activity views, safer block/unblock actions, and connected-session controls ([#15](https://github.com/Kingkamarasl/latencybill/pull/15), [#19](https://github.com/Kingkamarasl/latencybill/pull/19)) |
| DNS activity | Optional, tenant-controlled DNS query monitoring, domain reports, and retention controls ([#16](https://github.com/Kingkamarasl/latencybill/pull/16)) |
| Voucher management | Batch summaries, filtering, bulk actions, and CSV export ([#17](https://github.com/Kingkamarasl/latencybill/pull/17)) |
| Captive portal management | Safer management of existing RouterOS Hotspot servers and profiles ([#18](https://github.com/Kingkamarasl/latencybill/pull/18)) |
| Network flow monitoring | Optional NetFlow v5 collection, flow storage, tenant-scoped APIs, and dashboard ([#20](https://github.com/Kingkamarasl/latencybill/pull/20)) |
| Extended flow decoding | NetFlow v9/IPFIX templates and IPv6 flow endpoints ([#21](https://github.com/Kingkamarasl/latencybill/pull/21)) |

**Visibility limitations:** RADIUS accounting and flow records provide session and traffic metadata; they do not reveal packet contents, decrypted HTTPS, exact page URLs, or definitive application identity. DNS query logs can show queried domain names when DNS monitoring is enabled, but a DNS lookup is not proof that a site was opened. Encrypted DNS and other privacy technologies can limit visibility. Website/application blocking is not implied by monitoring and requires a separately reviewed policy-enforcement implementation.

## Architecture

```text
MikroTik RouterOS
  |-- RADIUS authentication / accounting / CoA
  |-- RouterOS API (optional management and health checks)
  |-- WireGuard tunnel (optional, for NAT/CGNAT)
  |
LatencyBill
  |-- Node.js / Express API
  |-- RADIUS services
  |-- Automation worker and scheduler
  |-- React tenant dashboard
  |-- React Platform Admin console
  |
PostgreSQL
  |-- tenants, users, customers, plans
  |-- sessions, accounting, invoices, payments
  |-- wallets, vouchers, audit and automation history
```

## Technology

- Node.js 20+
- Express
- PostgreSQL 15+
- React, TypeScript, and Vite
- Docker Compose
- MikroTik RADIUS and RouterOS integrations

## Quick start

### 1. Get the code and configure the environment

```bash
git clone https://github.com/Kingkamarasl/latencybill.git
cd latencybill
cp .env.example .env
```

Edit `.env` before starting the application. At minimum, configure:

- `DATABASE_URL` for your PostgreSQL connection.
- `POSTGRES_PASSWORD` when using the supplied Compose stack.
- Strong, unique values for `ADMIN_PASS`, `JWT_SECRET`, and `RADIUS_SECRET`.
- A strong `CREDS_ENC_KEY` for encrypted integration/router credentials.
- `ALLOWED_ORIGINS` and the correct public `BASE_URL` for a production deployment.

Do not use the example credentials or publish your `.env` file. Generate a random secret with `npm run keygen` where appropriate. Keep backups of encryption keys; losing them can make encrypted credentials unrecoverable.

### 2. Start the database and apply migrations

Using Docker Compose:

```bash
docker compose up -d db
docker compose run --rm app npm run migrate
docker compose run --rm app npm run seed
```

The migration runner applies the canonical `schema.sql` and then unapplied numbered migrations. It tracks applied migrations in `schema_migrations`.

For a local Node.js development setup, install dependencies and run the same scripts using the `DATABASE_URL` in your local `.env`:

```bash
npm install
npm run migrate
npm run seed
```

The seed script creates the initial staff account using `ADMIN_USER` and `ADMIN_PASS` from the environment. It is idempotent and does not overwrite an existing account.

### 3. Start the application

Local API:

```bash
npm start
```

Docker Compose:

```bash
docker compose up --build -d
```

The Compose stack exposes the API, tenant dashboard, and Platform Admin frontend. Review the port and firewall requirements below before exposing the services.

### 4. Run the frontends in development mode

Tenant dashboard:

```bash
cd frontend
npm install
npm run dev
```

Platform Admin frontend:

```bash
cd admin-frontend
npm install
npm run dev
```

Use the Vite proxy/configuration in each frontend and ensure the API is running.

## Services and network ports

| Service | Protocol / port | Purpose |
|---|---:|---|
| HTTP API | TCP 3000 | REST API |
| Tenant dashboard | TCP 5173 | Docker Compose frontend |
| Platform Admin | TCP 5174 | Docker Compose staff console |
| RADIUS authentication | UDP 1812 | Subscriber authentication |
| RADIUS accounting | UDP 1813 | Session and usage accounting |
| CoA / Disconnect | UDP 3799 | Session changes and disconnect requests |
| WireGuard | UDP 51820 by default | Optional router tunnel |
| NetFlow | UDP 2055 by default | **In-progress optional telemetry; disabled by default** |
| DNS syslog | UDP 5514 | **In-progress optional DNS telemetry; configure only when its feature branch is deployed** |

Only expose the ports required by your deployment. Restrict RADIUS, CoA, WireGuard, and any telemetry listeners to trusted network peers wherever possible. Do not expose unauthenticated UDP telemetry collectors to the public internet.

## MikroTik integration

### RADIUS

Configure the router to use the LatencyBill server as its RADIUS destination. Replace the example address and secret with your actual server address and the value configured in `RADIUS_SECRET`.

```routeros
/radius add service=hotspot address=<LATENCYBILL_SERVER_IP> secret=<RADIUS_SECRET> authentication-port=1812 accounting-port=1813 authentication=yes accounting=yes
/radius incoming set accept=yes
/ip hotspot profile set [find] use-radius=yes radius-accounting=yes
/ppp aaa set use-radius=yes accounting=yes
```

For PPPoE, ensure the appropriate RADIUS service is enabled on the router and that the LatencyBill RADIUS client configuration matches your deployment. Apply configuration carefully to the intended Hotspot profile and PPP settings; avoid broad changes to unrelated profiles.

Allow the required UDP traffic through the server and network firewalls. Use a unique, strong RADIUS secret for each trusted deployment where supported.

### Router onboarding and WireGuard

LatencyBill can generate RouterOS onboarding configuration and WireGuard peer configuration for routers behind NAT/CGNAT. The application generates configuration; the WireGuard tunnel itself is terminated by the server host or a separately managed WireGuard service.

Initialize server-side WireGuard material with:

```bash
npm run wg-init
```

Review generated configuration and install it on the host using your normal change-control process. Protect private keys and never share them in support logs or source control.

### Router health

Router health combines recent RADIUS traffic with optional RouterOS API and ICMP checks. RADIUS activity is the most reliable liveness signal for routers reachable through NAT/WireGuard. ICMP failure alone does not prove that a NAT-connected router is offline.

## Billing and automation

The platform supports plan-based subscriptions, invoices, payments, prepaid wallet renewals, expiry/grace-period handling, and customer notifications.

The automation system uses a PostgreSQL-backed queue and a dedicated worker. In a deployment that enables queued automation:

Start the worker as a supervised long-running process:

```bash
npm run automation:worker
```

Schedule the idempotent expiry enqueue operation every five minutes:

```cron
*/5 * * * * cd /path/to/latencybill && npm run automation:schedule
```

The scheduler enqueues at most one platform expiry job per UTC hour. Do not run the legacy direct expiry cron alongside the queue scheduler for the same production scope unless you have deliberately planned and tested that operating mode. The one-shot commands `npm run expiry` and `npm run health` remain available for controlled maintenance and diagnostics.

## API overview

All protected routes require the appropriate authenticated session/token and role/permission. Tenant-facing endpoints are scoped to the authenticated tenant. Platform Admin endpoints use a separate staff-session realm and permission checks.

| Area | Representative endpoints |
|---|---|
| Authentication | `POST /api/auth/login`, `GET /api/auth/me`, `/api/auth/v2/*` |
| Customers | `/api/customers` |
| Plans | `/api/plans` |
| Routers | `/api/devices`, `/api/devices/:id/health`, `/api/devices/:id/setup-script` |
| Sessions | `/api/sessions` |
| Billing | `/api/invoices`, `/api/payments`, `/api/wallet/*` |
| Vouchers | `/api/vouchers` |
| Reports | `/api/reports/*`, `/api/stats` |
| Notifications | `/api/notifications` |
| Customer self-service | `/api/customer/*` |
| Resellers | `/api/resellers` |
| Audit | `/api/audit-log` |
| Platform administration | `/api/platform/*` |

See `server.js`, the frontend API client, and the `docs/` directory for the current route implementations and operational guides. Do not assume a feature shown in an open draft pull request is available on the default branch.

## Database and migrations

- `schema.sql` is the canonical schema for fresh installations.
- `scripts/migrations/` contains ordered incremental migrations.
- `npm run migrate` applies the canonical schema and unapplied migrations.
- `node scripts/migrate.js --status` reports applied and pending migrations.

Migrations are designed to be additive and tracked. Before upgrading an existing installation, take a verified database backup, rehearse the migration against a sanitized copy, review the migration files and rollback notes, and schedule a maintenance window. Never test migrations against the only copy of production data.

## Testing

Run the backend regression suite:

```bash
npm test
```

Focused suites include:

```bash
npm run test:automation
npm run test:automation-queue
npm run test:netflow
```

The CI workflow also applies migrations to a disposable PostgreSQL database, verifies migration status, runs integration/regression tests, and builds both React frontends.

## Security and production checklist

- [ ] Replace all example/default credentials and secrets before first use.
- [ ] Use unique, high-entropy values for `JWT_SECRET`, `RADIUS_SECRET`, `ADMIN_PASS`, and `CREDS_ENC_KEY`.
- [ ] Keep `.env`, database dumps, private keys, and credential-encryption keys out of source control.
- [ ] Configure HTTPS and correct production `ALLOWED_ORIGINS`.
- [ ] Restrict UDP 1812/1813/3799 to trusted RADIUS peers.
- [ ] Restrict RouterOS API access to trusted management networks and use dedicated credentials.
- [ ] Keep PostgreSQL on a private network; do not expose port 5432 publicly.
- [ ] Back up PostgreSQL and securely back up the credential-encryption key.
- [ ] Configure SMTP/SMS providers and verify delivery behavior.
- [ ] Configure payment integrations through the supported Platform Admin controls; verify webhook URLs and signing secrets.
- [ ] Run migrations only after backup and rehearsal.
- [ ] Run the automation worker under a process supervisor and monitor worker/queue health.
- [ ] Enable optional telemetry collectors only after firewall allowlisting, privacy review, and retention configuration.
- [ ] Monitor logs, failed jobs, router health, storage growth, and database backups.

## Documentation

Operational and upgrade notes are in `docs/`, including router onboarding, automation, payment reliability, and network activity monitoring. The network telemetry guide describes collector setup, exporter validation, template behavior, and limitations.

## Contributing

Changes should be developed on focused branches with regression tests and safe, additive migrations where database changes are required. Preserve existing tenant data and billing behavior. Do not configure production routers, run production migrations, merge staged upgrades, or deploy without explicit operational approval.

## License

MIT
