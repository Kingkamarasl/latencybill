/**
 * Platform Admin — system management routes (stage 2).
 * -----------------------------------------------------------------------
 * Platform-wide (cross-tenant) fleet, alerts, bandwidth, support,
 * feature flags and stats. Mounted on /api/platform/system/*.
 * All routes require a staff session + granular RBAC permission.
 * These proxy directly to the DB so the platform admin realm (cookie +
 * MFA) can manage the system without touching tenant-scoped /api/* routes
 * that require bearer JWT.
 */
const express = require('express');
const { createRateLimiter } = require('../../lib/enrollment-service');
const { sanitizeDevice } = require('../../lib/device-utils');
const { makePlatformGuards } = require('./guards');

function createPlatformSystemRouter({ pool, authService, rbac, featureFlags, auditSink }) {
  const router = express.Router();
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const actionLimiter = createRateLimiter({ windowMs: 60000, max: 60, message: 'Too many requests — slow down' });

  const guards = makePlatformGuards({ authService, rbac });
  const { requireStaffSession, requirePerm } = guards;

  // --- Fleet / devices -------------------------------------------------------
  router.get('/devices', requireStaffSession, requirePerm('fleet.view'), wrap(async (req, res) => {
    const result = await pool.query(
      'SELECT * FROM mikrotik_devices ORDER BY name ASC'
    );
    res.json(result.rows.map(sanitizeDevice));
  }));

  router.get('/devices/:id', requireStaffSession, requirePerm('fleet.view'), wrap(async (req, res) => {
    const result = await pool.query(
      'SELECT * FROM mikrotik_devices WHERE id = $1',
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    res.json(sanitizeDevice(result.rows[0]));
  }));

  router.get('/devices/:id/health', requireStaffSession, requirePerm('fleet.view'), wrap(async (req, res) => {
    const result = await pool.query(
      'SELECT * FROM mikrotik_devices WHERE id = $1',
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    const device = result.rows[0];

    const RADIUS_FRESH_SECONDS = Math.max(300, (process.env.ACCT_INTERIM_INTERVAL ? parseInt(process.env.ACCT_INTERIM_INTERVAL, 10) : 300) * 5);
    const now = Date.now();
    const lastSeen = device.last_seen ? new Date(device.last_seen).getTime() : null;
    const secondsSinceSeen = lastSeen ? Math.round((now - lastSeen) / 1000) : null;
    const radiusFresh = secondsSinceSeen !== null && secondsSinceSeen <= RADIUS_FRESH_SECONDS;

    const sess = await pool.query(
      'SELECT COUNT(*) AS n FROM sessions WHERE device_id = $1 AND is_active = true',
      [device.id]
    );

    const issues = [];
    let recommendation = null;
    if (lastSeen === null) {
      issues.push('This router has NEVER sent RADIUS traffic to the server.');
      recommendation = device.wg_enabled
        ? 'WireGuard tunnel mode: verify the wg-billing interface is up on the router.'
        : 'Run the generated setup script on the router, then verify RADIUS settings.';
    } else if (!radiusFresh) {
      const mins = Math.round(secondsSinceSeen / 60);
      issues.push(`No RADIUS traffic for ${mins} minute(s) (last seen ${device.last_seen.toISOString()}).`);
      recommendation = 'Check the router is powered on and its internet uplink works.';
    }

    res.json({
      device: sanitizeDevice(device),
      diagnostics: {
        status: radiusFresh ? 'online' : (device.status || 'unknown'),
        radiusTrafficFresh: radiusFresh,
        lastSeen: device.last_seen,
        secondsSinceSeen,
        activeSessions: parseInt(sess.rows[0].n, 10),
        wireguard: {
          enabled: Boolean(device.wg_enabled),
          tunnelIp: device.wg_tunnel_ip,
          onboarded: Boolean(device.wg_public_key && device.wg_tunnel_ip)
        },
        issues,
        recommendation
      }
    });
  }));

  router.post('/devices/:id/ping', actionLimiter, requireStaffSession, requirePerm('fleet.actions'), wrap(async (req, res) => {
    const result = await pool.query(
      'SELECT * FROM mikrotik_devices WHERE id = $1',
      [req.params.id]
    );
    if (result.rows.length === 0) return res.status(404).json({ error: 'Device not found' });
    const device = result.rows[0];
    const ip = String(device.ip_address);
    const { execFile } = require('child_process');
    const isWin = process.platform === 'win32';
    const args = isWin ? ['-n', '1', '-w', '2000', ip] : ['-c', '1', '-W', '2', ip];

    const reachable = await new Promise((resolve) => {
      execFile('ping', args, { timeout: 5000, windowsHide: true }, (err) => {
        resolve(!err);
      });
    });

    await pool.query(
      'UPDATE mikrotik_devices SET status = $1, last_seen = NOW(), updated_at = NOW() WHERE id = $2',
      [reachable ? 'online' : 'offline', req.params.id]
    );

    if (auditSink) {
      await auditSink({
        actorId: req.staff.id, actorEmail: req.staff.email,
        action: 'platform.device.ping',
        entityType: 'mikrotik_device', entityId: device.id,
        reason: `ping ${ip} → ${reachable ? 'reachable' : 'unreachable'}`,
        req
      });
    }

    res.json({ reachable, status: reachable ? 'online' : 'offline' });
  }));

  // --- Network alerts ---------------------------------------------------------
  router.get('/alerts', requireStaffSession, requirePerm('fleet.view'), wrap(async (req, res) => {
    const { acknowledged, deviceId, limit = 50 } = req.query;
    let query = `
      SELECT na.*, d.name AS device_name
      FROM network_alerts na
      LEFT JOIN mikrotik_devices d ON na.device_id = d.id
      WHERE 1=1
    `;
    const params = [];
    let idx = 1;
    if (acknowledged !== undefined) { query += ` AND na.is_acknowledged = $${idx++}`; params.push(acknowledged === 'true'); }
    if (deviceId) { query += ` AND na.device_id = $${idx++}`; params.push(deviceId); }
    query += ` ORDER BY na.created_at DESC LIMIT $${idx++}`;
    params.push(parseInt(limit, 10));
    const result = await pool.query(query, params);
    res.json(result.rows);
  }));

  router.patch('/alerts/:id/acknowledge', actionLimiter, requireStaffSession, requirePerm('fleet.actions'), wrap(async (req, res) => {
    const result = await pool.query(`
      UPDATE network_alerts
      SET is_acknowledged = true, acknowledged_by = $1, acknowledged_at = NOW()
      WHERE id = $2
      RETURNING *
    `, [req.staff.id, req.params.id]);
    if (result.rows.length === 0) return res.status(404).json({ error: 'Alert not found' });

    if (auditSink) {
      await auditSink({
        actorId: req.staff.id, actorEmail: req.staff.email,
        action: 'platform.alert.acknowledge',
        entityType: 'network_alert', entityId: req.params.id,
        reason: 'Acknowledged via platform admin',
        req
      });
    }

    res.json(result.rows[0]);
  }));

  // --- Bandwidth snapshots ----------------------------------------------------
  router.get('/bandwidth/snapshots', requireStaffSession, requirePerm('fleet.view'), wrap(async (req, res) => {
    const { deviceId, startDate, endDate, limit = 100 } = req.query;
    let query = `SELECT * FROM bandwidth_snapshots WHERE 1=1`;
    const params = [];
    let idx = 1;
    if (deviceId) { query += ` AND device_id = $${idx++}`; params.push(deviceId); }
    if (startDate) { query += ` AND recorded_at >= $${idx++}`; params.push(startDate); }
    if (endDate) { query += ` AND recorded_at <= $${idx++}`; params.push(endDate); }
    query += ` ORDER BY recorded_at DESC LIMIT $${idx++}`;
    params.push(parseInt(limit, 10));
    const result = await pool.query(query, params);
    res.json(result.rows);
  }));

  // --- Support tickets --------------------------------------------------------
  router.get('/support/tickets', requireStaffSession, requirePerm('support.view'), wrap(async (req, res) => {
    const { status, limit = 50, offset = 0 } = req.query;
    let query = `
      SELECT st.*, c.username AS customer_name, c.email AS customer_email
      FROM support_tickets st
      LEFT JOIN customers c ON st.customer_id = c.id
      WHERE 1=1
    `;
    const params = [];
    let idx = 1;
    if (status) { query += ` AND st.status = $${idx++}`; params.push(status); }
    query += ` ORDER BY st.created_at DESC LIMIT $${idx++} OFFSET $${idx++}`;
    params.push(parseInt(limit, 10), parseInt(offset, 10));
    const result = await pool.query(query, params);
    res.json(result.rows);
  }));

  // --- Feature flags (platform-wide / global) ---------------------------------
  router.get('/feature-flags', requireStaffSession, requirePerm('flags.manage'), wrap(async (req, res) => {
    const result = await pool.query(
      'SELECT flag, enabled, tenant_id, updated_at FROM feature_flags ORDER BY flag, tenant_id NULLS LAST'
    );
    res.json(result.rows);
  }));

  router.patch('/feature-flags/:flag', requireStaffSession, requirePerm('flags.manage'), wrap(async (req, res) => {
    const { flag } = req.params;
    const { enabled, tenantId } = req.body;
    if (typeof enabled !== 'boolean') {
      return res.status(400).json({ error: 'enabled (boolean) is required' });
    }
    if (!/^[a-z0-9_]+$/.test(flag)) {
      return res.status(400).json({ error: 'Invalid flag name' });
    }
    await pool.query(
      `INSERT INTO feature_flags (tenant_id, flag, enabled)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, flag) WHERE tenant_id IS NOT DISTINCT FROM $1
       DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
      [tenantId || null, flag, Boolean(enabled)]
    );
    featureFlags.invalidate();
    if (auditSink) {
      await auditSink({
        actorId: req.staff.id, actorEmail: req.staff.email,
        action: 'platform.feature_flag.update',
        entityType: 'feature_flag', entityId: flag,
        reason: `set enabled=${enabled} tenant=${tenantId || 'global'}`,
        req
      });
    }
    res.json({ flag, enabled, tenantId: tenantId || null });
  }));

  // --- System stats (platform-wide) -------------------------------------------
  router.get('/stats', requireStaffSession, requirePerm('fleet.view'), wrap(async (req, res) => {
    const [
      tenantCount,
      staffCount,
      deviceCount,
      customerCount,
      activeSessionCount,
      unacknowledgedAlerts,
      openTickets
    ] = await Promise.all([
      pool.query('SELECT COUNT(*) FROM tenants'),
      pool.query('SELECT COUNT(*) FROM platform_staff'),
      pool.query('SELECT COUNT(*) FROM mikrotik_devices'),
      pool.query('SELECT COUNT(*) FROM customers'),
      pool.query("SELECT COUNT(*) FROM sessions WHERE is_active = true"),
      pool.query("SELECT COUNT(*) FROM network_alerts WHERE is_acknowledged = false"),
      pool.query("SELECT COUNT(*) FROM support_tickets WHERE status = 'open'")
    ]);

    res.json({
      tenants: parseInt(tenantCount.rows[0].count, 10),
      staff: parseInt(staffCount.rows[0].count, 10),
      devices: parseInt(deviceCount.rows[0].count, 10),
      customers: parseInt(customerCount.rows[0].count, 10),
      activeSessions: parseInt(activeSessionCount.rows[0].count, 10),
      unacknowledgedAlerts: parseInt(unacknowledgedAlerts.rows[0].count, 10),
      openTickets: parseInt(openTickets.rows[0].count, 10)
    });
  }));

  // --- Errors -----------------------------------------------------------------
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    const status = err && err.status ? err.status : 500;
    if (status >= 500) console.error('[platform-system]', err);
    res.status(status).json({ error: err && err.message ? err.message : 'Internal error' });
  });

  return router;
}

module.exports = { createPlatformSystemRouter };
