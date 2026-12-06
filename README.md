# MikroTik Billing Server

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Node.js](https://img.shields.io/badge/Node.js-18+-green.svg)](https://nodejs.org/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-15-blue.svg)](https://www.postgresql.org/)
[![Docker](https://img.shields.io/badge/Docker-Ready-blue.svg)](https://www.docker.com/)
[![RADIUS](https://img.shields.io/badge/RADIUS-1812%2F1813%2F3799-orange.svg)](https://en.wikipedia.org/wiki/RADIUS)

A complete RADIUS-based billing system for MikroTik routers...

A complete RADIUS-based billing system for MikroTik routers, similar to CentipidBilling.
Built with Node.js, Express, PostgreSQL, and the `node-radius` library.

## Features

| Feature | Description |
|---------|-------------|
| **RADIUS Auth (UDP 1812)** | Authenticates hotspot/PPPoE users against the customer DB |
| **RADIUS Acct (UDP 1813)** | Receives Start/Interim-Update/Stop accounting; tracks sessions & usage |
| **CoA / Disconnect (UDP 3799)** | Remotely disconnect users or change rate-limits without dropping sessions |
| **REST API** | Full admin API for customers, plans, devices, sessions, invoices |
| **PostgreSQL** | Persistent storage for all billing data |
| **JWT Auth** | Secured admin API |

## Architecture

```
MikroTik Router  <--- RADIUS --->  Billing Server
   (NAS)             UDP 1812/1813/3799     Node.js + PostgreSQL
   - hotspot         Auth / Acct / CoA       Express API
   - PPPoE                                                     
```

## Quick Start

### 1. Clone & install

```bash
cd mikrotik-billing
cp .env.example .env
# Edit .env with your settings
npm install
```

### 2. Start PostgreSQL

Using Docker Compose (recommended):

```bash
cp .env.example .env
# Set a strong POSTGRES_PASSWORD and production secrets/origins in .env
docker-compose up -d db
```

PostgreSQL stays on the private Compose network by default. If you need host
access for local development, add a localhost-only port mapping (`127.0.0.1:5432:5432`)
to the `db` service. The `POSTGRES_PASSWORD` used in Compose must be URI-safe
(or percent-encoded in `DATABASE_URL`). Production startup also requires an
explicit `ALLOWED_ORIGINS` list for credentialed browser sessions.

Or install PostgreSQL locally and create a database `mikrotik_billing`.

### 3. Run migrations

```bash
npm run migrate
```

This creates all tables and seeds:
- Default admin: `admin` / `admin123`
- Sample plans (Basic 5Mbps, Standard 15Mbps, Premium 50Mbps, Unlimited 100Mbps)
- Sample MikroTik device at `192.168.1.1` with secret `testing123`
- Sample customer `john_doe`

### 4. Start the server

```bash
npm start
```

You should see:
```
✅ Database connected
🔐 RADIUS Auth listening on UDP 1812
📊 RADIUS Acct listening on UDP 1813
🔄 CoA/Disconnect listening on UDP 3799
🚀 HTTP API listening on http://localhost:3000
📖 Admin login: admin / admin123
```

Or with Docker Compose (everything at once):

```bash
docker-compose up --build
```

## Frontend Dashboard

The project includes a React admin dashboard in the `frontend/` directory.

### Development

```bash
cd frontend
npm install
npm run dev    # Starts Vite dev server on http://localhost:5173
```

The frontend proxies API requests to `http://localhost:3000` via Vite's dev server proxy.

### Production Build

```bash
cd frontend
npm run build   # Outputs to dist/
```

The build output can be served by nginx or any static file host. A `Dockerfile` and `nginx.conf` are included for containerized deployment.

### Default Login

- Username: `admin`
- Password: `admin123`

## MikroTik RouterOS Configuration

On your MikroTik router, configure RADIUS to point at this server:

```routeros
# Enable RADIUS incoming (for CoA/Disconnect)
/radius incoming set accept=yes

# Add the billing server as a RADIUS server
/radius add \
    service=hotspot \
    address=192.168.1.100 \      # <-- IP of this billing server
    secret=testing123 \
    authentication-port=1812 \
    accounting-port=1813 \
    authentication=yes \
    accounting=yes

# For hotspot
/ip hotspot profile set [default] use-radius=yes radius-accounting=yes

# For PPPoE
/ppp aaa set use-radius=yes radius-accounting=yes
```

Replace `192.168.1.100` with your server's IP and make sure the `secret` matches `RADIUS_SECRET` in `.env`.

Open UDP ports on your server firewall: `1812`, `1813`, `3799`.

## Router Onboarding, Health & Connectivity

### Auto-generated RouterOS setup script (works on the first paste)
Instead of manually configuring each router, generate a RouterOS **v7** script:

```bash
GET /api/devices/:id/setup-script     # { script, mode: "direct" | "wireguard-tunnel" }
```

The script is idempotent (safe to re-paste — existing billing config is replaced, never duplicated) and includes:
RADIUS client (auth + accounting), RADIUS incoming (CoA/Disconnect on 3799), hotspot profile, PPP AAA, and input-firewall allowances.

### Routers behind NAT / CGNAT — WireGuard tunnel onboarding
The app **generates all configs**; the tunnel itself is terminated on your server host (wg-quick) or an existing WireGuard container — the app never runs the tunnel itself.

One-time server setup:

```bash
npm run wg-init    # generates the server keypair + a ready /etc/wireguard/wg0.conf
```

Put the printed `WG_SERVER_PUBLIC_KEY` / `WG_ENDPOINT_HOST` (public host/IP) into `.env`, install `wg0.conf` on the host (`wg-quick up wg0`).

Per-router onboarding:

```bash
POST /api/devices/:id/wireguard/generate
```

This generates the router's WireGuard keypair, assigns a tunnel IP from `WG_TUNNEL_SUBNET`, and returns:
- `setupScript` — full RouterOS script: creates the `wg-billing` interface (with the generated private key), the peer (server public key, endpoint, `persistent-keepalive=25s` — required behind CGNAT), tunnel address, and points RADIUS at the server's tunnel IP. Paste it into the router; it works outbound through any NAT.
- `serverPeerConfig` — the `[Peer]` block (or `wg set` one-liner) to install on the server.

RADIUS packets arriving through the tunnel are matched to the device by its tunnel IP, and CoA/Disconnect always leave the server **from UDP port 3799** (RouterOS rejects other source ports), with ACK/NAK handling and automatic retries on packet loss.

### Health monitoring & clear offline diagnostics
```bash
npm run health     # or cron: * * * * * cd /path/to/mikrotik-billing && npm run health
```

Liveness signals, in order of trust:
1. **RADIUS traffic** — every auth/accounting packet updates the device's `last_seen`; this is the authoritative signal and works through NAT.
2. **RouterOS API** (optional) — CPU, uptime, version, active users. Enable on the router (`/ip service enable api`) and set `api_enabled/api_username/api_password` on the device.
3. **ICMP ping** — only used for directly reachable routers; skipped for WireGuard routers where ping is meaningless.

Status transitions raise/resolve `network_alerts` (`router_down`) with a concrete explanation and next steps, and `GET /api/devices/:id/health` returns diagnostics (`issues[]` + `recommendation`) distinguishing "never onboarded", "no RADIUS traffic for N minutes (check tunnel/power/uplink)" and "ping fails but RADIUS is fresh — normal for NAT routers".

## Expiry Automation

The hourly cron drives the whole loop: sweep stale sessions → auto-renew from prepaid wallets (creating paid invoices) → send deduplicated expiry warnings → suspend customers past `expiry_date + grace_period_days` (or with overdue invoices) → kick their sessions via RADIUS Disconnect-Request (retried on the next run until ACKed) → mark invoices overdue.

```bash
# Run once
npm run expiry

# Or add to cron (every hour)
0 * * * * cd /path/to/mikrotik-billing && npm run expiry
```

Defence in depth: at login the router also receives `Session-Timeout` (time until expiry + grace), so even if the cron or the Disconnect fails, the router itself terminates the session at the deadline.

Set expiry on a customer:
```bash
PATCH /api/customers/:id
{
  "expiry_date": "2026-12-31T23:59:59Z",
  "grace_period_days": 3
}
```

View customers expiring soon:
```bash
GET /api/expiring-soon?days=7
```

Trigger the expiry check manually:
```bash
POST /api/expiry-cron
```

## API Endpoints (new)

All API routes require a JWT Bearer token except `POST /api/auth/login`.

### Auth

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/login` | Admin login (returns JWT) |
| GET | `/api/auth/me` | Get current admin |

### Auth V2 — NetBill accounts (platform shell, flag: `tenant_signup`)

Email-keyed tenant accounts with httpOnly cookie sessions (`nb_session`) and
CSRF double-submit (`nb_csrf` cookie echoed in the `X-CSRF-Token` header).
Completely separate from the legacy username/Bearer flow above; login also
returns a dashboard-compatible Bearer JWT so the existing SPA works unchanged.
Signup creates a tenant + owner user and starts a `TRIAL_DAYS` trial.
Roles: `owner`, `technician`, `accountant`, `support` (mapped to the legacy
route guards as admin/operator/accountant/support). Every mutating call needs
the CSRF header; credential endpoints are rate-limited and accounts lock after
`MAX_FAILED_LOGINS` failures for `LOCK_MINUTES`.

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/auth/v2/signup` | Create tenant + owner (email verification required) |
| POST | `/api/auth/v2/verify-email` | Activate account via emailed token |
| POST | `/api/auth/v2/resend-verification` | Re-send verification email |
| POST | `/api/auth/v2/login` | Cookie login (returns MFA challenge if enabled) |
| POST | `/api/auth/v2/login/mfa` | Complete login with a TOTP code |
| POST | `/api/auth/v2/logout` | Revoke session + clear cookies |
| GET | `/api/auth/v2/me` | Current user + tenant + fresh dashboard JWT |
| POST | `/api/auth/v2/forgot-password` | Email a reset link (no account enumeration) |
| POST | `/api/auth/v2/reset-password` | Set a new password (revokes all sessions) |
| POST | `/api/auth/v2/phone/send-code` | SMS verification code (Twilio or console mock) |
| POST | `/api/auth/v2/phone/verify-code` | Verify SMS code (5 attempts max) |
| POST | `/api/auth/v2/mfa/setup` | Generate TOTP secret + otpauth URI |
| POST | `/api/auth/v2/mfa/enable` | Enable MFA after verifying a code |
| POST | `/api/auth/v2/mfa/disable` | Disable MFA (requires password) |
| GET | `/api/auth/v2/sessions` | List active sessions/devices |
| DELETE | `/api/auth/v2/sessions/:id` | Revoke one session |
| POST | `/api/auth/v2/sessions/revoke-others` | Sign out all other devices |
| POST | `/api/auth/v2/invites` | Invite a team member (owner only) |
| GET | `/api/auth/v2/invites` | List invites (owner only) |
| POST | `/api/auth/v2/invites/:id/revoke` | Revoke a pending invite (owner only) |
| GET | `/api/auth/v2/invites/info?token=` | Invite preview (tenant + role) |
| POST | `/api/auth/v2/invites/accept` | Accept invite → account + auto-login |

Frontend pages: `/signup`, `/verify-email`, `/forgot-password`,
`/reset-password`, `/accept-invite`, `/onboarding` (wizard), `/account/security`
(sessions + MFA + phone), `/account/team` (invites). The login page has both
"NetBill account" (email) and "Staff (legacy)" (username) modes.

Enable the surface with the global feature flag:
`PATCH /api/feature-flags/tenant_signup` `{ "enabled": true }`.

### Customers

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/customers` | List all customers |
| GET | `/api/customers/:id` | Get one customer |
| POST | `/api/customers` | Create customer |
| PATCH | `/api/customers/:id` | Update customer |
| POST | `/api/customers/:id/disconnect` | Disconnect active session (CoA) |
| POST | `/api/customers/:id/coa` | Change rate-limit on active session |

### Plans

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/plans` | List plans |
| POST | `/api/plans` | Create plan |

### Devices (MikroTik NAS)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/devices` | List MikroTik devices |
| POST | `/api/devices` | Register a device |
| GET | `/api/devices/:id/health` | Get device health status |
| POST | `/api/devices/:id/ping` | Manually ping a device |
| GET | `/api/devices/:id/setup-script` | Generate RouterOS setup script |

### Sessions

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/sessions` | List sessions (`?active=true` for active only) |

### Expiry & Automation

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/expiring-soon` | List customers expiring soon (`?days=7`) |
| POST | `/api/expiry-cron` | Manually trigger expiry check |

### Invoices

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/invoices` | List invoices |

### Payments

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/payments/create` | Create Stripe/mock checkout session for an invoice |
| POST | `/api/payments/manual` | Record manual payment (cash, bank, mobile money) |
| GET | `/api/payments` | List payments |
| POST | `/api/webhooks/stripe` | Stripe webhook endpoint (idempotent) |
| POST | `/api/webhooks/mock` | Mock webhook for testing |

### Vouchers (prepaid access codes)

| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/vouchers/generate` | Generate a batch of voucher codes |
| GET | `/api/vouchers` | List vouchers (`?status=unused`, `?batchId=...`) |
| POST | `/api/vouchers/redeem` | Redeem a voucher code (activates customer) |

### Stats

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/stats` | Dashboard overview |

### Customer Portal (self-service)

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/customer/me` | Customer profile, plan, expiry |
| GET | `/api/customer/usage` | Session history and data usage |
| GET | `/api/customer/invoices` | Customer's invoices |

### Notifications

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/notifications` | List sent notifications |
| POST | `/api/notifications/send` | Send email or SMS notification |

### Reports

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/reports/revenue` | Revenue by day (paid/unpaid/overdue) |
| GET | `/api/reports/by-plan` | Revenue and customer count by plan |
| GET | `/api/reports/churn` | Customer count by status |

### Resellers / Agents

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/resellers` | List resellers (admin only) |
| POST | `/api/resellers` | Create a reseller (admin only) |
| GET | `/api/resellers/:id/commissions` | Commission earnings for a reseller |

### Audit Log

| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/audit-log` | Who changed what (admin, accountant) |

### Roles & Permissions

| Role | Can |
|------|-------|
| `admin` | Full access |
| `operator` | Customers, plans, devices, payments, vouchers, disconnect |
| `accountant` | Invoices, payments, reports, audit log, notifications |
| `technician` | Devices, health, sessions |
| `support` | Customers, sessions, notifications |
| `reseller` | Own commissions, own customers |
| `customer` | Own profile, usage, invoices |

### Example: Login & get token

```bash
curl -X POST http://localhost:3000/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"username":"admin","password":"admin123"}'
```

### Example: Disconnect a customer

```bash
curl -X POST http://localhost:3000/api/customers/<id>/disconnect \
  -H "Authorization: Bearer <TOKEN>"
```

### Example: Change rate-limit via CoA

```bash
curl -X POST http://localhost:3000/api/customers/<id>/coa \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"rate_limit":"1024k/512k"}'
```

### Example: Ping a router

```bash
curl -X POST http://localhost:3000/api/devices/<id>/ping \
  -H "Authorization: Bearer <TOKEN>"
```

### Example: Get RouterOS setup script

```bash
curl http://localhost:3000/api/devices/<id>/setup-script \
  -H "Authorization: Bearer <TOKEN>"
```

### Example: Trigger expiry cron

```bash
curl -X POST http://localhost:3000/api/expiry-cron \
  -H "Authorization: Bearer <TOKEN>"
```

### Example: Set customer expiry

```bash
curl -X PATCH http://localhost:3000/api/customers/<id> \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"expiry_date":"2026-12-31T23:59:59Z","grace_period_days":3}'
```

### Example: Create a payment (checkout session)

```bash
curl -X POST http://localhost:3000/api/payments/create \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"invoiceId":"<invoice-id>","amount":20.00,"successUrl":"http://localhost:3000/success"}'
```

### Example: Manual payment (cash / mobile money / bank)

```bash
curl -X POST http://localhost:3000/api/payments/manual \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"invoiceId":"<invoice-id>","customerId":"<customer-id>","amount":20.00,"method":"mobile_money","reference":"TXN123456"}'
```

### Example: Generate vouchers

```bash
curl -X POST http://localhost:3000/api/vouchers/generate \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"count":50,"planId":"<plan-id>","expiresInDays":30,"batchId":"batch_january"}'
```

### Example: Redeem a voucher

```bash
curl -X POST http://localhost:3000/api/vouchers/redeem \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"code":"VOUCH-ABCDEFGHIJ"}'
```

### Example: Download invoice PDF

```bash
curl http://localhost:3000/api/invoices/<id>/pdf \
  -H "Authorization: Bearer <TOKEN>" \
  -o invoice.pdf
```

### Example: Create a reseller

```bash
curl -X POST http://localhost:3000/api/resellers \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"username":"agent1","password":"agentpass","email":"agent@example.com","companyName":"Agent Co","commissionRate":15}'
```

### Example: Send email notification

```bash
curl -X POST http://localhost:3000/api/notifications/send \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"to":"customer@example.com","channel":"email","templateName":"payment_receipt","vars":{"customer_name":"John","invoice_number":"INV-001","amount":"20.00","currency":"USD"}}'
```

### Example: Get revenue report

```bash
curl "http://localhost:3000/api/reports/revenue?startDate=2026-01-01&endDate=2026-01-31" \
  -H "Authorization: Bearer <TOKEN>"
```

## Database Schema

Key tables:
- `admins` - admin users (JWT auth)
- `customers` - end users with username/password/plan/status/balance/expiry
- `plans` - tariff plans with price, speed limits, data caps
- `mikrotik_devices` - registered NAS devices (RADIUS clients + health)
- `sessions` - active/past user sessions (linked to RADIUS Acct-Session-Id)
- `accounting_records` - raw RADIUS accounting packets
- `invoices` / `payments` - billing (with idempotency keys)
- `coa_requests` - history of CoA/disconnect attempts
- `vouchers` - prepaid scratch cards / access codes
- `webhook_events` - idempotent webhook deduplication log
- `resellers` - agent/reseller accounts with wallet balances
- `agent_commissions` - commission earnings per sale
- `audit_log` - who changed what (immutable trail)
- `notification_log` - sent email/SMS notifications
- `email_templates` - customizable notification templates

## Project Structure

```
mikrotik-billing/
├── server.js                  # Main app: Express + RADIUS UDP servers
├── schema.sql                 # PostgreSQL schema + seed data
├── Dockerfile                 # Container image
├── docker-compose.yml         # DB + app orchestration
├── package.json               # Dependencies
├── .env.example               # Config template
├── dictionary.mikrotik        # MikroTik RADIUS vendor dictionary (Vendor-ID 14988)
├── lib/
│   ├── mikrotik-api.js            # RouterOS API client for health monitoring
│   ├── radius-client.js           # RADIUS CoA / Disconnect client
│   ├── setup-script-generator.js  # RouterOS CLI setup script generator
│   ├── payment-gateway.js         # Stripe / mock payment gateway abstraction
│   ├── notification-service.js    # Email + SMS notification service
│   ├── audit-logger.js            # Immutable audit trail middleware
│   └── pdf-invoice.js             # PDF invoice generator (pdfkit)
├── scripts/
│   ├── migrate.js         # Run schema migration
│   ├── health-monitor.js  # Poll routers for health (CPU, uptime, users)
│   ├── expiry-cron.js     # Auto-suspend expired/overdue customers + kick sessions
│   └── notify-test.js     # Test email/SMS delivery
└── README.md
```

## Production Checklist

- [ ] Change `JWT_SECRET`, `RADIUS_SECRET`, `ADMIN_PASS`
- [ ] Use strong passwords for PostgreSQL
- [ ] Restrict UDP 1812/1813/3799 to your MikroTik IPs only
- [ ] Enable HTTPS (reverse proxy like Nginx/Traefik)
- [ ] Set `NODE_ENV=production`
- [ ] Set up database backups
- [ ] Configure SMTP for email notifications
- [ ] Configure Twilio for SMS (or replace with local SMS provider)
- [ ] Set Stripe keys for production (or your local payment gateway)
- [ ] Set up cron jobs: health-monitor (* * * * *), expiry-cron (0 * * * *)

## Phase 3 Features (Competitive Differentiators)

### Multi-Tenancy
Run multiple ISPs on a single platform. Each tenant has isolated data, branding, and subscription.

**Endpoints:**
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/tenants` | List all tenants (admin) |
| POST | `/api/tenants` | Create a tenant (admin) |
| GET | `/api/tenants/:id` | Get tenant details |
| PATCH | `/api/tenants/:id` | Update tenant |

**Tenant Resolution:**
Requests resolve tenant via:
1. `X-Tenant-Id` header (UUID)
2. `X-Tenant-Subdomain` header
3. JWT token's `tenant_id`
4. Default (first active tenant)

All API responses are scoped to the resolved tenant's data.

### Prepaid Wallet & Auto-Renewal
Customers maintain a balance that auto-deducted for plan renewals.

**Endpoints:**
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/wallet/balance` | Get customer balance |
| POST | `/api/wallet/top-up` | Add funds to wallet |
| POST | `/api/wallet/renew-plan` | Manually renew plan from wallet |
| GET | `/api/wallet/transactions` | Wallet transaction history |
| POST | `/api/wallet/auto-renew` | Run auto-renew for expiring customers (cron) |

**Usage:**
```bash
# Top up wallet
curl -X POST http://localhost:3000/api/wallet/top-up \
  -H "Authorization: Bearer <TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"customerId":"<id>","amount":50.00,"reference":"topup_001"}'

# Check balance
curl http://localhost:3000/api/wallet/balance \
  -H "Authorization: Bearer <TOKEN>"
```

### Support Tickets
Linked support ticket system for customers and resellers.

**Endpoints:**
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/support/tickets` | Create a ticket |
| GET | `/api/support/tickets` | List tickets (`?status=open`, `?customerId=...`) |
| GET | `/api/support/tickets/:id` | Get ticket with messages |
| POST | `/api/support/tickets/:id/messages` | Add a message |
| PATCH | `/api/support/tickets/:id` | Update status/assignment (staff) |
| GET | `/api/support/tickets/stats` | Ticket statistics |

### Promo Codes & Referrals
Discount codes and customer referral program.

**Endpoints:**
| Method | Endpoint | Description |
|--------|----------|-------------|
| POST | `/api/promo-codes` | Create a promo code |
| GET | `/api/promo-codes` | List promo codes |
| POST | `/api/promo-codes/validate` | Validate a code before use |
| POST | `/api/referrals` | Create a referral |
| GET | `/api/referrals` | List referrals |

### Network Alerts & Bandwidth Monitoring
Router health alerts and time-series bandwidth data.

**Endpoints:**
| Method | Endpoint | Description |
|--------|----------|-------------|
| GET | `/api/network/alerts` | List alerts (`?acknowledged=false`) |
| POST | `/api/network/alerts` | Create an alert |
| PATCH | `/api/network/alerts/:id/acknowledge` | Acknowledge an alert |
| POST | `/api/bandwidth/snapshot` | Record bandwidth usage |
| GET | `/api/bandwidth/snapshots` | Query bandwidth history |

### Roles & Permissions (Updated)

| Role | Can |
|------|-------|
| `admin` | Full access across all tenants |
| `operator` | Customers, plans, devices, payments, vouchers, disconnect, tickets |
| `accountant` | Invoices, payments, reports, audit log, notifications |
| `technician` | Devices, health, sessions, network alerts |
| `support` | Customers, sessions, notifications, tickets |
| `reseller` | Own commissions, own customers, own tickets |
| `customer` | Own profile, usage, invoices, wallet balance, tickets |

## License

MIT
