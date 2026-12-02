# MikroTik CHR Test Guides

Test each feature against a **CHR (Cloud Hosted Router)** virtual instance before
touching production hardware. CHR downloads: https://mikrotik.com/download
(free tier limits interfaces to ~1 Mbps — fine for control-plane tests).

## Prerequisites (host machine)

```bash
docker compose up -d db          # PostgreSQL
npm run migrate                  # schema.sql + migrations (incl. 002_router_adoption)
npm run seed                     # admin user (ADMIN_USER/ADMIN_PASS from .env)
npm run wg-init                  # prints server WG keypair + wg0.conf
npm run keygen                   # -> put into .env as CREDS_ENC_KEY
```

`.env` for adoption testing (minimum):

```
BASE_URL=https://billing.example.com   # MUST be public HTTPS with a valid cert
WG_SERVER_PUBLIC_KEY=<from wg-init>
WG_ENDPOINT_HOST=billing.example.com   # public host routers reach (UDP 51820)
WG_SERVER_TUNNEL_IP=10.200.0.1
WG_TUNNEL_SUBNET=10.200.0.0/24
CREDS_ENC_KEY=<from keygen>
ENROLL_TOKEN_TTL_MIN=45
```

Server host WireGuard (outside the app, one-time):

```bash
sudo mkdir -p /etc/wireguard
sudo nano /etc/wireguard/wg0.conf     # paste from `npm run wg-init` output
sudo wg-quick up wg0
sudo sysctl -w net.ipv4.ip_forward=1  # persist in /etc/sysctl.conf
```

Firewall: open UDP 51820 (WireGuard), UDP 1812/1813/3799 (RADIUS/CoA — only
from the tunnel subnet if you like), TCP 443 (BASE_URL).

Enable the flag for your tenant (as admin):

```bash
curl -X PATCH https://billing.example.com/api/feature-flags/router_adoption \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"enabled": true}'
```

---

## F1 — Router Adoption (CHR walkthrough)

### 1. Launch CHR

- Import the VMDK/VHDX into VirtualBox/VMware/Hyper-V (or use a cloud image).
- Give it two NICs: **NIC1 = bridged/NAT with internet** (acts as WAN),
  NIC2 optional (LAN).
- Login `admin` (no password), set one: `/user set admin password=test123`.
- Give NIC1 an address + route + DNS so it can reach the internet:
  ```
  /ip address add address=192.168.56.10/24 interface=ether1
  /ip route add dst-address=0.0.0.0/0 gateway=192.168.56.1
  /ip dns set servers=1.1.1.1 allow-remote-requests=yes
  ```
- Confirm: `/ping 8.8.8.8` and `/tool fetch url=https://billing.example.com/health`.
  (`/health` must return 200 over your public HTTPS URL — the adoption scripts
  use `check-certificate=yes`, so a self-signed cert WILL fail here by design.)

### 2. Create the enrollment (dashboard or curl)

Dashboard: **Adoption → + Add Router** → name `chr-test`, service type per your
test, WAN interface `ether1` → Create → copy the Stage-1 bootstrap script.

Or curl:

```bash
curl -X POST https://billing.example.com/api/adoption/enrollments \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"chr-test","serviceType":"both","wanInterface":"ether1","ttlMinutes":45}'
# → { enrollment, token, bootstrapScript, warnings[] }
```

**Check:** `warnings` should be empty. A "BASE_URL is not HTTPS" warning means
the router will refuse the fetch (cert check) — fix BASE_URL first.

### 3. Paste Stage 1 into the CHR terminal

Paste the whole bootstrap script. Expected sequence:

1. Backup + export files created: `/file print` shows `preadopt.*`.
2. Rollback scheduler armed: `/system scheduler print` shows `billing-rollback`
   with a start-time ~15 min out.
3. `wg-billing` interface exists: `/interface wireguard print` — note its
   public key (router-generated).
4. `/tool fetch` POST to `/api/enroll` succeeds (`billing-enroll-ok` file briefly
   exists), then `adopt.rsc` downloads and imports.

**Verify each CHR-idiom line here** (flagged in the generator comments):
- `/system scheduler print` → `billing-rollback` next-run shows a sane date+time
  (midnight rollover check: create the enrollment shortly before midnight once).
- adopt.rsc `:local pings [/ping $srvTunnel count=4]` → prints `Tunnel OK (4/4)`.

### 4. Server-side peer

The dashboard's WireGuard modal (or `GET /api/devices/:id/wireguard/peer-config`)
gives the `[Peer]` block. On the server host:

```bash
sudo wg set wg0 peer <router-public-key> allowed-ips <tunnel-ip>/32
wg show wg0            # handshake should appear within ~30s (keepalive=25s)
ping <tunnel-ip>       # server → router tunnel IP must answer
```

NOTE: ordering — the peer must exist on the server before the tunnel can come
up. If adopt.rsc aborted at the tunnel gate ("0/4 pings"), that's the safety
design working: add the peer, then re-run the bootstrap (idempotent) or the
repair script.

### 5. Verify Stage 2 results on the CHR

```
/radius print                    # address=10.200.0.1, service per enrollment
/radius incoming print           # accept=yes port=3799
/interface wireguard peers print # latest handshake < 2m, allowed-address 10.200.0.0/24
/ip address print                # wg-billing has its tunnel IP
/user print                      # billing-api (group billing-ops)
/ip service print                # api/winbox/www/ssh bound to 10.200.0.0/24; telnet+ftp disabled
/system scheduler print          # billing-rollback GONE, billing-nightly-backup present
/ip firewall filter print        # WAN input drop rule last (comment billing-managed)
```

RADIUS liveness: create a hotspot/PPPoE test user in the dashboard, connect a
client through the CHR, and watch the server console for `[RADIUS AUTH]` /
`[RADIUS ACCT]` lines; the device shows **online** (last_seen fresh) in Devices.

### 6. Completion + checklist

- Enrollment status → `completed`; dashboard checklist all green:
  script generated ✓ router contacted ✓ tunnel up ✓ RADIUS verified ✓ ready ✓.
- Token replay must fail: `curl https://billing.example.com/api/enroll/complete?token=<used>` → 409.
- Rate limiting: 16+ rapid bogus `POST /api/enroll` from one IP → 429.

### 7. Safety tests (do these deliberately)

- **Tunnel gate**: remove the server peer (`wg set wg0 peer <key> remove`),
  re-run Stage 1 with a fresh enrollment → adopt.rsc must abort with
  `Billing tunnel did not come up` and the rollback scheduler must stay armed.
- **Auto-rollback**: let the armed timer fire (or shorten TTL) → CHR restores
  `preadopt` backup; verify services/RADIUS config are gone and you can still
  log in via console.
- **Repair**: `GET /api/devices/:id/repair-script` → paste on the CHR →
  config converges, no duplicates (`/radius print` still shows ONE entry),
  billing-api password rotated (old password fails via API).
- **Un-adopt**: `GET /api/devices/:id/unadopt-script` → paste → all
  billing-managed items removed, telnet/ftp still disabled (intentional),
  service ports reopened, wg-billing gone.

### 8. Cross-tenant isolation check

With two tenants A/B (create a second tenant + admin): enrollment created under
A must be invisible to B's admin token:

```bash
curl https://billing.example.com/api/adoption/enrollments -H "Authorization: Bearer $TOKEN_B"
# → [] (never A's rows); GET /api/adoption/enrollments/<A-id> with TOKEN_B → 404
```

---

## F2 — NAS Detail Page (CHR walkthrough)

Prereq: the CHR from F1 is adopted (tunnel up), and the device has
`api_enabled=true` with working credentials (adoption creates the
`billing-api` user automatically; for legacy devices set API creds via
`PATCH /api/devices/:id`). Enable the flag:

```bash
curl -X PATCH $BASE/api/feature-flags/nas_detail -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"enabled": true}'
```

On the CHR, make sure the API + SSH services accept the tunnel subnet
(adoption already binds them to 10.200.0.0/24; for a manual device:
`/ip service set api address=10.200.0.0/24` and same for `ssh`).

### 1. Overview tab
- Open **Devices → click the router name**. Health card shows RADIUS-seen
  time and active sessions; issues/recommendation render when the router is
  unreachable (stop the CHR to verify the offline path).

### 2. Discovered devices
- On the CHR create test data:
  ```
  /ip pool add name=hs-pool ranges=10.5.10.10-10.5.10.50
  /ip hotspot add interface=bridge-hotspot address-pool=hs-pool name=hs-test disabled=no
  /interface bridge host print   # after connecting a client VM
  ```
- The Discovered tab must list: neighbors (run a second CHR or enable MNDP on
  a LAN device), bridge hosts, DHCP leases (`/ip dhcp-server lease print`
  after a client DHCPs), ARP, hotspot/PPP active. Each source fails
  independently — a router without CAPsMAN shows "unavailable" for that card
  only.
- Kick a hotspot client via the **kick** button → client is de-authenticated
  on the router (`/ip hotspot active print` no longer lists it).

### 3. Manage tab (guided panels)
- **Interfaces**: toggle an `ether` port → `/interface ethernet print` shows
  disabled=yes; toggle back.
- **IP Addresses (⚠ risky)**: add `10.9.9.1/24` on a spare interface → a
  pre-change snapshot is taken and a 5-minute revert job arms (amber banner).
  - Let the deadline pass WITHOUT confirming → the address disappears again
    (auto-revert) and the job shows `reverted`.
  - Repeat, then click **Keep change** → address stays, job `confirmed`.
- **Firewall (⚠ risky)**: add a drop rule, verify auto-revert behaves the same.
- Whitelist negative tests (expect 400s): unknown section
  `GET /api/devices/:id/config/secrets`; non-whitelisted attribute
  `POST .../config/addresses {op:"add", attrs:{"evil":"x"}}`; bad item id
  `{op:"remove", id:"not-an-id"}`.
- WireGuard panel must never show `private-key` values.

### 4. Backups & safe mode
- **Take snapshot** → appears in the list (source=manual). Change something
  on the router, take another, click **Diff newest vs previous** → changed
  lines render red/green.
- **Restore** an older snapshot → confirm dialog explains the 5-minute
  auto-revert; verify the pre-restore snapshot was auto-created
  (source=pre-restore) and the revert job arms. Confirm it after checking
  connectivity.
- CHR-verify: `/export file=...` + `/file/get contents` chunking on configs
  larger than ~64KB (add many firewall rules to grow the export).

### 5. Web terminal
- Click **Web terminal** → xterm opens an SSH shell on the router through the
  tunnel. Verify:
  - typing `/system identity print` returns the router identity;
  - window resize reflows (drag the browser window);
  - idle close: set `TERMINAL_IDLE_SEC=20` server-side, wait, session closes
    with `idle-timeout`;
  - caps: open `TERMINAL_MAX_PER_DEVICE` sessions, the next is refused with a
    clear message;
  - audit: **Terminal** tab lists both sessions with byte counters and
    recording paths; `data/terminal-recordings/<uuid>.jsonl` contains the
    in/out transcript.

### 6. Router actions
- **Rename** → router identity changes and the device name updates in the UI.
- **Check firmware** → reports installed/latest version (CHR shows its channel).
- **Reboot** (confirm dialog) → CHR reboots, health shows offline, then
  Accounting-On cleanup closes its sessions and RADIUS liveness returns it
  online within ~2 min.
- **Upgrade firmware**: only run on CHR/lab — verify the pre-upgrade snapshot
  was stored first (it refuses to upgrade if the snapshot fails).

---

## Known verification gaps (offline tests can't cover these)

| Item | Why | Where checked |
|---|---|---|
| `/ping` return value in scripts | RouterOS scripting idiom | F1 step 3 |
| Rollback `start-time` date arithmetic (midnight) | string concat of date+time | F1 step 3 + step 7 |
| `/tool fetch` POST JSON quoting | `\"` escaping varies by v7 minor | F1 step 3 |
| NTP `primary-ntp` property name | differs across v7 minors | F1 step 5 (script degrades gracefully with :do/on-error) |
| Hotspot walled-garden `ip add dst-address` | syntax vs `dst-host` | F1 step 5 with a hotspot client |
| `/export file=` + `/file/get contents` chunking | >64KB exports may arrive in chunks | F2 step 4 (concatenation implemented, verify on a big config) |
| `/file/set =contents=` creation of .rsc | text-file create semantics over API | F2 step 4 restore |
| `/import` partial-failure reporting | trap vs per-line errors varies | F2 step 4 restore |
| ssh2 against RouterOS SSH | auth method quirks (password vs keyboard-interactive) | F2 step 5 (both paths implemented) |
| `/interface/wifi` vs `/interface/wireless` | package naming differs by v7 minor | F2 step 2 (automatic fallback implemented) |

If a CHR on a specific v7 minor rejects one of these lines, report the exact
error — the generator templates are single-purpose strings and easy to adjust
per version.
