require('dotenv').config();
const dgram = require('dgram');
const { Pool } = require('pg');
const { parseMikroTikDnsLog, normalizeSyslogSource } = require('../lib/mikrotik-dns-syslog');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL is required for DNS syslog collection');
  process.exit(1);
}

const configuredPort = Number.parseInt(process.env.DNS_SYSLOG_PORT || '5514', 10);
const PORT = Number.isInteger(configuredPort) && configuredPort >= 1024 && configuredPort <= 65535 ? configuredPort : 5514;
const HOST = process.env.DNS_SYSLOG_HOST || '0.0.0.0';
const MAX_PENDING = 500;
const pool = new Pool({ connectionString: DATABASE_URL });
const socket = dgram.createSocket('udp4');
let pending = 0;
let received = 0;
let stored = 0;
let dropped = 0;

async function storeMessage(message, sourceAddress) {
  const parsed = parseMikroTikDnsLog(message);
  if (!parsed) return;

  const device = await pool.query(`
    SELECT d.id AS device_id, d.tenant_id
    FROM mikrotik_devices d
    JOIN tenant_dns_settings s ON s.tenant_id = d.tenant_id AND s.enabled = TRUE
    WHERE d.is_active = TRUE AND d.tenant_id IS NOT NULL
      AND (d.ip_address = $1::inet OR d.wg_tunnel_ip = $1::inet)
    LIMIT 1
  `, [sourceAddress]);
  if (!device.rows.length) return;

  await pool.query(`
    INSERT INTO dns_query_events
      (tenant_id, device_id, client_ip, domain, query_type, query_id, event_at)
    VALUES ($1, $2, $3::inet, $4, $5, $6, NOW())
  `, [
    device.rows[0].tenant_id, device.rows[0].device_id,
    parsed.clientIp, parsed.domain, parsed.queryType, parsed.queryId
  ]);
  stored++;
}

async function cleanupExpiredEvents() {
  const result = await pool.query(`
    DELETE FROM dns_query_events e
    WHERE e.event_at < NOW() - make_interval(days => COALESCE(
      (SELECT s.retention_days FROM tenant_dns_settings s WHERE s.tenant_id = e.tenant_id),
      7
    )::int)
  `);
  if (result.rowCount) console.log(`Purged ${result.rowCount} expired DNS event(s)`);
}

socket.on('message', (buffer, remote) => {
  received++;
  if (pending >= MAX_PENDING || buffer.length > 8192) {
    dropped++;
    return;
  }
  const sourceAddress = normalizeSyslogSource(remote.address);
  if (!sourceAddress) {
    dropped++;
    return;
  }
  const messages = buffer.toString('utf8').split(/\r?\n/).filter(Boolean).slice(0, 20);
  if (!messages.length) return;
  pending++;
  Promise.all(messages.map((message) => storeMessage(message, sourceAddress)))
    .catch((err) => {
      dropped++;
      console.error('DNS syslog message failed:', err.message);
    })
    .finally(() => { pending--; });
});

socket.on('error', (err) => {
  console.error('DNS syslog UDP listener error:', err);
  socket.close();
});

socket.bind(PORT, HOST, () => {
  console.log(`MikroTik DNS syslog listener bound to ${HOST}:${PORT}/udp`);
  cleanupExpiredEvents().catch((err) => console.error('DNS retention cleanup failed:', err.message));
});
setInterval(() => cleanupExpiredEvents().catch((err) => console.error('DNS retention cleanup failed:', err.message)), 60 * 60 * 1000).unref();

async function shutdown() {
  socket.close(async () => {
    try {
      await pool.end();
    } finally {
      process.exit(0);
    }
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

setInterval(() => {
  console.log(`DNS syslog stats: received=${received}, stored=${stored}, dropped=${dropped}, pending=${pending}`);
  received = 0;
  stored = 0;
  dropped = 0;
}, 60000).unref();
