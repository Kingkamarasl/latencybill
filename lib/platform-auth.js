/**
 * Platform staff authentication — the platform-admin realm (stage 1).
 *
 * Separate realm from tenants by design:
 *   - own cookie names (nb_admin_session / nb_admin_csrf) so tenant and admin
 *     sessions can never be confused on the same host,
 *   - own session table (staff_sessions) with SHORT TTL (hours, not days),
 *   - MFA is mandatory: password login only yields a ticket; a session is
 *     created after a valid TOTP code (first login enrolls MFA),
 *   - JWT tickets are signed with the platform-realm secret and the
 *     'netbill-platform' audience (verifyPlatformToken rejects tenant tokens),
 *   - optional IP allowlists: global (PLATFORM_ADMIN_IP_ALLOWLIST env) and
 *     per-staff (platform_staff.ip_allowlist), enforced at login AND on
 *     every session resolution.
 *
 * Crypto/TOTP/cookie helpers are reused from lib/auth-v2 — nothing is
 * re-implemented here.
 */
const jwt = require('jsonwebtoken');
const {
  cfg, httpError, clientIp,
  hashPassword, verifyPassword, validatePassword,
  isValidEmail, normalizeEmail,
  generateTotpSecret, totpAt, verifyTotp, otpauthUri,
  randomToken, hashToken, safeEqual,
  parseCookies, buildCookie,
  platformSecret, verifyPlatformToken, PLATFORM_AUD
} = require('./auth-v2');

const ADMIN_SESSION_COOKIE = 'nb_admin_session';
const ADMIN_CSRF_COOKIE = 'nb_admin_csrf';
const ADMIN_CSRF_HEADER = 'x-csrf-token';
const STAFF_MFA_PURPOSE = 'staff-mfa';

function platformCfg(env = process.env) {
  const base = cfg(env);
  return {
    ...base,
    // Short sessions for the admin realm (hours, not days).
    sessionTtlHours: parseInt(env.PLATFORM_SESSION_TTL_HOURS, 10) || 8,
    maxFailedLogins: parseInt(env.PLATFORM_MAX_FAILED_LOGINS, 10) || 5,
    lockoutMinutes: parseInt(env.PLATFORM_LOCKOUT_MINUTES, 10) || 30,
    mfaIssuer: env.PLATFORM_MFA_ISSUER || `${base.brandName} Admin`,
    adminIpAllowlist: (env.PLATFORM_ADMIN_IP_ALLOWLIST || '')
      .split(',').map((s) => s.trim()).filter(Boolean)
  };
}

// --- Cookies (admin realm) -----------------------------------------------------
function adminSessionCookies({ sessionToken, csrfToken, maxAgeDays, secure }) {
  return [
    buildCookie(ADMIN_SESSION_COOKIE, sessionToken, { maxAgeDays, secure }),
    // CSRF cookie readable by JS on purpose (double-submit pattern).
    buildCookie(ADMIN_CSRF_COOKIE, csrfToken, { maxAgeDays, secure, httpOnly: false })
  ];
}

function clearAdminCookies({ secure }) {
  return [
    buildCookie(ADMIN_SESSION_COOKIE, '', { maxAgeDays: 0, secure }),
    buildCookie(ADMIN_CSRF_COOKIE, '', { maxAgeDays: 0, secure, httpOnly: false })
  ];
}

function adminCsrfOk(req) {
  const cookies = parseCookies(req);
  const cookieVal = cookies[ADMIN_CSRF_COOKIE];
  const headerVal = req.headers[ADMIN_CSRF_HEADER];
  return Boolean(cookieVal && headerVal && safeEqual(cookieVal, headerVal));
}

// --- IP allowlist (exact IP or IPv4 CIDR) ---------------------------------------
function normalizeIp(ip) {
  if (!ip) return null;
  const s = String(ip).trim();
  // IPv4-mapped IPv6
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  return mapped ? mapped[1] : s;
}

function ipMatches(cidrOrIp, ip) {
  const target = normalizeIp(ip);
  if (!target) return false;
  const entry = String(cidrOrIp).trim();
  if (!entry.includes('/')) return entry === target;
  const [net, bitsStr] = entry.split('/');
  const bits = parseInt(bitsStr, 10);
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(net) || !/^\d+\.\d+\.\d+\.\d+$/.test(target)) {
    return entry === target; // IPv6 CIDR not supported — exact match only
  }
  if (!(bits >= 0 && bits <= 32)) return false;
  const toInt = (v) => v.split('.').reduce((acc, o) => ((acc << 8) + (parseInt(o, 10) & 0xff)) >>> 0, 0) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return ((toInt(net) & mask) >>> 0) === ((toInt(target) & mask) >>> 0);
}

function ipAllowed(ip, allowlist) {
  if (!allowlist || allowlist.length === 0) return true;
  return allowlist.some((entry) => ipMatches(entry, ip));
}

// --- Staff MFA tickets (platform realm) -----------------------------------------
function signStaffMfaTicket(staffId, config) {
  return jwt.sign({ sid: staffId, purpose: STAFF_MFA_PURPOSE }, platformSecret(config),
    { expiresIn: '10m', audience: PLATFORM_AUD });
}

function verifyStaffMfaTicket(ticket, config) {
  const claims = verifyPlatformToken(ticket, config); // aud netbill-platform, platform secret
  if (claims.purpose !== STAFF_MFA_PURPOSE) throw new Error('Bad ticket purpose');
  return claims;
}

// --- Public shape ----------------------------------------------------------------
function publicStaff(staff) {
  if (!staff) return null;
  return {
    id: staff.id,
    email: staff.email,
    full_name: staff.full_name,
    status: staff.status,
    mfa_enabled: Boolean(staff.mfa_enabled_at),
    ip_allowlist: staff.ip_allowlist || null,
    last_login_at: staff.last_login_at || null,
    locked_until: staff.locked_until || null,
    created_at: staff.created_at || null
  };
}

const SENSITIVE_STAFF_FIELDS = ['password_hash', 'mfa_secret_enc'];
function stripSensitive(staff) {
  const out = { ...staff };
  for (const f of SENSITIVE_STAFF_FIELDS) delete out[f];
  return out;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------
class PlatformAuthService {
  constructor({ pool, config, audit = async () => {} }) {
    this.pool = pool;
    this.config = config || platformCfg();
    this.audit = audit;
  }

  async _audit(action, opts = {}) {
    try {
      await this.audit({
        action,
        actorId: opts.actorId || null,
        actorEmail: opts.actorEmail || null,
        entityType: opts.entityType || 'platform_staff',
        entityId: opts.entityId === undefined ? null : opts.entityId,
        reason: opts.reason || null,
        before: opts.before,
        after: opts.after,
        req: opts.req || null
      });
    } catch (_) { /* audit is best-effort here; the audit service itself is reliable */ }
  }

  // --- Staff management -----------------------------------------------------
  async createStaff({ email, fullName, password, roleIds = [], ipAllowlist = null, actorStaffId = null, req = null }) {
    if (!isValidEmail(email)) throw httpError(400, 'A valid email is required');
    if (!fullName || String(fullName).trim().length < 2) throw httpError(400, 'Full name is required');
    const pwErr = validatePassword(password);
    if (pwErr) throw httpError(400, pwErr);
    if (ipAllowlist && !Array.isArray(ipAllowlist)) throw httpError(400, 'ipAllowlist must be an array');

    const normEmail = normalizeEmail(email);
    const res = await this.pool.query(
      `INSERT INTO platform_staff (email, password_hash, full_name, status, ip_allowlist, created_by)
       VALUES ($1, $2, $3, 'active', $4, $5)
       RETURNING *`,
      [normEmail, hashPassword(password), String(fullName).trim(), ipAllowlist, actorStaffId]
    ).catch((err) => {
      if (err && err.code === '23505') throw httpError(409, 'A staff account with this email already exists');
      throw err;
    });
    const staff = res.rows[0];

    if (roleIds && roleIds.length > 0) {
      const known = await this.pool.query('SELECT id FROM staff_roles WHERE id = ANY($1::uuid[])', [roleIds]);
      if (known.rows.length !== new Set(roleIds).size) throw httpError(400, 'One or more roles do not exist');
      for (const rid of new Set(roleIds)) {
        await this.pool.query(
          'INSERT INTO staff_role_assignments (staff_id, role_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [staff.id, rid, actorStaffId]
        );
      }
    }

    await this._audit('platform_staff.create', {
      actorId: actorStaffId, entityId: staff.id, after: publicStaff(staff), req
    });
    return publicStaff(staff);
  }

  async listStaff() {
    const res = await this.pool.query(`
      SELECT st.id, st.email, st.full_name, st.status,
             st.mfa_enabled_at IS NOT NULL AS mfa_enabled,
             st.ip_allowlist, st.last_login_at, st.locked_until, st.created_at,
             COALESCE(json_agg(json_build_object('id', r.id, 'name', r.name))
                      FILTER (WHERE r.id IS NOT NULL), '[]') AS roles
      FROM platform_staff st
      LEFT JOIN staff_role_assignments a ON a.staff_id = st.id
      LEFT JOIN staff_roles r ON r.id = a.role_id
      GROUP BY st.id
      ORDER BY st.created_at
    `);
    return res.rows;
  }

  async updateStaff({ staffId, actorStaffId = null, fullName, status, ipAllowlist, roleIds, reason = null, req = null }) {
    const current = await this._getStaff(staffId);
    if (!current) throw httpError(404, 'Staff account not found');

    if (status !== undefined) {
      if (!['active', 'suspended'].includes(status)) throw httpError(400, "Status must be 'active' or 'suspended'");
      if (status !== 'active') {
        if (staffId === actorStaffId) throw httpError(400, 'You cannot suspend your own account');
        if (await this._isOwner(staffId)) {
          const others = await this.pool.query(`
            SELECT COUNT(*)::int AS n
            FROM platform_staff st
            JOIN staff_role_assignments a ON a.staff_id = st.id
            JOIN staff_roles r ON r.id = a.role_id
            WHERE r.name = 'owner' AND st.status = 'active' AND st.id <> $1
          `, [staffId]);
          if (others.rows[0].n === 0) throw httpError(400, 'Cannot suspend the last active owner');
        }
      }
    }
    if (ipAllowlist !== undefined && ipAllowlist !== null && !Array.isArray(ipAllowlist)) {
      throw httpError(400, 'ipAllowlist must be an array or null');
    }

    const sets = [];
    const params = [];
    if (fullName !== undefined) { params.push(String(fullName).trim()); sets.push(`full_name = $${params.length}`); }
    if (status !== undefined) { params.push(status); sets.push(`status = $${params.length}`); }
    if (ipAllowlist !== undefined) { params.push(ipAllowlist); sets.push(`ip_allowlist = $${params.length}`); }
    if (sets.length > 0) {
      params.push(staffId);
      await this.pool.query(
        `UPDATE platform_staff SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length}`,
        params
      );
    }

    if (status !== undefined && status !== 'active') {
      // A suspended staff member must not keep live sessions.
      await this.revokeAllSessions(staffId);
    }

    if (roleIds !== undefined) {
      const known = await this.pool.query('SELECT id FROM staff_roles WHERE id = ANY($1::uuid[])', [roleIds]);
      if (known.rows.length !== new Set(roleIds).size) throw httpError(400, 'One or more roles do not exist');
      await this.pool.query('DELETE FROM staff_role_assignments WHERE staff_id = $1', [staffId]);
      for (const rid of new Set(roleIds)) {
        await this.pool.query(
          'INSERT INTO staff_role_assignments (staff_id, role_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
          [staffId, rid, actorStaffId]
        );
      }
    }

    const updated = await this._getStaff(staffId);
    await this._audit('platform_staff.update', {
      actorId: actorStaffId, entityId: staffId, reason,
      before: publicStaff(current), after: publicStaff(updated), req
    });
    return publicStaff(updated);
  }

  async changePassword({ staffId, newPassword, actorStaffId = null, reason = null, req = null }) {
    const pwErr = validatePassword(newPassword);
    if (pwErr) throw httpError(400, pwErr);
    const staff = await this._getStaff(staffId);
    if (!staff) throw httpError(404, 'Staff account not found');
    await this.pool.query(
      'UPDATE platform_staff SET password_hash = $2, failed_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE id = $1',
      [staffId, hashPassword(newPassword)]
    );
    await this.revokeAllSessions(staffId);
    await this._audit('platform_staff.password_reset', { actorId: actorStaffId || staffId, entityId: staffId, reason, req });
    return { ok: true };
  }

  async _getStaff(staffId) {
    const res = await this.pool.query('SELECT * FROM platform_staff WHERE id = $1', [staffId]);
    return res.rows[0] || null;
  }

  async _isOwner(staffId) {
    const res = await this.pool.query(`
      SELECT 1
      FROM staff_role_assignments a
      JOIN staff_roles r ON r.id = a.role_id
      WHERE a.staff_id = $1 AND r.name = 'owner'
      LIMIT 1
    `, [staffId]);
    return res.rows.length > 0;
  }

  // --- Login (password -> MFA ticket -> session) ------------------------------
  async login({ email, password, req = null }) {
    if (!email || !password) throw httpError(400, 'Email and password are required');
    const ip = req ? clientIp(req) : null;

    if (!ipAllowed(ip, this.config.adminIpAllowlist)) {
      await this._audit('platform.login_ip_rejected', { req });
      throw httpError(403, 'Login not permitted from this network');
    }

    const res = await this.pool.query('SELECT * FROM platform_staff WHERE email = $1', [normalizeEmail(email)]);
    const staff = res.rows[0];
    if (!staff || !verifyPassword(password, staff.password_hash)) {
      if (staff) await this._recordFailedLogin(staff);
      await this._audit('platform.login_failed', { actorId: staff ? staff.id : null, actorEmail: staff ? staff.email : null, req });
      throw httpError(401, 'Invalid email or password');
    }
    if (staff.status !== 'active') throw httpError(403, 'Staff account is not active');
    if (staff.locked_until && new Date(staff.locked_until) > new Date()) {
      throw httpError(423, `Account temporarily locked. Try again after ${new Date(staff.locked_until).toISOString()}`);
    }
    if (!ipAllowed(ip, staff.ip_allowlist)) {
      await this._audit('platform.login_ip_rejected', { actorId: staff.id, actorEmail: staff.email, req });
      throw httpError(403, 'Login not permitted from this network for this account');
    }

    await this.pool.query(
      'UPDATE platform_staff SET failed_attempts = 0, locked_until = NULL, updated_at = NOW() WHERE id = $1',
      [staff.id]
    );
    const ticket = signStaffMfaTicket(staff.id, this.config);
    await this._audit('platform.login_mfa_challenge', { actorId: staff.id, actorEmail: staff.email, req });
    return {
      next: staff.mfa_enabled_at ? 'totp' : 'enroll',
      ticket
    };
  }

  async _recordFailedLogin(staff) {
    const attempts = (staff.failed_attempts || 0) + 1;
    const lock = attempts >= this.config.maxFailedLogins
      ? new Date(Date.now() + this.config.lockoutMinutes * 60000)
      : null;
    await this.pool.query(
      'UPDATE platform_staff SET failed_attempts = $2, locked_until = COALESCE($3, locked_until), updated_at = NOW() WHERE id = $1',
      [staff.id, attempts, lock]
    );
  }

  // --- MFA enrollment (first login) --------------------------------------------
  async mfaEnroll({ ticket }) {
    const claims = this._verifyTicket(ticket);
    const staff = await this._getStaff(claims.sid);
    if (!staff || staff.status !== 'active') throw httpError(403, 'Staff account is not active');
    if (staff.mfa_enabled_at) throw httpError(400, 'MFA is already enrolled');

    const secret = generateTotpSecret();
    await this.pool.query(
      'UPDATE platform_staff SET mfa_secret_enc = $2, updated_at = NOW() WHERE id = $1',
      [staff.id, secret]
    );
    return {
      secret,
      otpauthUri: otpauthUri({ secret, email: staff.email, issuer: this.config.mfaIssuer })
    };
  }

  // --- Login completion (TOTP -> short-lived session) -----------------------------
  async loginComplete({ ticket, code, req = null }) {
    if (!code) throw httpError(400, 'Verification code is required');
    const claims = this._verifyTicket(ticket);
    const staff = await this._getStaff(claims.sid);
    if (!staff || staff.status !== 'active') throw httpError(403, 'Staff account is not active');

    const ip = req ? clientIp(req) : null;
    if (!ipAllowed(ip, this.config.adminIpAllowlist) || !ipAllowed(ip, staff.ip_allowlist)) {
      await this._audit('platform.login_ip_rejected', { actorId: staff.id, actorEmail: staff.email, req });
      throw httpError(403, 'Login not permitted from this network');
    }

    if (!staff.mfa_secret_enc) throw httpError(400, 'Complete MFA enrollment first');
    if (!verifyTotp(staff.mfa_secret_enc, String(code).trim())) {
      await this._recordFailedLogin(staff);
      await this._audit('platform.login_mfa_failed', { actorId: staff.id, actorEmail: staff.email, req });
      throw httpError(401, 'Invalid verification code');
    }

    const firstEnroll = !staff.mfa_enabled_at;
    await this.pool.query(
      `UPDATE platform_staff
       SET failed_attempts = 0, locked_until = NULL,
           last_login_at = NOW(),
           mfa_enabled_at = COALESCE(mfa_enabled_at, NOW()),
           updated_at = NOW()
       WHERE id = $1`,
      [staff.id]
    );

    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const ttlHours = this.config.sessionTtlHours;
    const sess = await this.pool.query(
      `INSERT INTO staff_sessions (staff_id, token_hash, csrf_token_hash, ip_address, user_agent, expires_at)
       VALUES ($1, $2, $3, $4, $5, NOW() + ($6 * interval '1 hour'))
       RETURNING id, expires_at`,
      [staff.id, hashToken(sessionToken), hashToken(csrfToken), ip,
       req && req.headers ? (req.headers['user-agent'] || null) : null, ttlHours]
    );

    await this._audit(firstEnroll ? 'platform.mfa_enrolled' : 'platform.login', { actorId: staff.id, actorEmail: staff.email, entityId: sess.rows[0].id, entityType: 'staff_session', req });

    return {
      sessionToken,
      csrfToken,
      expiresAt: sess.rows[0].expires_at,
      staff: publicStaff({ ...staff, mfa_enabled_at: new Date() })
    };
  }

  // --- Session resolution ------------------------------------------------------
  async resolveStaffSession(req) {
    const cookies = parseCookies(req);
    const token = cookies[ADMIN_SESSION_COOKIE];
    if (!token) return null;

    const res = await this.pool.query(
      `SELECT s.id AS session_id, s.expires_at, st.*
       FROM staff_sessions s
       JOIN platform_staff st ON st.id = s.staff_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()
         AND st.status = 'active'`,
      [hashToken(token)]
    );
    const row = res.rows[0];
    if (!row) return null;

    const ip = clientIp(req);
    if (!ipAllowed(ip, this.config.adminIpAllowlist) || !ipAllowed(ip, row.ip_allowlist)) {
      await this._audit('platform.session_ip_rejected', { actorId: row.id, actorEmail: row.email, req });
      return null;
    }
    return {
      staff: stripSensitive(row),
      sessionId: row.session_id,
      expiresAt: row.expires_at
    };
  }

  async listSessions(staffId) {
    const res = await this.pool.query(
      `SELECT id, ip_address, user_agent, created_at, expires_at
       FROM staff_sessions
       WHERE staff_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC`,
      [staffId]
    );
    return res.rows;
  }

  async revokeSession(staffId, sessionId) {
    const res = await this.pool.query(
      'UPDATE staff_sessions SET revoked_at = NOW() WHERE id = $1 AND staff_id = $2 AND revoked_at IS NULL RETURNING id',
      [sessionId, staffId]
    );
    if (res.rows.length === 0) throw httpError(404, 'Session not found');
    return { ok: true };
  }

  async revokeAllSessions(staffId) {
    await this.pool.query(
      'UPDATE staff_sessions SET revoked_at = NOW() WHERE staff_id = $1 AND revoked_at IS NULL',
      [staffId]
    );
    return { ok: true };
  }

  async logout(req) {
    const session = await this.resolveStaffSession(req);
    if (session) {
      await this.revokeSession(session.staff.id, session.sessionId);
      await this._audit('platform.logout', { actorId: session.staff.id, actorEmail: session.staff.email, entityType: 'staff_session', entityId: session.sessionId, req });
    }
    return { ok: true };
  }

  _verifyTicket(ticket) {
    if (!ticket) throw httpError(400, 'Ticket is required');
    try {
      return verifyStaffMfaTicket(ticket, this.config);
    } catch (_) {
      throw httpError(401, 'Login challenge expired — start again');
    }
  }
}

module.exports = {
  PlatformAuthService,
  platformCfg,
  publicStaff,
  ipAllowed, ipMatches, normalizeIp,
  adminSessionCookies, clearAdminCookies, adminCsrfOk,
  signStaffMfaTicket, verifyStaffMfaTicket,
  ADMIN_SESSION_COOKIE, ADMIN_CSRF_COOKIE, ADMIN_CSRF_HEADER, STAFF_MFA_PURPOSE
};
