/**
 * RouterOS v7 Adoption Script Generator (Feature 1)
 * --------------------------------------------------
 * Two-stage adoption:
 *   Stage 1 (bootstrap): pasted by the admin into the router terminal.
 *     - saves a backup + export
 *     - arms a one-shot rollback scheduler (restores the backup if adoption
 *       does not complete within the rollback window)
 *     - creates the wg-billing interface (the ROUTER generates its own
 *       WireGuard keypair; the private key never leaves the router)
 *     - POSTs token + public key + identity/model/version to /api/enroll
 *     - downloads the tailored adopt.rsc from /api/enroll/script and imports it
 *   Stage 2 (adopt.rsc): generated per router by the server.
 *     - configures the WG peer + tunnel address, then GATES on tunnel
 *       reachability before touching any service (no lockouts on failure)
 *     - RADIUS client with the unique per-router secret, CoA incoming
 *     - hotspot and/or PPPoE RADIUS profiles per service type, walled garden
 *     - DNS + NTP via the tunnel, restricted billing-api user
 *     - service hardening (Winbox/WebFig/SSH/API bound to the tunnel subnet,
 *       telnet/ftp off, WAN input drop)
 *     - nightly backup schedule, completion report, rollback disarm
 *
 * Idempotency: everything the scripts create carries comment=billing-managed
 * and is removed-then-added, so re-running never duplicates config.
 *
 * RouterOS v6 is NOT supported (no WireGuard) — generate* throws for v6.
 * Lines marked "CHR-verify" use scripting idioms that should be validated on
 * a virtual router before production rollout (see docs/chr-test-guides.md).
 */

const MANAGED = 'billing-managed';
const WG_IFACE = 'wg-billing';
const API_USER = 'billing-api';
const API_GROUP = 'billing-ops';
const ROLLBACK_SCHED = 'billing-rollback';
const BACKUP_SCHED = 'billing-nightly-backup';

function esc(value) {
  // Escape for RouterOS double-quoted strings
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function assertV7(routerosVersion) {
  if (routerosVersion && String(routerosVersion).toLowerCase() !== 'v7') {
    throw Object.assign(
      new Error('RouterOS v6 adoption is not supported yet (deferred). Use the legacy setup script for v6 routers.'),
      { code: 'unsupported_version' }
    );
  }
}

/**
 * Stage 1 bootstrap script (admin pastes into the router terminal).
 */
function generateBootstrap({ token, serverBaseUrl, wgPort = 13231, rollbackMinutes = 15 }) {
  const server = esc(String(serverBaseUrl).replace(/\/+$/, ''));
  return [
    '# ============================================================',
    '# Billing adoption — Stage 1/2 (bootstrap). RouterOS v7 ONLY.',
    '# Single-use token; expires soon after issuance.',
    '# Paste into WinBox/WebFig > New Terminal. Safe to re-run.',
    '# ============================================================',
    `:local token "${esc(token)}"`,
    `:local server "${server}"`,
    '',
    '# --- Safety net: backup + export + auto-rollback timer ---',
    `/system backup save name=preadopt comment=${MANAGED}`,
    '/export file=preadopt',
    '',
    `# One-shot rollback: restores preadopt backup if adoption does not`,
    `# complete within ${rollbackMinutes} minutes. Disarmed at the end of adopt.rsc.`,
    `# CHR-verify: date/time string arithmetic across midnight.`,
    `:local rollbackAt ([/system clock get date] . " " . ([/system clock get time] + ${rollbackMinutes}m))`,
    `/system scheduler remove [find name=${ROLLBACK_SCHED}]`,
    `/system scheduler add name=${ROLLBACK_SCHED} start-time=$rollbackAt interval=0 \\`,
    `    on-event="/system backup load name=preadopt; /system scheduler remove [find name=${ROLLBACK_SCHED}]" \\`,
    `    comment=${MANAGED}`,
    '',
    '# --- WireGuard interface (keypair generated ON the router) ---',
    `:if ([:len [/interface wireguard find name=${WG_IFACE}]] = 0) do={`,
    `  /interface wireguard add name=${WG_IFACE} port=${wgPort} comment=${MANAGED}`,
    '}',
    `:local pubkey [/interface wireguard get [find name=${WG_IFACE}] public-key]`,
    '',
    '# --- Register with the billing server (JSON POST via /tool fetch) ---',
    ':local ident [/system identity get name]',
    ':local board [/system resource get board-name]',
    ':local ver [/system resource get version]',
    `/tool fetch url="$server/api/enroll" http-method=post check-certificate=yes \\`,
    `    http-data="{\\"token\\":\\"$token\\",\\"pubkey\\":\\"$pubkey\\",\\"identity\\":\\"$ident\\",\\"board\\":\\"$board\\",\\"version\\":\\"$ver\\"}" \\`,
    '    dst-name=billing-enroll-ok',
    '',
    '# --- Download and run the tailored adoption script (Stage 2) ---',
    '/tool fetch url="$server/api/enroll/script?token=$token" check-certificate=yes dst-name=adopt.rsc',
    ':delay 2s',
    '/import adopt.rsc',
    '',
    '# --- Cleanup ---',
    '/file remove [find name=billing-enroll-ok]',
    '/file remove [find name=adopt.rsc]',
    `:put "Bootstrap done. If adopt.rsc reported success, this router is now managed."`,
    ''
  ].join('\n');
}

/**
 * Stage 2 adopt.rsc — tailored to the enrolled router.
 *
 * @param {Object} p
 * @param {Object} p.enrollment   router_enrollments row
 * @param {Object} p.device       mikrotik_devices row (with wg_tunnel_ip, wg_port)
 * @param {string} p.serverBaseUrl  public HTTPS base URL of the billing server
 * @param {Object} p.wg           { serverPublicKey, endpointHost, listenPort, serverTunnelIp, tunnelSubnet }
 * @param {string} p.token        enrollment token (for the completion callback)
 * @param {string} p.radiusSecret plaintext per-router RADIUS secret
 * @param {string} p.apiPassword  plaintext billing-api router user password
 * @param {string} [p.mode]       'adopt' (default) | 'repair' (no rollback arming)
 */
function generateAdoptScript({ enrollment, device, serverBaseUrl, wg, token, radiusSecret, apiPassword, mode = 'adopt' }) {
  assertV7(enrollment ? enrollment.routeros_version : device.routeros_version);
  if (!wg || !wg.serverPublicKey || !wg.endpointHost) {
    throw Object.assign(new Error('Server-side WireGuard is not configured (WG_SERVER_PUBLIC_KEY / WG_ENDPOINT_HOST)'), { code: 'wg_not_configured' });
  }

  const server = esc(String(serverBaseUrl).replace(/\/+$/, ''));
  const srvTunnel = wg.serverTunnelIp || '10.200.0.1';
  const tunnelIp = String(device.wg_tunnel_ip).split('/')[0];
  const subnetBits = String(wg.tunnelSubnet || '10.200.0.0/24').split('/')[1] || '24';
  const serviceType = (enrollment && enrollment.service_type) || device.service_type || 'hotspot';
  const wantsHotspot = serviceType === 'hotspot' || serviceType === 'both';
  const wantsPppoe = serviceType === 'pppoe' || serviceType === 'both';
  const isRepair = mode === 'repair';

  const L = [];
  const push = (...lines) => L.push(...lines);

  push('# ============================================================');
  push(`# Billing adoption — Stage 2/2 (${isRepair ? 'REPAIR' : 'adopt.rsc'}). RouterOS v7 ONLY.`);
  push(`# Device: ${esc(enrollment ? enrollment.name : device.name)}   Tunnel IP: ${tunnelIp}`);
  push(`# Generated by the billing server. Idempotent: every managed item is`);
  push(`# tagged comment=${MANAGED} and removed-then-added.`);
  push('# ============================================================');
  push(`:local srvTunnel "${srvTunnel}"`);
  push(`:local token "${esc(token || '')}"`);
  push(`:local server "${server}"`);
  push('');

  push('# --- 1. WireGuard peer + tunnel address (tunnel comes UP here) ---');
  push(`/interface wireguard peers remove [find interface=${WG_IFACE} comment=${MANAGED}]`);
  push(`/interface wireguard peers add interface=${WG_IFACE} public-key="${esc(wg.serverPublicKey)}" \\`);
  push(`    allowed-address=${esc(wg.tunnelSubnet || '10.200.0.0/24')} endpoint-address=${esc(wg.endpointHost)} \\`);
  push(`    endpoint-port=${wg.listenPort || 51820} persistent-keepalive=25s comment=${MANAGED}`);
  push(`/ip address remove [find interface=${WG_IFACE} comment=${MANAGED}]`);
  push(`/ip address add address=${tunnelIp}/${subnetBits} interface=${WG_IFACE} comment=${MANAGED}`);
  push('');

  push('# --- 2. TUNNEL GATE: hardening only runs if the tunnel works ---');
  push(':delay 3s');
  push('# CHR-verify: [/ping ... count=N] returns the received count in scripts.');
  push(':local pings [/ping $srvTunnel count=4]');
  push(':if ($pings = 0) do={');
  push('  :error "Billing tunnel did not come up (0/4 pings). Aborting BEFORE any hardening. Rollback timer stays armed; check endpoint address and public keys."');
  push('}');
  push(`:put "Tunnel OK ($pings/4). Applying billing configuration..."`);
  push('');

  push('# --- 3. RADIUS client (unique per-router secret) + CoA incoming ---');
  push(`/radius remove [find comment=${MANAGED}]`);
  push(`/radius add address=$srvTunnel secret="${esc(radiusSecret)}" service=${wantsHotspot && wantsPppoe ? 'hotspot,ppp' : (wantsPppoe ? 'ppp' : 'hotspot')} \\`);
  push(`    authentication-port=1812 accounting-port=1813 timeout=2s comment=${MANAGED}`);
  push('/radius incoming set accept=yes port=3799');
  push('');

  if (wantsHotspot) {
    push('# --- 4a. Hotspot via RADIUS ---');
    push('/ip hotspot profile set [find name=default] use-radius=yes radius-accounting=yes');
    push(`/ip hotspot walled-garden ip remove [find comment=${MANAGED}]`);
    push(`/ip hotspot walled-garden ip add action=accept dst-address=$srvTunnel comment=${MANAGED}`);
    push('');
  }
  if (wantsPppoe) {
    push('# --- 4b. PPPoE/AAA via RADIUS ---');
    push('/ppp aaa set use-radius=yes radius-accounting=yes');
    push('');
  }

  push('# --- 5. DNS + NTP via tunnel ---');
  push('/ip dns set servers=$srvTunnel allow-remote-requests=yes');
  push('# CHR-verify on your v7 minor: NTP property name (primary-ntp vs servers table)');
  push('/system ntp client set enabled=yes');
  push(':do { /system ntp client set primary-ntp=$srvTunnel } on-error={ :put "NTP: set server manually for this v7 minor version" }');
  push('');

  push('# --- 6. Restricted API user for the billing app (tunnel-only) ---');
  push(`/user remove [find name=${API_USER}]`);
  push(`/user group remove [find name=${API_GROUP}]`);
  push(`/user group add name=${API_GROUP} policy=read,write,test,api,winbox,reboot comment=${MANAGED}`);
  push(`/user add name=${API_USER} group=${API_GROUP} password="${esc(apiPassword)}" comment=${MANAGED}`);
  push('');

  push('# --- 7. Service hardening (AFTER tunnel gate) ---');
  push('# Management services are bound to the billing tunnel subnet.');
  push('# Local console access is unaffected. The rollback timer covers mistakes.');
  push('/ip service set telnet disabled=yes');
  push('/ip service set ftp disabled=yes');
  push('/ip service set api address="' + esc(wg.tunnelSubnet || '10.200.0.0/24') + '"');
  push('/ip service set api-ssl disabled=yes');
  push('/ip service set winbox address="' + esc(wg.tunnelSubnet || '10.200.0.0/24') + '"');
  push('/ip service set www address="' + esc(wg.tunnelSubnet || '10.200.0.0/24') + '"');
  push('/ip service set ssh address="' + esc(wg.tunnelSubnet || '10.200.0.0/24') + '"');
  push(`/ip firewall filter remove [find comment=${MANAGED}]`);
  const wanIface = (enrollment && enrollment.wan_interface) || device.wan_interface || null;
  if (wanIface) {
    push(`# Drop NEW inbound connections from the WAN interface (${esc(wanIface)}), appended last`);
    push(`/ip firewall filter add chain=input in-interface=${esc(wanIface)} connection-state=new action=drop comment=${MANAGED}`);
  } else {
    push(`# No WAN interface recorded at enrollment — add the WAN input drop manually:`);
    push(`# /ip firewall filter add chain=input in-interface=<WAN> connection-state=new action=drop comment=${MANAGED}`);
  }
  push('');

  push('# --- 8. Nightly rolling backup (keeps the latest file) ---');
  push(`/system scheduler remove [find name=${BACKUP_SCHED}]`);
  push(`/system scheduler add name=${BACKUP_SCHED} start-time=03:30:00 interval=1d \\`);
  push(`    on-event="/system backup save name=billing-nightly comment=${MANAGED}" comment=${MANAGED}`);
  push('');

  if (!isRepair) {
    push('# --- 9. Disarm rollback, then report completion ---');
    push(`# Disarm FIRST: a failed completion call must not wipe a working router.`);
    push(`# The server also detects success via RADIUS liveness.`);
    push(`/system scheduler remove [find name=${ROLLBACK_SCHED}]`);
    push(':do {');
    push('  /tool fetch url="$server/api/enroll/complete?token=$token" check-certificate=yes dst-name=billing-complete');
    push('  /file remove [find name=billing-complete]');
    push('} on-error={');
    push('  :put "WARNING: completion report failed (server unreachable?). Adoption is still applied; the dashboard will confirm via RADIUS traffic."');
    push('}');
  } else {
    push('# --- 9. Repair mode: rollback timer not armed, no completion call ---');
  }
  push('');
  push(':put "Adoption finished. This router is managed by the billing platform."');
  push('');

  return L.join('\n');
}

/**
 * Un-adopt: remove everything tagged billing-managed, restore open defaults.
 * Deliberately does NOT touch DNS servers or customer-facing services beyond
 * disabling RADIUS accounting flags it enabled.
 */
function generateUnadoptScript({ device }) {
  assertV7(device.routeros_version);
  return [
    '# ============================================================',
    '# Billing UN-ADOPT — removes all billing-managed configuration.',
    '# Paste into the router terminal. Safe to re-run.',
    '# ============================================================',
    `/user remove [find name=${API_USER}]`,
    `/user group remove [find name=${API_GROUP}]`,
    `/radius remove [find comment=${MANAGED}]`,
    '/radius incoming set accept=no',
    '/ip hotspot profile set [find name=default] use-radius=no radius-accounting=no',
    '/ppp aaa set use-radius=no radius-accounting=no',
    `/ip hotspot walled-garden ip remove [find comment=${MANAGED}]`,
    `/ip firewall filter remove [find comment=${MANAGED}]`,
    `/system scheduler remove [find comment=${MANAGED}]`,
    `/interface wireguard peers remove [find interface=${WG_IFACE} comment=${MANAGED}]`,
    `/ip address remove [find interface=${WG_IFACE} comment=${MANAGED}]`,
    `/interface wireguard remove [find name=${WG_IFACE} comment=${MANAGED}]`,
    '# Service ports were restricted to the tunnel subnet; reopen them:',
    '/ip service set winbox address=""',
    '/ip service set www address=""',
    '/ip service set ssh address=""',
    '/ip service set api address=""',
    ':put "Un-adopted. Billing-managed configuration removed (DNS servers left as-is)."',
    ''
  ].join('\n');
}

module.exports = { generateBootstrap, generateAdoptScript, generateUnadoptScript, MANAGED };
