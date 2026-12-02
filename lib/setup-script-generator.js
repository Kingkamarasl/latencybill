/**
 * MikroTik RouterOS v7 Setup Script Generator
 * -------------------------------------------
 * Generates a RouterOS CLI script that an admin pastes into
 * WinBox / WebFig / Terminal to onboard the router to this billing server.
 *
 * Design goals:
 *   - WORKS ON THE FIRST TRY: only documented RouterOS v7 syntax; no
 *     pseudo-comments (`/#` is NOT valid RouterOS); named entities are
 *     removed-then-added so re-pasting never creates duplicates.
 *   - Two modes:
 *       direct — router can reach the billing server directly (same LAN /
 *                routable network). RADIUS points at SERVER_IP.
 *       tunnel — router is behind NAT/CGNAT. A WireGuard tunnel to the
 *                billing server is configured first and RADIUS points at
 *                the server's tunnel IP. The router INITIATES the tunnel,
 *                so CGNAT is not a problem (persistent-keepalive keeps it up).
 *
 * Includes: RADIUS (auth+acct), RADIUS incoming (CoA/Disconnect), hotspot
 * profile, PPP AAA, input-firewall allowances, and verification steps.
 */

function escapeRouterOS(value) {
  // Escape backslashes and quotes for RouterOS CLI strings
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

const WG_IFACE = 'wg-billing';
const FW_COMMENT = 'billing-radius';

/**
 * @param {Object} opts
 * @param {Object} opts.device        device row (name, ip_address, secret, wg_*)
 * @param {string} opts.serverIp      billing server IP as reachable from the router (direct mode)
 * @param {string} opts.radiusSecret  shared secret for this device
 * @param {number} [opts.authPort]
 * @param {number} [opts.acctPort]
 * @param {number} [opts.coaPort]
 * @param {Object} [opts.wg]          tunnel-mode params: { serverPublicKey, endpointHost,
 *                                    listenPort, serverTunnelIp, tunnelSubnet }
 */
function generateSetupScript({
  device,
  serverIp,
  radiusSecret,
  authPort = 1812,
  acctPort = 1813,
  coaPort = 3799,
  wg = null
}) {
  const name = escapeRouterOS(device.name || 'router');
  const secret = escapeRouterOS(radiusSecret);

  const tunnelMode = Boolean(
    wg && wg.serverPublicKey && wg.endpointHost && device.wg_public_key && device.wg_tunnel_ip
  );
  // The address the router talks to for RADIUS: tunnel IP when tunneled,
  // otherwise the configured server IP.
  const radiusServer = tunnelMode ? wg.serverTunnelIp : serverIp;

  const L = [];
  const push = (...lines) => L.push(...lines);

  push('# ========================================================');
  push(`# MikroTik Billing Server - Router Setup (${tunnelMode ? 'WireGuard tunnel' : 'direct'} mode)`);
  push(`# Device: ${name} (${device.ip_address})`);
  push(`# Billing/RADIUS server: ${radiusServer}`);
  push('# Target: RouterOS v7. Paste into WinBox > New Terminal.');
  push('# Safe to re-paste: existing billing config is replaced, not duplicated.');
  push('# ========================================================');
  push('');

  if (tunnelMode) {
    const tunnelIp = String(device.wg_tunnel_ip).split('/')[0];
    const wgPort = device.wg_port || 13231;
    push('# --- 1. WireGuard tunnel to the billing server (outbound, NAT/CGNAT-safe) ---');
    push(`/interface wireguard remove [find name=${WG_IFACE}]`);
    push(`/interface wireguard add name=${WG_IFACE} port=${wgPort} private-key="${escapeRouterOS(device.wg_private_key || '')}" comment="billing tunnel"`);
    push(`/ip address remove [find interface=${WG_IFACE}]`);
    push(`/ip address add address=${tunnelIp}/${subnetBits(wg.tunnelSubnet)} interface=${WG_IFACE}`);
    push(`/interface wireguard peers add interface=${WG_IFACE} public-key="${escapeRouterOS(wg.serverPublicKey)}" allowed-address=${wg.tunnelSubnet} endpoint-address=${escapeRouterOS(wg.endpointHost)} endpoint-port=${wg.listenPort} persistent-keepalive=25s`);
    push('');
    if (!device.wg_private_key) {
      push('# WARNING: no private key stored for this device — run the WireGuard');
      push('# onboarding endpoint first, or edit the private-key above manually.');
      push('');
    }
  }

  const step = tunnelMode ? 2 : 1;
  push(`# --- ${step}. Accept CoA / Disconnect requests from the server ---`);
  push(`/radius incoming set accept=yes port=${coaPort}`);
  push('');

  push(`# --- ${step + 1}. RADIUS server (billing) ---`);
  push(`/radius remove [find address=${radiusServer}]`);
  push(`/radius add address=${radiusServer} secret="${secret}" service=hotspot,ppp authentication-port=${authPort} accounting-port=${acctPort} comment="billing"`);
  push('');

  push(`# --- ${step + 2}. Hotspot: authenticate via RADIUS ---`);
  push('/ip hotspot profile set [find name=default] use-radius=yes radius-accounting=yes');
  push('');

  push(`# --- ${step + 3}. PPPoE/PPP: authenticate + account via RADIUS ---`);
  push('/ppp aaa set use-radius=yes radius-accounting=yes');
  push('');

  push(`# --- ${step + 4}. Firewall: allow RADIUS + CoA from the billing server ---`);
  push(`/ip firewall filter remove [find comment="${FW_COMMENT}"]`);
  push(`/ip firewall filter add chain=input protocol=udp src-address=${radiusServer} dst-port=${authPort},${acctPort} action=accept comment="${FW_COMMENT}"`);
  push(`/ip firewall filter add chain=input protocol=udp src-address=${radiusServer} dst-port=${coaPort} action=accept comment="${FW_COMMENT}"`);
  push('');

  push(`# --- ${step + 5}. Verify ---`);
  push('/radius print');
  if (tunnelMode) {
    push(`/interface wireguard print`);
    push(`/interface wireguard peers print`);
    push(`# Tunnel up when this succeeds:`);
    push(`/ping ${radiusServer} count=3`);
  }
  push('/ip hotspot profile print');
  push('/ppp aaa print');
  push('');
  push('# After onboarding, confirm in the billing dashboard that the device');
  push('# shows ONLINE (RADIUS traffic from this router updates its status).');

  return L.join('\n');
}

function subnetBits(cidr) {
  const parts = String(cidr || '').split('/');
  return parts.length === 2 ? parts[1] : '24';
}

module.exports = { generateSetupScript };
