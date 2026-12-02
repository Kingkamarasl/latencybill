/**
 * WireGuard Server Init Helper
 * ----------------------------
 * The billing app does NOT terminate WireGuard itself — the tunnel endpoint
 * lives on the Docker host (wg-quick) or an existing container. This helper
 * bootstraps that endpoint:
 *
 *   node scripts/wg-server-init.js
 *
 * It generates the SERVER keypair (if not already provided via env), prints:
 *   - WG_SERVER_PUBLIC_KEY / WG_SERVER_PRIVATE_KEY for your .env
 *   - a complete /etc/wireguard/wg0.conf to install on the server host
 *   - the `wg set` one-liner to add each already-onboarded router as a peer
 *
 * Router-side scripts and per-device peer blocks are produced by the app
 * (POST /api/devices/:id/wireguard/generate).
 */

require('dotenv').config();
const { Pool } = require('pg');
const { generateKeypair, getConfig } = require('../lib/wireguard-service');

async function run() {
  const cfg = getConfig();

  let serverKeys = { publicKey: cfg.serverPublicKey, privateKey: process.env.WG_SERVER_PRIVATE_KEY || null };
  if (!serverKeys.publicKey) {
    serverKeys = generateKeypair();
    console.log('🔑 Generated a NEW server WireGuard keypair.\n');
  } else {
    console.log('ℹ️  Using existing WG_SERVER_PUBLIC_KEY from env.\n');
  }

  console.log('# --- Add to .env (app needs the PUBLIC key to render router scripts) ---');
  console.log(`WG_SERVER_PUBLIC_KEY=${serverKeys.publicKey}`);
  console.log(`WG_ENDPOINT_HOST=<public hostname or IP of this server>`);
  console.log(`WG_LISTEN_PORT=${cfg.listenPort}`);
  console.log(`WG_SERVER_TUNNEL_IP=${cfg.serverTunnelIp}`);
  console.log(`WG_TUNNEL_SUBNET=${cfg.tunnelSubnet}`);
  console.log('');

  console.log('# --- /etc/wireguard/wg0.conf on the SERVER HOST ---');
  console.log(`[Interface]
Address = ${cfg.serverTunnelIp}/${cfg.tunnelSubnet.split('/')[1]}
ListenPort = ${cfg.listenPort}${serverKeys.privateKey ? `\nPrivateKey = ${serverKeys.privateKey}` : '\nPrivateKey = <server private key>'}
# Forward RADIUS traffic from the tunnel to the billing app container/host:
# PostUp = iptables -A FORWARD -i wg0 -j ACCEPT; iptables -t nat -A POSTROUTING -o eth0 -j MASQUERADE
# PostDown = iptables -D FORWARD -i wg0 -j ACCEPT; iptables -t nat -D POSTROUTING -o eth0 -j MASQUERADE
`);

  // List already-onboarded routers so the operator can add peers immediately
  if (process.env.DATABASE_URL) {
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    try {
      const result = await pool.query(`
        SELECT name, wg_public_key, wg_tunnel_ip::text AS ip
        FROM mikrotik_devices
        WHERE wg_enabled = true AND wg_public_key IS NOT NULL
        ORDER BY name`);
      if (result.rows.length > 0) {
        console.log('# --- Peer blocks for already-onboarded routers ---');
        for (const d of result.rows) {
          const ip = d.ip.split('/')[0];
          console.log(`[Peer]\n# ${d.name}\nPublicKey = ${d.wg_public_key}\nAllowedIPs = ${ip}/32\n`);
          console.log(`# one-liner: wg set wg0 peer ${d.wg_public_key} allowed-ips ${ip}/32`);
        }
      } else {
        console.log('# No routers onboarded for WireGuard yet.');
        console.log('# Use POST /api/devices/:id/wireguard/generate (admin) per router.');
      }
    } catch (err) {
      console.log(`# (Could not query devices: ${err.message})`);
    } finally {
      await pool.end();
    }
  }
}

run().catch((err) => {
  console.error('❌ wg-server-init failed:', err.message);
  process.exit(1);
});
