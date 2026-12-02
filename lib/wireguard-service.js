/**
 * WireGuard Onboarding Service
 * ----------------------------
 * Helps onboard MikroTik routers that sit behind NAT/CGNAT:
 *   - generates the ROUTER's X25519 keypair (so the setup script is complete
 *     and works on the first paste; the private key is stored on the device
 *     row and only ever exposed to admins via the generated script)
 *   - assigns tunnel IPs from WG_TUNNEL_SUBNET (server keeps .1)
 *   - renders the server-side peer config for whatever terminates WireGuard
 *     on the billing server (host wg-quick / an existing container) —
 *     this app does NOT run the tunnel itself.
 *
 * Server-side WireGuard parameters come from env (see .env.example):
 *   WG_SERVER_PUBLIC_KEY   public key of the server's wg interface (required for tunnel scripts)
 *   WG_ENDPOINT_HOST       public host/IP routers connect to (required for tunnel scripts)
 *   WG_LISTEN_PORT         server WG port (default 51820)
 *   WG_SERVER_TUNNEL_IP    server's tunnel IP (default 10.200.0.1)
 *   WG_TUNNEL_SUBNET       tunnel subnet (default 10.200.0.0/24)
 */

const crypto = require('crypto');

function getConfig() {
  return {
    serverPublicKey: process.env.WG_SERVER_PUBLIC_KEY || null,
    endpointHost: process.env.WG_ENDPOINT_HOST || null,
    listenPort: parseInt(process.env.WG_LISTEN_PORT, 10) || 51820,
    serverTunnelIp: process.env.WG_SERVER_TUNNEL_IP || '10.200.0.1',
    tunnelSubnet: process.env.WG_TUNNEL_SUBNET || '10.200.0.0/24'
  };
}

/**
 * Generate a WireGuard X25519 keypair.
 * Returns { privateKey, publicKey } as WireGuard-style base64 strings.
 */
function generateKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519', {
    publicKeyEncoding: { format: 'jwk', type: 'spki' },
    privateKeyEncoding: { format: 'jwk', type: 'pkcs8' }
  });
  const toWgBase64 = (b64url) => Buffer.from(b64url, 'base64url').toString('base64');
  return {
    privateKey: toWgBase64(privateKey.d),
    publicKey: toWgBase64(publicKey.x)
  };
}

function ipToInt(ip) {
  return ip.split('.').reduce((acc, oct) => acc * 256 + parseInt(oct, 10), 0);
}

function intToIp(n) {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/**
 * Pick the next free tunnel IP from the configured subnet.
 * Skips network/broadcast addresses, the server tunnel IP, and every IP
 * already assigned to a device.
 */
async function allocateTunnelIp(pool, subnet = getConfig().tunnelSubnet) {
  const [base, bitsRaw] = subnet.split('/');
  const bits = parseInt(bitsRaw, 10);
  if (!base || !(bits >= 24 && bits <= 30)) {
    throw new Error(`WG_TUNNEL_SUBNET must be a /24../30 IPv4 CIDR (got "${subnet}")`);
  }
  const netInt = (ipToInt(base) & (0xffffffff << (32 - bits))) >>> 0;
  const bcastInt = (netInt | (0xffffffff >>> bits)) >>> 0;

  const existing = await pool.query(
    'SELECT wg_tunnel_ip::text AS ip FROM mikrotik_devices WHERE wg_tunnel_ip IS NOT NULL'
  );
  const taken = new Set(existing.rows.map(r => r.ip.split('/')[0]));
  taken.add(getConfig().serverTunnelIp);
  // Reserve the first usable address of the subnet (conventional gateway slot)
  taken.add(intToIp((netInt + 1) >>> 0));

  for (let i = netInt + 1; i < bcastInt; i++) {
    const candidate = intToIp(i >>> 0);
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error(`No free tunnel IPs left in ${subnet}`);
}

/**
 * Render the server-side WireGuard peer config for one router.
 * Works with wg-quick (/etc/wireguard/*.conf) and raw `wg set`.
 */
function renderServerPeerConfig(device) {
  if (!device.wg_public_key || !device.wg_tunnel_ip) {
    throw new Error('Device has no WireGuard public key or tunnel IP yet — run WireGuard onboarding first');
  }
  const ip = String(device.wg_tunnel_ip).split('/')[0];
  return `# --- WireGuard server peer for: ${device.name} (${ip}) ---
# Option A: append to /etc/wireguard/wg0.conf, then: wg syncconf wg0 <(wg-quick strip wg0)
[Peer]
# ${device.name}
PublicKey = ${device.wg_public_key}
AllowedIPs = ${ip}/32

# Option B (one-liner, no restart):
#   wg set wg0 peer ${device.wg_public_key} allowed-ips ${ip}/32
`;
}

module.exports = {
  getConfig,
  generateKeypair,
  allocateTunnelIp,
  renderServerPeerConfig,
  ipToInt,
  intToIp
};
