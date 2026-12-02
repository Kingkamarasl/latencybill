/**
 * Auth V2 Service — platform shell step 1
 * ---------------------------------------
 * Email-keyed tenant accounts (users table) with httpOnly cookie sessions,
 * CSRF double-submit, TOTP MFA, email/phone verification, password reset,
 * brute-force lockout and team invites. Completely separate from the legacy
 * username-keyed admins/Bearer flow, which keeps working untouched.
 *
 * Realm separation: v2 dashboard JWTs carry audience 'netbill-tenant-v2';
 * platform staff tokens (step 3) use a different secret + 'netbill-platform'
 * audience. verifyTenantV2Token()/verifyPlatformToken() below are the ONLY
 * verifiers that accept an audience, so tokens can never cross realms.
 *
 * Pure helpers (hashing, TOTP, tokens, cookies, policy checks) are exported
 * separately so they can be unit-tested without a database.
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { encryptSecret, decryptSecret } = require('./crypto-service');

// ---------------------------------------------------------------------------
// Constants & config
// ---------------------------------------------------------------------------
const SESSION_COOKIE = 'nb_session';
const CSRF_COOKIE = 'nb_csrf';
const CSRF_HEADER = 'x-csrf-token';
const TENANT_AUD = 'netbill-tenant-v2';
const PLATFORM_AUD = 'netbill-platform';
const MFA_TICKET_AUD = 'netbill-mfa';

const BCRYPT_ROUNDS = 12;
// Deterministic dummy so login timing doesn't reveal whether an email exists.
const DUMMY_HASH = bcrypt.hashSync('netbill-timing-equalizer', BCRYPT_ROUNDS);

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com', 'guerrillamail.com', 'tempmail.com', 'temp-mail.org',
  '10minutemail.com', 'yopmail.com', 'throwawaymail.com', 'trashmail.com',
  'getnada.com', 'dispostable.com', 'maildrop.cc', 'sharklasers.com'
]);

const COMMON_PASSWORDS = new Set([
  'password', 'password1', 'password123', '12345678', '123456789', '1234567890',
  'qwerty123', 'letmein1', 'welcome1', 'admin1234', 'changeme1', 'netbill123'
]);

const USER_ROLES = ['owner', 'technician', 'accountant', 'support'];
// Maps spec roles to the effective role strings the EXISTING route guards
// (requireRole/requireStaff in server.js) understand.
const DASHBOARD_ROLE_MAP = {
  owner: 'admin',
  technician: 'operator',
  accountant: 'accountant',
  support: 'support'
};

function cfg(env = process.env) {
  return {
    brandName: env.BRAND_NAME || 'NetBill',
    baseUrl: (env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, ''),
    appUrl: env.APP_URL || env.BASE_URL || 'http://localhost:3000',
    jwtSecret: env.JWT_SECRET || 'change-me-in-production',
    jwtExpiresIn: env.JWT_EXPIRES_IN || '24h',
    platformJwtSecret: env.PLATFORM_JWT_SECRET || null,
    sessionTtlDays: parseInt(env.SESSION_TTL_DAYS, 10) || 7,
    verifyEmailTtlHours: parseInt(env.VERIFY_EMAIL_TTL_HOURS, 10) || 24,
    resetTokenTtlMinutes: parseInt(env.RESET_TOKEN_TTL_MINUTES, 10) || 30,
    phoneCodeTtlMinutes: parseInt(env.PHONE_CODE_TTL_MINUTES, 10) || 10,
    inviteTtlDays: parseInt(env.INVITE_TTL_DAYS, 10) || 7,
    trialDays: parseInt(env.TRIAL_DAYS, 10) || 14,
    maxFailedLogins: parseInt(env.MAX_FAILED_LOGINS, 10) || 10,
    lockMinutes: parseInt(env.LOCK_MINUTES, 10) || 15,
    hcaptchaSecret: env.HCAPTCHA_SECRET || null,
    cookieSecure: env.NODE_ENV === 'production' || env.COOKIE_SECURE === 'true',
    allowedOrigins: (env.ALLOWED_ORIGINS || '')
      .split(',').map((s) => s.trim()).filter(Boolean)
  };
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-testable)
// ---------------------------------------------------------------------------
function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function hashPassword(password) {
  return bcrypt.hashSync(String(password), BCRYPT_ROUNDS);
}

function verifyPassword(password, hash) {
  try {
    return bcrypt.compareSync(String(password), String(hash));
  } catch (_) {
    return false;
  }
}

/** min 10 chars, letters + digits, not a common password. */
function validatePassword(password) {
  const p = String(password || '');
  if (p.length < 10) return 'Password must be at least 10 characters';
  if (p.length > 128) return 'Password must be at most 128 characters';
  if (!/[A-Za-z]/.test(p)) return 'Password must contain a letter';
  if (!/[0-9]/.test(p)) return 'Password must contain a digit';
  if (COMMON_PASSWORDS.has(p.toLowerCase())) return 'Password is too common';
  return null;
}

function isDisposableEmail(email) {
  const domain = String(email || '').split('@')[1];
  if (!domain) return true;
  if (DISPOSABLE_DOMAINS.has(domain.toLowerCase())) return true;
  const extra = (process.env.DISPOSABLE_EMAIL_DOMAINS || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return extra.includes(domain.toLowerCase());
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(email));
}

// --- TOTP (RFC 6238, SHA-1, 6 digits, 30s step) ------------------------------
const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/=+$/, '').replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32 character');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

function totpAt(secretB32, timeMs, { period = 30, digits = 6 } = {}) {
  const counter = Math.floor(timeMs / 1000 / period);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secretB32)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(code % 10 ** digits).padStart(digits, '0');
}

/** Accepts the current code plus one 30s step of clock drift either way. */
function verifyTotp(secretB32, code, { timeMs = Date.now(), window = 1 } = {}) {
  const target = String(code || '').trim();
  if (!/^\d{6}$/.test(target)) return false;
  for (let i = -window; i <= window; i++) {
    if (safeEqual(totpAt(secretB32, timeMs + i * 30000), target)) return true;
  }
  return false;
}

function otpauthUri({ secret, email, issuer }) {
  // Google Authenticator convention: "Issuer:account" with an unencoded colon.
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  return `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}

// --- Cookies & CSRF ----------------------------------------------------------
function parseCookies(req) {
  const header = req.headers && req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function buildCookie(name, value, { maxAgeDays, secure, httpOnly = true, path = '/' }) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  if (maxAgeDays !== undefined && maxAgeDays !== null) {
    parts.push(`Max-Age=${Math.round(maxAgeDays * 86400)}`);
  }
  return parts.join('; ');
}

function sessionCookies({ sessionToken, csrfToken, maxAgeDays, secure }) {
  return [
    buildCookie(SESSION_COOKIE, sessionToken, { maxAgeDays, secure }),
    // CSRF cookie is readable by JS on purpose (double-submit pattern).
    buildCookie(CSRF_COOKIE, csrfToken, { maxAgeDays, secure, httpOnly: false })
  ];
}

function clearSessionCookies({ secure }) {
  return [
    buildCookie(SESSION_COOKIE, '', { maxAgeDays: 0, secure }),
    buildCookie(CSRF_COOKIE, '', { maxAgeDays: 0, secure, httpOnly: false })
  ];
}

function csrfOk(req) {
  const cookies = parseCookies(req);
  const cookieVal = cookies[CSRF_COOKIE];
  const headerVal = req.headers[CSRF_HEADER];
  return Boolean(cookieVal && headerVal && safeEqual(cookieVal, headerVal));
}

// --- Realm-scoped JWT verifiers ------------------------------------------------
function signTenantV2Token(user, config) {
  return jwt.sign(
    {
      id: user.id,
      username: user.email,
      role: DASHBOARD_ROLE_MAP[user.role] || 'support',
      actorType: 'user',
      tenant_id: user.tenant_id
    },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn, audience: TENANT_AUD }
  );
}

function verifyTenantV2Token(token, config) {
  return jwt.verify(token, config.jwtSecret, { audience: TENANT_AUD });
}

/** Short-lived ticket bridging password-check -> TOTP-check during login. */
function signMfaTicket(userId, config) {
  return jwt.sign({ uid: userId, purpose: 'mfa-login' }, config.jwtSecret,
    { expiresIn: '5m', audience: MFA_TICKET_AUD });
}

function verifyMfaTicket(ticket, config) {
  const claims = jwt.verify(ticket, config.jwtSecret, { audience: MFA_TICKET_AUD });
  if (claims.purpose !== 'mfa-login') throw new Error('Bad ticket purpose');
  return claims;
}

/**
 * Platform realm uses a DIFFERENT secret (derived from JWT_SECRET when
 * PLATFORM_JWT_SECRET is unset, so realms never share key material).
 */
function platformSecret(config) {
  if (config.platformJwtSecret) return config.platformJwtSecret;
  return crypto.createHash('sha256').update(`${config.jwtSecret}|netbill-platform-realm`).digest('hex');
}

function verifyPlatformToken(token, config) {
  return jwt.verify(token, platformSecret(config), { audience: PLATFORM_AUD });
}

// --- hCaptcha (optional) --------------------------------------------------------
async function verifyCaptcha(token, ip, config) {
  if (!config.hcaptchaSecret) return true; // not configured -> skip
  if (!token) return false;
  try {
    const body = new URLSearchParams({ secret: config.hcaptchaSecret, response: String(token) });
    if (ip) body.set('remoteip', ip);
    const res = await fetch('https://api.hcaptcha.com/siteverify', { method: 'POST', body });
    const data = await res.json();
    return data.success === true;
  } catch (_) {
    return false; // fail closed when the captcha service is unreachable
  }
}

// --- Misc ------------------------------------------------------------------------
function slugify(name) {
  return String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'isp';
}

function clientIp(req) {
  const fwd = req.headers && req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.ip || (req.socket && req.socket.remoteAddress) || null;
}

// ---------------------------------------------------------------------------
// Service (database-backed flows)
// ---------------------------------------------------------------------------
class AuthServiceV2 {
  constructor({ pool, notifier, config, audit }) {
    this.pool = pool;
    this.notifier = notifier;
    this.config = config || cfg();
    this.audit = audit || null; // optional (actorType, actorId, action, entityType, entityId, tenantId, req)
  }

  async _log(action, entityType, entityId, tenantId, actorId, req, extra = {}) {
    if (!this.audit) return;
    try {
      await this.audit('user', actorId || null, action, entityType, entityId, tenantId, req, extra);
    } catch (_) { /* audit must never break auth flows */ }
  }

  // --- signup -------------------------------------------------------------
  async signup({ businessName, email, fullName, password, phone, country, captchaToken, req }) {
    const config = this.config;
    email = normalizeEmail(email);

    if (!businessName || String(businessName).trim().length < 2) throw httpError(400, 'Business name is required');
    if (!isValidEmail(email)) throw httpError(400, 'A valid email is required');
    if (isDisposableEmail(email)) throw httpError(400, 'Disposable email addresses are not allowed');
    const pwErr = validatePassword(password);
    if (pwErr) throw httpError(400, pwErr);
    if (!(await verifyCaptcha(captchaToken, req && clientIp(req), config))) {
      throw httpError(400, 'Captcha verification failed');
    }

    const existing = await this.pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existing.rows.length > 0) throw httpError(409, 'An account with this email already exists');

    // Unique subdomain from the business name.
    const base = slugify(businessName);
    let subdomain = base;
    for (let i = 0; i < 10; i++) {
      const clash = await this.pool.query('SELECT id FROM tenants WHERE subdomain = $1', [subdomain]);
      if (clash.rows.length === 0) break;
      subdomain = `${base}-${crypto.randomInt(1000, 9999)}`;
    }

    const trialEnds = new Date(Date.now() + config.trialDays * 86400000);
    const tenantRes = await this.pool.query(
      `INSERT INTO tenants (name, subdomain, brand_name, contact_email, contact_phone, trial_ends_at, subscription_status)
       VALUES ($1, $2, $1, $3, $4, $5, 'trialing')
       RETURNING *`,
      [String(businessName).trim(), subdomain, email, phone || null, trialEnds]
    );
    const tenant = tenantRes.rows[0];

    const userRes = await this.pool.query(
      `INSERT INTO users (tenant_id, email, full_name, password_hash, role, status, phone)
       VALUES ($1, $2, $3, $4, 'owner', 'pending_verification', $5)
       RETURNING *`,
      [tenant.id, email, String(fullName || businessName).trim(), hashPassword(password), phone || null]
    );
    const user = userRes.rows[0];

    const token = await this._issueToken(user.id, 'email_verify', config.verifyEmailTtlHours * 3600 * 1000);
    await this._sendVerificationEmail(user, token, country);
    await this._log('signup', 'tenant', tenant.id, tenant.id, user.id, req);
    return { userId: user.id, tenantId: tenant.id, subdomain, verificationSent: true };
  }

  async _sendVerificationEmail(user, token, country) {
    const verifyUrl = `${this.config.appUrl}/verify-email?token=${token}`;
    await this.notifier.sendEmail({
      to: user.email,
      templateName: 'verify_email',
      tenantId: user.tenant_id,
      recipientId: user.id,
      vars: {
        brand_name: this.config.brandName,
        full_name: user.full_name,
        verify_url: verifyUrl,
        expires_hours: String(this.config.verifyEmailTtlHours),
        country: country || ''
      }
    });
  }

  async resendVerification(email, req) {
    const user = await this._userByEmail(normalizeEmail(email));
    if (user && user.status === 'pending_verification') {
      const token = await this._issueToken(user.id, 'email_verify', this.config.verifyEmailTtlHours * 3600 * 1000);
      await this._sendVerificationEmail(user, token);
    }
    return { sent: true }; // never reveal existence
  }

  async verifyEmail(rawToken, req) {
    const row = await this._consumeToken(rawToken, 'email_verify');
    await this.pool.query(
      `UPDATE users SET status = 'active', email_verified_at = NOW(), failed_login_count = 0, updated_at = NOW()
       WHERE id = $1 AND status = 'pending_verification' RETURNING *`,
      [row.user_id]
    );
    const userRes = await this.pool.query('SELECT u.*, t.name AS tenant_name FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.id = $1', [row.user_id]);
    const user = userRes.rows[0];
    await this._log('verify_email', 'user', user.id, user.tenant_id, user.id, req);
    try {
      await this.notifier.sendEmail({
        to: user.email,
        templateName: 'owner_welcome',
        tenantId: user.tenant_id,
        recipientId: user.id,
        vars: {
          brand_name: this.config.brandName,
          tenant_name: user.tenant_name,
          full_name: user.full_name,
          trial_days: String(this.config.trialDays),
          app_url: `${this.config.appUrl}/login`
        }
      });
    } catch (_) { /* welcome mail is best-effort */ }
    return { ok: true };
  }

  // --- login ----------------------------------------------------------------
  async login({ email, password, captchaToken, req }) {
    const config = this.config;
    const ip = req ? clientIp(req) : null;
    const ua = req ? (req.headers['user-agent'] || null) : null;

    if (!(await verifyCaptcha(captchaToken, ip, config))) throw httpError(400, 'Captcha verification failed');

    const user = await this._userByEmail(normalizeEmail(email));
    // Compare against a dummy hash when unknown so timing is uniform.
    const valid = verifyPassword(password, user ? user.password_hash : DUMMY_HASH);

    if (!user || !valid) {
      if (user) await this._registerFailedLogin(user);
      throw httpError(401, 'Invalid email or password');
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      throw httpError(423, `Account temporarily locked. Try again after ${new Date(user.locked_until).toISOString()}`);
    }
    if (user.status === 'suspended') throw httpError(403, 'Account suspended. Contact support.');
    if (user.status === 'pending_verification') {
      throw httpError(403, 'Email not verified yet. Check your inbox for the verification link.');
    }
    // Block before the MFA challenge so suspended tenants get a clear answer.
    await this._assertTenantActive(user.tenant_id);
    if (user.mfa_enabled) {
      return { mfaRequired: true, loginTicket: signMfaTicket(user.id, config) };
    }
    return this._completeLogin(user, ip, ua, req);
  }

  async completeMfaLogin({ loginTicket, code, req }) {
    const claims = verifyMfaTicket(loginTicket, this.config); // throws on bad/expired ticket
    const user = await this._userById(claims.uid);
    if (!user || user.status !== 'active') throw httpError(401, 'Invalid credentials');
    const secret = decryptSecret(user.mfa_secret_enc);
    if (!verifyTotp(secret, code)) {
      await this._registerFailedLogin(user);
      throw httpError(401, 'Invalid verification code');
    }
    return this._completeLogin(user, req ? clientIp(req) : null, req ? (req.headers['user-agent'] || null) : null, req);
  }

  async _completeLogin(user, ip, ua, req) {
    // Platform-side suspension (platform-admin stage 3) blocks NEW tenant
    // sessions. Data plane (RADIUS for the tenant's customers) is unaffected.
    await this._assertTenantActive(user.tenant_id);
    await this.pool.query(
      'UPDATE users SET failed_login_count = 0, locked_until = NULL, last_login_at = NOW() WHERE id = $1',
      [user.id]
    );
    const sessionToken = randomToken();
    const csrfToken = randomToken();
    const expiresAt = new Date(Date.now() + this.config.sessionTtlDays * 86400000);
    await this.pool.query(
      `INSERT INTO user_sessions (user_id, tenant_id, token_hash, user_agent, ip_address, expires_at, last_seen_at)
       VALUES ($1, $2, $3, $4, $5, $6, NOW())`,
      [user.id, user.tenant_id, hashToken(sessionToken), ua, ip, expiresAt]
    );
    await this._log('login', 'user', user.id, user.tenant_id, user.id, req);
    return {
      sessionToken,
      csrfToken,
      cookieMaxAgeDays: this.config.sessionTtlDays,
      // Bearer JWT compatible with the EXISTING dashboard guards (requireRole
      // etc.) so the React SPA works for v2 users without changes.
      token: signTenantV2Token(user, this.config),
      user: publicUser(user)
    };
  }

  async _registerFailedLogin(user) {
    const next = user.failed_login_count + 1;
    const lock = next >= this.config.maxFailedLogins
      ? new Date(Date.now() + this.config.lockMinutes * 60000)
      : null;
    await this.pool.query(
      'UPDATE users SET failed_login_count = $2, locked_until = COALESCE($3, locked_until), updated_at = NOW() WHERE id = $1',
      [user.id, next, lock]
    );
  }

  /** Throws 403 when the tenant was suspended/cancelled by platform staff. */
  async _assertTenantActive(tenantId) {
    if (!tenantId) return;
    const res = await this.pool.query(
      'SELECT is_active, subscription_status FROM tenants WHERE id = $1', [tenantId]);
    const t = res.rows[0];
    if (t && (t.is_active === false || t.subscription_status === 'suspended')) {
      throw httpError(403, 'Tenant account suspended. Contact support.');
    }
  }

  /** Resolve + validate a session cookie value; returns { user, sessionId }. */
  async userBySessionToken(sessionToken) {
    if (!sessionToken) return null;
    // Session columns are aliased so they don't collide with u.* in the row object.
    // The tenant join lets a platform-side suspension end existing sessions.
    const res = await this.pool.query(
      `SELECT s.id AS session_id, s.expires_at AS session_expires_at, u.*,
              t.is_active AS tenant_is_active, t.subscription_status AS tenant_subscription_status
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id
       JOIN tenants t ON t.id = u.tenant_id
       WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > NOW()`,
      [hashToken(sessionToken)]
    );
    const row = res.rows[0];
    if (!row || row.status !== 'active') return null;
    if (row.tenant_is_active === false || row.tenant_subscription_status === 'suspended') return null;
    return { user: row, sessionId: row.session_id };
  }

  async logout(sessionToken, req) {
    if (sessionToken) {
      await this.pool.query(
        'UPDATE user_sessions SET revoked_at = NOW() WHERE token_hash = $1',
        [hashToken(sessionToken)]
      );
    }
    return { ok: true };
  }

  async listSessions(user) {
    const res = await this.pool.query(
      `SELECT id, user_agent, ip_address, created_at, last_seen_at, expires_at
       FROM user_sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC`,
      [user.id]
    );
    return res.rows;
  }

  async revokeSession(user, sessionId) {
    const res = await this.pool.query(
      `UPDATE user_sessions SET revoked_at = NOW()
       WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id`,
      [sessionId, user.id]
    );
    if (res.rows.length === 0) throw httpError(404, 'Session not found');
    return { ok: true };
  }

  async revokeOtherSessions(user, currentSessionId) {
    await this.pool.query(
      'UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL',
      [user.id, currentSessionId]
    );
    return { ok: true };
  }

  // --- password reset ---------------------------------------------------------
  async forgotPassword(email, req) {
    const user = await this._userByEmail(normalizeEmail(email));
    if (user && user.status !== 'suspended') {
      const token = await this._issueToken(user.id, 'password_reset', this.config.resetTokenTtlMinutes * 60000);
      const resetUrl = `${this.config.appUrl}/reset-password?token=${token}`;
      await this.notifier.sendEmail({
        to: user.email,
        templateName: 'password_reset',
        tenantId: user.tenant_id,
        recipientId: user.id,
        vars: {
          brand_name: this.config.brandName,
          full_name: user.full_name,
          reset_url: resetUrl,
          expires_minutes: String(this.config.resetTokenTtlMinutes)
        }
      });
      await this._log('password_reset_requested', 'user', user.id, user.tenant_id, user.id, req);
    }
    return { sent: true }; // uniform response — never reveals account existence
  }

  async resetPassword(rawToken, newPassword, req) {
    const pwErr = validatePassword(newPassword);
    if (pwErr) throw httpError(400, pwErr);
    const row = await this._consumeToken(rawToken, 'password_reset');
    await this.pool.query(
      `UPDATE users SET password_hash = $2, failed_login_count = 0, locked_until = NULL, updated_at = NOW()
       WHERE id = $1`,
      [row.user_id, hashPassword(newPassword)]
    );
    // Password change invalidates all existing sessions.
    await this.pool.query('UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1', [row.user_id]);
    await this._log('password_reset', 'user', row.user_id, null, row.user_id, req);
    return { ok: true };
  }

  // --- phone verification -------------------------------------------------------
  async sendPhoneCode(user, phone, req) {
    if (!phone) throw httpError(400, 'Phone number is required');
    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    await this._issueToken(user.id, 'phone_verify', this.config.phoneCodeTtlMinutes * 60000, hashToken(code));
    await this.pool.query('UPDATE users SET phone = $2, updated_at = NOW() WHERE id = $1', [user.id, phone]);
    await this.notifier.sendSMS({
      to: phone,
      templateName: 'phone_verify',
      tenantId: user.tenant_id,
      vars: { brand_name: this.config.brandName, code, expires_minutes: String(this.config.phoneCodeTtlMinutes) }
    });
    return { sent: true };
  }

  async verifyPhoneCode(user, code, req) {
    const row = await this._findActiveToken(user.id, 'phone_verify');
    if (!row) throw httpError(400, 'No pending code. Request a new one.');
    if (row.attempts >= 5) {
      await this.pool.query('UPDATE auth_tokens SET used_at = NOW() WHERE id = $1', [row.id]);
      throw httpError(429, 'Too many attempts. Request a new code.');
    }
    if (row.token_hash !== hashToken(String(code || '').trim())) {
      await this.pool.query('UPDATE auth_tokens SET attempts = attempts + 1 WHERE id = $1', [row.id]);
      throw httpError(400, 'Invalid code');
    }
    await this.pool.query('UPDATE auth_tokens SET used_at = NOW() WHERE id = $1', [row.id]);
    await this.pool.query('UPDATE users SET phone_verified_at = NOW(), updated_at = NOW() WHERE id = $1', [user.id]);
    return { ok: true };
  }

  // --- MFA -------------------------------------------------------------------
  async mfaSetup(user) {
    const secret = generateTotpSecret();
    await this.pool.query('UPDATE users SET mfa_secret_enc = $2, updated_at = NOW() WHERE id = $1',
      [user.id, encryptSecret(secret)]);
    return {
      secret,
      otpauthUri: otpauthUri({ secret, email: user.email, issuer: this.config.brandName })
    };
  }

  async mfaEnable(user, code, req) {
    if (!user.mfa_secret_enc) throw httpError(400, 'Call MFA setup first');
    const secret = decryptSecret(user.mfa_secret_enc);
    if (!verifyTotp(secret, code)) throw httpError(400, 'Invalid verification code');
    await this.pool.query('UPDATE users SET mfa_enabled = true, updated_at = NOW() WHERE id = $1', [user.id]);
    await this._log('mfa_enabled', 'user', user.id, user.tenant_id, user.id, req);
    // New trusted factor: drop other sessions.
    await this.pool.query('UPDATE user_sessions SET revoked_at = NOW() WHERE user_id = $1', [user.id]);
    return { ok: true };
  }

  async mfaDisable(user, password, req) {
    if (!verifyPassword(password, user.password_hash)) throw httpError(403, 'Invalid password');
    await this.pool.query('UPDATE users SET mfa_enabled = false, mfa_secret_enc = NULL, updated_at = NOW() WHERE id = $1', [user.id]);
    await this._log('mfa_disabled', 'user', user.id, user.tenant_id, user.id, req);
    return { ok: true };
  }

  // --- team invites -------------------------------------------------------------
  async createInvite(inviter, { email, role }, req) {
    email = normalizeEmail(email);
    if (!USER_ROLES.includes(role)) throw httpError(400, `Role must be one of: ${USER_ROLES.join(', ')}`);
    if (role === 'owner') throw httpError(400, 'Cannot invite another owner');
    if (!isValidEmail(email)) throw httpError(400, 'A valid email is required');
    if (isDisposableEmail(email)) throw httpError(400, 'Disposable email addresses are not allowed');

    const existingUser = await this.pool.query('SELECT id FROM users WHERE email = $1', [email]);
    if (existingUser.rows.length > 0) throw httpError(409, 'That email already has an account');

    const token = randomToken();
    let res;
    try {
      res = await this.pool.query(
        `INSERT INTO team_invites (tenant_id, email, role, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, NOW() + ($6 || ' days')::interval)
         RETURNING *`,
        [inviter.tenant_id, email, role, hashToken(token), inviter.id, String(this.config.inviteTtlDays)]
      );
    } catch (err) {
      if (err.code === '23505') throw httpError(409, 'A pending invite for this email already exists');
      throw err;
    }
    const tenantRes = await this.pool.query('SELECT name FROM tenants WHERE id = $1', [inviter.tenant_id]);
    const inviteUrl = `${this.config.appUrl}/accept-invite?token=${token}`;
    await this.notifier.sendEmail({
      to: email,
      templateName: 'team_invite',
      tenantId: inviter.tenant_id,
      vars: {
        brand_name: this.config.brandName,
        tenant_name: tenantRes.rows[0] ? tenantRes.rows[0].name : '',
        inviter_name: inviter.full_name,
        role,
        invite_url: inviteUrl,
        expires_days: String(this.config.inviteTtlDays)
      }
    });
    await this._log('invite_created', 'team_invite', res.rows[0].id, inviter.tenant_id, inviter.id, req);
    return { inviteId: res.rows[0].id };
  }

  async listInvites(tenantId) {
    const res = await this.pool.query(
      `SELECT id, email, role, status, expires_at, created_at, accepted_at
       FROM team_invites WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [tenantId]
    );
    return res.rows;
  }

  async revokeInvite(inviter, inviteId, req) {
    const res = await this.pool.query(
      `UPDATE team_invites SET status = 'revoked'
       WHERE id = $1 AND tenant_id = $2 AND status = 'pending' RETURNING id`,
      [inviteId, inviter.tenant_id]
    );
    if (res.rows.length === 0) throw httpError(404, 'Pending invite not found');
    await this._log('invite_revoked', 'team_invite', inviteId, inviter.tenant_id, inviter.id, req);
    return { ok: true };
  }

  async inviteInfo(rawToken) {
    const res = await this.pool.query(
      `SELECT i.id, i.email, i.role, i.expires_at, t.name AS tenant_name
       FROM team_invites i JOIN tenants t ON t.id = i.tenant_id
       WHERE i.token_hash = $1 AND i.status = 'pending' AND i.expires_at > NOW()`,
      [hashToken(rawToken)]
    );
    const row = res.rows[0];
    if (!row) throw httpError(404, 'Invite not found or expired');
    return { email: row.email, role: row.role, tenantName: row.tenant_name };
  }

  async acceptInvite({ token, fullName, password, captchaToken, req }) {
    if (!(await verifyCaptcha(captchaToken, req && clientIp(req), this.config))) {
      throw httpError(400, 'Captcha verification failed');
    }
    const pwErr = validatePassword(password);
    if (pwErr) throw httpError(400, pwErr);
    if (!fullName || String(fullName).trim().length < 2) throw httpError(400, 'Full name is required');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `UPDATE team_invites SET status = 'accepted', accepted_at = NOW()
         WHERE token_hash = $1 AND status = 'pending' AND expires_at > NOW()
         RETURNING *`,
        [hashToken(token)]
      );
      const invite = res.rows[0];
      if (!invite) {
        await client.query('ROLLBACK');
        throw httpError(404, 'Invite not found, already used, or expired');
      }
      const userRes = await client.query(
        `INSERT INTO users (tenant_id, email, full_name, password_hash, role, status, email_verified_at, invite_id)
         VALUES ($1, $2, $3, $4, $5, 'active', NOW(), $6)
         RETURNING *`,
        [invite.tenant_id, invite.email, String(fullName).trim(), hashPassword(password), invite.role, invite.id]
      );
      await client.query('UPDATE team_invites SET accepted_user_id = $1 WHERE id = $2', [userRes.rows[0].id, invite.id]);
      await client.query('COMMIT');
      const user = userRes.rows[0];
      await this._log('invite_accepted', 'user', user.id, user.tenant_id, user.id, req);
      // Invitee's email is proven by possession of the invite link.
      return this._completeLogin(user, req ? clientIp(req) : null, req ? (req.headers['user-agent'] || null) : null, req);
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (err.code === '23505') throw httpError(409, 'An account with this email already exists');
      throw err;
    } finally {
      client.release();
    }
  }

  // --- token plumbing -----------------------------------------------------------
  /** Creates (replacing any active token for the same purpose) and returns the RAW token. */
  async _issueToken(userId, purpose, ttlMs, precomputedHash) {
    const raw = precomputedHash ? null : randomToken();
    const tokenHash = precomputedHash || hashToken(raw);
    // One active token per (user, purpose): expire the previous one first
    // (the partial unique index only covers used_at IS NULL).
    await this.pool.query(
      'UPDATE auth_tokens SET used_at = NOW() WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL',
      [userId, purpose]
    );
    await this.pool.query(
      `INSERT INTO auth_tokens (user_id, purpose, token_hash, expires_at)
       VALUES ($1, $2, $3, NOW() + ($4 || ' milliseconds')::interval)`,
      [userId, purpose, tokenHash, String(ttlMs)]
    );
    return raw || tokenHash; // phone codes return the hash path; caller already knows the code
  }

  async _findActiveToken(userId, purpose) {
    const res = await this.pool.query(
      `SELECT * FROM auth_tokens
       WHERE user_id = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > NOW()
       ORDER BY created_at DESC LIMIT 1`,
      [userId, purpose]
    );
    return res.rows[0] || null;
  }

  /** Validates + marks a raw link token used; throws 400 on any problem. */
  async _consumeToken(rawToken, purpose) {
    if (!rawToken) throw httpError(400, 'Token is required');
    const res = await this.pool.query(
      `UPDATE auth_tokens SET used_at = NOW()
       WHERE token_hash = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > NOW()
       RETURNING *`,
      [hashToken(rawToken), purpose]
    );
    const row = res.rows[0];
    if (!row) throw httpError(400, 'Token is invalid, already used, or expired');
    return row;
  }

  async _userByEmail(email) {
    const res = await this.pool.query('SELECT * FROM users WHERE email = $1', [email]);
    return res.rows[0] || null;
  }

  async _userById(id) {
    const res = await this.pool.query('SELECT * FROM users WHERE id = $1', [id]);
    return res.rows[0] || null;
  }
}

function publicUser(user) {
  return {
    id: user.id,
    tenant_id: user.tenant_id,
    email: user.email,
    full_name: user.full_name,
    role: user.role,
    status: user.status,
    phone: user.phone || null,
    email_verified: Boolean(user.email_verified_at),
    phone_verified: Boolean(user.phone_verified_at),
    mfa_enabled: Boolean(user.mfa_enabled)
  };
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

module.exports = {
  AuthServiceV2,
  cfg,
  publicUser,
  httpError,
  // constants
  SESSION_COOKIE, CSRF_COOKIE, CSRF_HEADER, TENANT_AUD, PLATFORM_AUD,
  USER_ROLES, DASHBOARD_ROLE_MAP,
  // pure helpers
  randomToken, hashToken, safeEqual,
  hashPassword, verifyPassword, validatePassword,
  isDisposableEmail, isValidEmail, normalizeEmail,
  generateTotpSecret, totpAt, verifyTotp, otpauthUri,
  base32Encode, base32Decode,
  parseCookies, buildCookie, sessionCookies, clearSessionCookies, csrfOk,
  signTenantV2Token, verifyTenantV2Token, signMfaTicket, verifyMfaTicket,
  platformSecret, verifyPlatformToken,
  verifyCaptcha, slugify, clientIp
};
