/**
 * MikroTik Health Monitor
 * -----------------------
 * Polls routers and maintains an honest online/offline status:
 *   - Direct (reachable) routers: ICMP ping + optional RouterOS API details
 *   - WireGuard/NAT routers: ping is NOT a valid signal (CGNAT); liveness
 *     comes from recent RADIUS traffic (last_seen, maintained by the server)
 *     and, when configured, the RouterOS API over the tunnel IP
 *   - Status transitions raise/resolve network_alerts so the dashboard and
 *     support staff see WHY a router is offline
 *
 * Run as a cron job (e.g. every 60 seconds):
 *   * * * * * node /path/to/scripts/health-monitor.js
 * Or once: node scripts/health-monitor.js
 */

require('dotenv').config();
const { Pool } = require('pg');
const { execFile } = require('child_process');
const MikroTikAPI = require('../lib/mikrotik-api');
const { decryptSecret } = require('../lib/crypto-service');

const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('❌ DATABASE_URL is required');
  process.exit(1);
}

// A device that sent RADIUS traffic within this window counts as alive even
// if ping/API fail (NAT/CGNAT, ICMP blocked).
const RADIUS_STALE_MINUTES = parseInt(process.env.RADIUS_STALE_MINUTES, 10) || 5;

// Optional tenant scoping for multi-tenant deployments. When set, only
// devices in this tenant are polled; when unset, all tenants are processed
// (single-tenant backward compatibility).
const TENANT_ID = process.env.TENANT_ID || null;

const pool = new Pool({ connectionString: DATABASE_URL });

/**
 * Async ping. Resolves true when the host answers.
 */
function ping(host) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const args = isWin ? ['-n', '1', '-w', '2000', host] : ['-c', '1', '-W', '2', host];
    execFile('ping', args, { timeout: 5000, windowsHide: true }, (err) => {
      resolve(!err);
    });
  });
}

/**
 * Fetch detailed health from a MikroTik via its API.
 * Returns a health object or { error } when unavailable.
 */
async function fetchHealth(device, host) {
  if (!device.api_enabled || !device.api_username || !device.api_password) {
    return null;
  }

  try {
    return await MikroTikAPI.withConnection({
      host,
      port: device.api_port || 8728,
      user: device.api_username,
      password: decryptSecret(device.api_password),
      timeout: 5000
    }, async (api) => {
      const resource = await api.cmd(['/system/resource/print']);
      const identity = await api.cmd(['/system/identity/print']);
      const activeUsers = await countActiveUsers(api);

      return {
        cpu_load: resource.attributes && resource.attributes['cpu-load'] ? resource.attributes['cpu-load'] : null,
        uptime: resource.attributes && resource.attributes['uptime'] ? resource.attributes['uptime'] : null,
        version: resource.attributes && resource.attributes['version'] ? resource.attributes['version'] : null,
        board_name: resource.attributes && resource.attributes['board-name'] ? resource.attributes['board-name'] : null,
        identity: identity.attributes && identity.attributes['name'] ? identity.attributes['name'] : null,
        active_users: activeUsers
      };
    });
  } catch (err) {
    return { error: err.message };
  }
}

async function countActiveUsers(api) {
  let count = 0;
  try {
    const hotspot = await api.cmd(['/ip/hotspot/active/print']);
    count += hotspot.records ? hotspot.records.length : 0;
  } catch (_) {}
  try {
    const pppoe = await api.cmd(['/ip/ppp/active/print']);
    count += pppoe.records ? pppoe.records.length : 0;
  } catch (_) {}
  return count;
}

async function raiseAlert(device, message, severity = 'high') {
  await pool.query(`
    INSERT INTO network_alerts (tenant_id, device_id, alert_type, severity, message)
    VALUES ($1, $2, 'router_down', $3, $4)
  `, [device.tenant_id, device.id, severity, message]);
}

async function resolveAlerts(device) {
  await pool.query(`
    UPDATE network_alerts
    SET resolved_at = NOW()
    WHERE device_id = $1 AND alert_type = 'router_down' AND resolved_at IS NULL
  `, [device.id]);
}

async function run() {
  console.log('🔍 Health monitor starting...');

  const params = TENANT_ID ? [TENANT_ID] : [];
  const result = await pool.query(
    `SELECT * FROM mikrotik_devices WHERE is_active = true${TENANT_ID ? ' AND tenant_id = $1' : ''}`,
    params
  );
  const devices = result.rows;

  console.log(`📡 Found ${devices.length} active device(s)`);

  const now = new Date();

  for (const device of devices) {
    const ip = String(device.ip_address);
    const tunnelIp = device.wg_tunnel_ip ? String(device.wg_tunnel_ip).split('/')[0] : null;
    const wasOnline = device.status === 'online';

    // RADIUS liveness: the server updates last_seen on every auth/acct packet
    const lastSeen = device.last_seen ? new Date(device.last_seen).getTime() : null;
    const radiusFresh = lastSeen !== null &&
      (now.getTime() - lastSeen) <= RADIUS_STALE_MINUTES * 60000;

    // Ping is only meaningful for directly reachable routers. For tunnel
    // (NAT/CGNAT) routers we skip it rather than report a misleading offline.
    const reachable = device.wg_enabled ? null : await ping(ip);

    // API health over the best available address
    const apiHost = device.wg_enabled ? tunnelIp : ip;
    const health = apiHost ? await fetchHealth(device, apiHost) : null;
    const apiOk = Boolean(health && !health.error);

    const online = radiusFresh || apiOk || reachable === true;

    const updateFields = { status: online ? 'online' : 'offline', updated_at: now };
    if (reachable === true || apiOk) {
      updateFields.last_seen = now; // ping/API success is also proof of life
    }
    if (health && !health.error) {
      Object.assign(updateFields, {
        cpu_load: health.cpu_load || null,
        uptime: health.uptime || null,
        version: health.version || null,
        board_name: health.board_name || null,
        active_users: health.active_users || 0
      });
    }

    const keys = Object.keys(updateFields);
    const values = keys.map(k => updateFields[k]);
    const setClause = keys.map((k, i) => `${k} = $${i + 1}`).join(', ');
    values.push(device.id);
    await pool.query(
      `UPDATE mikrotik_devices SET ${setClause} WHERE id = $${keys.length + 1}`,
      values
    );

    // Alerts + clear operator-facing messages on transitions
    if (wasOnline && !online) {
      const lastSeenStr = lastSeen ? new Date(lastSeen).toISOString() : 'never';
      const why = device.wg_enabled
        ? `No RADIUS traffic since ${lastSeenStr} and API/tunnel unreachable. Check the WireGuard tunnel (handshake, endpoint, keepalive) and router power/uplink.`
        : `Ping failed and no RADIUS traffic since ${lastSeenStr}. Check power, uplink, and UDP 1812/1813/3799 reachability.`;
      await raiseAlert(device, `${device.name} (${ip}) went OFFLINE. ${why}`);
      console.log(`⚠️  ${device.name} (${ip}) is now OFFLINE — alert raised`);
    } else if (!wasOnline && online) {
      await resolveAlerts(device);
      console.log(`✅ ${device.name} (${ip}) is back ONLINE — alerts resolved`);
    } else {
      const detail = health && !health.error
        ? `CPU=${health.cpu_load} Uptime=${health.uptime} Users=${health.active_users}`
        : (radiusFresh ? 'RADIUS traffic fresh' : 'no recent signals');
      console.log(`⏳ ${device.name} (${ip}) - ${online ? 'online' : 'offline'} | ${detail}`);
    }
  }

  console.log('✅ Health monitor complete');
}

run()
  .catch((err) => {
    console.error('❌ Health monitor failed:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    try { await pool.end(); } catch (_) {}
  });
