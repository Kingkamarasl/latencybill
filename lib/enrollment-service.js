/**
 * Router Adoption — Enrollment Service
 * -------------------------------------
 * Single-use enrollment tokens for the two-stage router adoption flow:
 *   1. Admin creates an enrollment (wizard) → gets a bootstrap script with
 *      a token (TTL 30-60 min, default 45).
 *   2. Router pastes bootstrap → POSTs /api/enroll with token + WG public key
 *      → server creates a PENDING device with a unique RADIUS secret and a
 *      tunnel IP.
 *   3. Router downloads /api/enroll/script (tailored adopt.rsc), imports it.
 *   4. adopt.rsc calls /api/enroll/complete → enrollment completed.
 *
 * Security properties:
 *   - Only the sha256 hash of the token is stored; the plaintext exists only
 *     in the API response at creation/regeneration time.
 *   - Every token lookup atomically bumps `attempts`; exceeding the max
 *     revokes the enrollment (brute-force brake).
 *   - A token works only while status is pending/contacted and unexpired;
 *     completion/revocation/expiry kill it permanently.
 */

const crypto = require('crypto');

const DEFAULT_TTL_MINUTES = parseInt(process.env.ENROLL_TOKEN_TTL_MIN, 10) || 45;
const DEFAULT_MAX_ATTEMPTS = parseInt(process.env.ENROLL_MAX_ATTEMPTS, 10) || 5;

function generateToken() {
  return crypto.randomBytes(24).toString('base64url'); // 32 chars, URL-safe
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function generateRouterSecret() {
  return crypto.randomBytes(18).toString('base64url'); // per-router RADIUS secret
}

function generateApiPassword() {
  return crypto.randomBytes(12).toString('base64url'); // billing-api router user
}

/**
 * In-memory sliding-window rate limiter factory for public endpoints.
 * Single-process by design (matches this codebase); swap for Redis if the
 * API ever runs multi-instance.
 */
function createRateLimiter({ windowMs = 60000, max = 15, message = 'Too many attempts — try again later' } = {}) {
  const buckets = new Map();
  return function rateLimit(req, res, next) {
    const now = Date.now();
    const key = req.ip || 'unknown';
    let bucket = buckets.get(key);
    if (!bucket || now > bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count++;
    if (bucket.count > max) {
      return res.status(429).json({ error: message });
    }
    next();
  };
}

class EnrollmentService {
  constructor(pool) {
    this.pool = pool;
  }

  async create({ tenantId, createdBy, name, location, serviceType, wanInterface, lanInterfaces, routerosVersion, ttlMinutes }) {
    if (!name) throw Object.assign(new Error('Router name is required'), { code: 'bad_request' });
    if (!['hotspot', 'pppoe', 'both'].includes(serviceType || 'hotspot')) {
      throw Object.assign(new Error("serviceType must be 'hotspot', 'pppoe' or 'both'"), { code: 'bad_request' });
    }
    if (routerosVersion && routerosVersion !== 'v7') {
      throw Object.assign(new Error('RouterOS v6 adoption is not supported yet (deferred) — use v7'), { code: 'bad_request' });
    }

    const token = generateToken();
    const ttl = Math.min(Math.max(parseInt(ttlMinutes, 10) || DEFAULT_TTL_MINUTES, 5), 120);
    const expiresAt = new Date(Date.now() + ttl * 60000);

    const result = await this.pool.query(`
      INSERT INTO router_enrollments
        (tenant_id, token_hash, name, location, service_type, wan_interface, lan_interfaces, routeros_version, status, expires_at, created_by)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 'v7', 'pending', $8, $9)
      RETURNING *
    `, [tenantId, hashToken(token), name, location || null, serviceType || 'hotspot',
        wanInterface || null, JSON.stringify(lanInterfaces || []), expiresAt, createdBy || null]);

    return { enrollment: result.rows[0], token, ttlMinutes: ttl };
  }

  /**
   * Atomic token lookup + brute-force brake.
   * Returns the enrollment row; throws coded errors otherwise.
   */
  async consumeToken(token) {
    if (!token || typeof token !== 'string' || token.length < 16) {
      throw Object.assign(new Error('Invalid token'), { code: 'not_found' });
    }
    const result = await this.pool.query(`
      UPDATE router_enrollments
      SET attempts = attempts + 1
      WHERE token_hash = $1 AND status IN ('pending', 'contacted') AND expires_at > NOW()
      RETURNING *
    `, [hashToken(token)]);

    if (result.rows.length === 0) {
      // Distinguish why, without leaking token validity details to callers
      const info = await this.pool.query(
        'SELECT status, expires_at, attempts FROM router_enrollments WHERE token_hash = $1',
        [hashToken(token)]
      );
      if (info.rows.length === 0) throw Object.assign(new Error('Invalid token'), { code: 'not_found' });
      const row = info.rows[0];
      if (row.status === 'completed') throw Object.assign(new Error('Enrollment already completed'), { code: 'completed' });
      if (row.status === 'revoked') throw Object.assign(new Error('Enrollment revoked'), { code: 'revoked' });
      if (row.status === 'expired' || new Date(row.expires_at) <= new Date()) {
        throw Object.assign(new Error('Enrollment token expired'), { code: 'expired' });
      }
      throw Object.assign(new Error('Invalid token'), { code: 'not_found' });
    }

    const enrollment = result.rows[0];
    if (enrollment.attempts > DEFAULT_MAX_ATTEMPTS) {
      await this.pool.query(
        "UPDATE router_enrollments SET status = 'revoked' WHERE id = $1", [enrollment.id]
      );
      throw Object.assign(new Error('Too many token attempts — enrollment revoked'), { code: 'too_many_attempts' });
    }
    return enrollment;
  }

  async markContacted(enrollmentId, deviceId) {
    await this.pool.query(`
      UPDATE router_enrollments
      SET status = CASE WHEN status = 'pending' THEN 'contacted' ELSE status END,
          used_at = COALESCE(used_at, NOW()),
          device_id = COALESCE($2, device_id)
      WHERE id = $1
    `, [enrollmentId, deviceId]);
  }

  async markCompleted(enrollmentId) {
    const result = await this.pool.query(`
      UPDATE router_enrollments
      SET status = 'completed', completed_at = NOW()
      WHERE id = $1 AND status IN ('pending', 'contacted')
      RETURNING *
    `, [enrollmentId]);
    return result.rows[0] || null;
  }

  async revoke(enrollmentId, tenantId) {
    const result = await this.pool.query(`
      UPDATE router_enrollments SET status = 'revoked'
      WHERE id = $1 AND tenant_id = $2 AND status IN ('pending', 'contacted')
      RETURNING *
    `, [enrollmentId, tenantId]);
    return result.rows[0] || null;
  }

  /** Rotate the token: old one dies immediately, new TTL starts. */
  async regenerateToken(enrollmentId, tenantId, ttlMinutes) {
    const token = generateToken();
    const ttl = Math.min(Math.max(parseInt(ttlMinutes, 10) || DEFAULT_TTL_MINUTES, 5), 120);
    const expiresAt = new Date(Date.now() + ttl * 60000);
    const result = await this.pool.query(`
      UPDATE router_enrollments
      SET token_hash = $3, attempts = 0, expires_at = $4, status = 'pending', used_at = NULL
      WHERE id = $1 AND tenant_id = $2 AND status IN ('pending', 'contacted', 'expired')
      RETURNING *
    `, [enrollmentId, tenantId, hashToken(token), expiresAt]);
    if (result.rows.length === 0) return null;
    return { enrollment: result.rows[0], token, ttlMinutes: ttl };
  }

  async list(tenantId) {
    const result = await this.pool.query(`
      SELECT e.id, e.name, e.location, e.service_type, e.routeros_version, e.status,
             e.expires_at, e.used_at, e.completed_at, e.created_at, e.device_id,
             d.name AS device_name, d.adoption_state, d.last_seen AS device_last_seen
      FROM router_enrollments e
      LEFT JOIN mikrotik_devices d ON d.id = e.device_id
      WHERE e.tenant_id = $1
      ORDER BY e.created_at DESC
      LIMIT 200
    `, [tenantId]);
    return result.rows;
  }

  async get(enrollmentId, tenantId) {
    const result = await this.pool.query(`
      SELECT e.*, d.name AS device_name, d.status AS device_status, d.last_seen AS device_last_seen,
             d.wg_tunnel_ip, d.adoption_state
      FROM router_enrollments e
      LEFT JOIN mikrotik_devices d ON d.id = e.device_id
      WHERE e.id = $1 AND e.tenant_id = $2
    `, [enrollmentId, tenantId]);
    return result.rows[0] || null;
  }

  /** Housekeeping: mark overdue enrollments expired (called on list + by cron). */
  async expireStale() {
    const result = await this.pool.query(`
      UPDATE router_enrollments SET status = 'expired'
      WHERE status IN ('pending', 'contacted') AND expires_at <= NOW()
      RETURNING id
    `);
    return result.rowCount;
  }
}

module.exports = {
  EnrollmentService,
  generateToken,
  hashToken,
  generateRouterSecret,
  generateApiPassword,
  createRateLimiter,
  DEFAULT_TTL_MINUTES,
  DEFAULT_MAX_ATTEMPTS
};
