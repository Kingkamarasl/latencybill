/**
 * Auth V2 routes — /api/auth/v2/*
 * --------------------------------
 * Cookie-session auth for the platform shell (signup, login, MFA, resets,
 * sessions, invites). Mounted from server.js WITHOUT touching existing
 * routes; the legacy /api/auth/login Bearer flow is untouched.
 *
 * Conventions:
 *  - Mutating requests must carry the X-CSRF-Token header matching the
 *    nb_csrf cookie (double-submit) once a session exists; pre-auth
 *    endpoints (signup/login/reset) are protected by rate limiters instead.
 *  - All errors are JSON { error } with proper status codes.
 *  - The whole surface is gated by the 'tenant_signup' feature flag
 *    (global default row), so it is dark-launched until enabled.
 */

const express = require('express');
const {
  SESSION_COOKIE, CSRF_COOKIE, CSRF_HEADER,
  parseCookies, sessionCookies, clearSessionCookies, csrfOk,
  httpError, clientIp, verifyTenantV2Token
} = require('../lib/auth-v2');
const { createRateLimiter } = require('../lib/enrollment-service');

function createAuthV2Router({ authService, featureFlags, config }) {
  const router = express.Router();

  // Brute-force protection on credential endpoints (per IP).
  const signupLimiter = createRateLimiter({ windowMs: 3600000, max: 10, message: 'Too many signup attempts — try again later' });
  const loginLimiter = createRateLimiter({ windowMs: 900000, max: 20, message: 'Too many login attempts — try again later' });
  const tokenLimiter = createRateLimiter({ windowMs: 900000, max: 10, message: 'Too many requests — try again later' });

  // Gate the whole surface behind the feature flag (uses the default tenant
  // resolution from tenant-middleware; global flag row applies).
  router.use(featureFlags.require('tenant_signup'));

  function setCookies(res, result) {
    const cookies = sessionCookies({
      sessionToken: result.sessionToken,
      csrfToken: result.csrfToken,
      maxAgeDays: result.cookieMaxAgeDays,
      secure: config.cookieSecure
    });
    res.setHeader('Set-Cookie', cookies);
  }

  function clearCookies(res) {
    res.setHeader('Set-Cookie', clearSessionCookies({ secure: config.cookieSecure }));
  }

  /** Cookie-session auth middleware; attaches req.v2user / req.v2session. */
  async function requireSession(req, res, next) {
    try {
      const cookies = parseCookies(req);
      const auth = await authService.userBySessionToken(cookies[SESSION_COOKIE]);
      if (!auth) return res.status(401).json({ error: 'Not authenticated' });
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && !csrfOk(req)) {
        return res.status(403).json({ error: 'CSRF token missing or invalid' });
      }
      req.v2user = auth.user;
      req.v2session = { id: auth.sessionId };
      // Also expose as req.user for the audit middleware's actor detection.
      req.user = req.user || {
        id: auth.user.id, username: auth.user.email,
        role: auth.user.role, actorType: 'user', tenant_id: auth.user.tenant_id
      };
      next();
    } catch (err) {
      next(err);
    }
  }

  /** Owner-only mutations (invites, MFA policy-sensitive ops stay per-route). */
  function requireRole(...roles) {
    return (req, res, next) => {
      if (!roles.includes(req.v2user.role)) return res.status(403).json({ error: 'Insufficient permissions' });
      next();
    };
  }

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // --- public (pre-auth) -----------------------------------------------------
  router.post('/signup', signupLimiter, wrap(async (req, res) => {
    const { businessName, email, fullName, password, phone, country, captchaToken } = req.body || {};
    const result = await authService.signup({ businessName, email, fullName, password, phone, country, captchaToken, req });
    res.status(201).json(result);
  }));

  router.post('/resend-verification', tokenLimiter, wrap(async (req, res) => {
    res.json(await authService.resendVerification((req.body || {}).email, req));
  }));

  router.post('/verify-email', tokenLimiter, wrap(async (req, res) => {
    res.json(await authService.verifyEmail((req.body || {}).token, req));
  }));

  router.post('/login', loginLimiter, wrap(async (req, res) => {
    const { email, password, captchaToken } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: 'Email and password are required' });
    const result = await authService.login({ email, password, captchaToken, req });
    if (result.mfaRequired) return res.json({ mfaRequired: true, loginTicket: result.loginTicket });
    setCookies(res, result);
    res.json({ token: result.token, user: result.user, csrfToken: result.csrfToken });
  }));

  router.post('/login/mfa', loginLimiter, wrap(async (req, res) => {
    const { loginTicket, code } = req.body || {};
    if (!loginTicket || !code) return res.status(400).json({ error: 'loginTicket and code are required' });
    const result = await authService.completeMfaLogin({ loginTicket, code, req });
    setCookies(res, result);
    res.json({ token: result.token, user: result.user, csrfToken: result.csrfToken });
  }));

  router.post('/logout', wrap(async (req, res) => {
    const cookies = parseCookies(req);
    await authService.logout(cookies[SESSION_COOKIE], req);
    clearCookies(res);
    res.json({ ok: true });
  }));

  router.post('/forgot-password', tokenLimiter, wrap(async (req, res) => {
    res.json(await authService.forgotPassword((req.body || {}).email, req));
  }));

  router.post('/reset-password', tokenLimiter, wrap(async (req, res) => {
    const { token, password } = req.body || {};
    res.json(await authService.resetPassword(token, password, req));
  }));

  // --- invites (accept is pre-auth; info is public-by-token) ------------------
  router.get('/invites/info', wrap(async (req, res) => {
    res.json(await authService.inviteInfo(req.query.token));
  }));

  router.post('/invites/accept', signupLimiter, wrap(async (req, res) => {
    const { token, fullName, password, captchaToken } = req.body || {};
    const result = await authService.acceptInvite({ token, fullName, password, captchaToken, req });
    setCookies(res, result);
    res.json({ token: result.token, user: result.user, csrfToken: result.csrfToken });
  }));

  // --- authenticated ----------------------------------------------------------
  router.get('/me', requireSession, wrap(async (req, res) => {
    const tenantRes = await authService.pool.query('SELECT id, name, subdomain, trial_ends_at, subscription_status FROM tenants WHERE id = $1', [req.v2user.tenant_id]);
    // Fresh Bearer token for the dashboard SPA on every /me call (short-lived
    // page loads keep it valid; the cookie session remains the source of truth).
    const { signTenantV2Token, publicUser } = require('../lib/auth-v2');
    res.json({ user: publicUser(req.v2user), tenant: tenantRes.rows[0] || null, token: signTenantV2Token(req.v2user, config) });
  }));

  router.get('/sessions', requireSession, wrap(async (req, res) => {
    const sessions = await authService.listSessions(req.v2user);
    res.json({ sessions, currentSessionId: req.v2session.id });
  }));

  router.delete('/sessions/:id', requireSession, wrap(async (req, res) => {
    res.json(await authService.revokeSession(req.v2user, req.params.id));
  }));

  router.post('/sessions/revoke-others', requireSession, wrap(async (req, res) => {
    res.json(await authService.revokeOtherSessions(req.v2user, req.v2session.id));
  }));

  router.post('/phone/send-code', requireSession, tokenLimiter, wrap(async (req, res) => {
    res.json(await authService.sendPhoneCode(req.v2user, (req.body || {}).phone, req));
  }));

  router.post('/phone/verify-code', requireSession, tokenLimiter, wrap(async (req, res) => {
    res.json(await authService.verifyPhoneCode(req.v2user, (req.body || {}).code, req));
  }));

  router.post('/mfa/setup', requireSession, wrap(async (req, res) => {
    res.json(await authService.mfaSetup(req.v2user));
  }));

  router.post('/mfa/enable', requireSession, wrap(async (req, res) => {
    res.json(await authService.mfaEnable(req.v2user, (req.body || {}).code, req));
  }));

  router.post('/mfa/disable', requireSession, wrap(async (req, res) => {
    res.json(await authService.mfaDisable(req.v2user, (req.body || {}).password, req));
  }));

  router.get('/invites', requireSession, requireRole('owner'), wrap(async (req, res) => {
    res.json({ invites: await authService.listInvites(req.v2user.tenant_id) });
  }));

  router.post('/invites', requireSession, requireRole('owner'), wrap(async (req, res) => {
    const { email, role } = req.body || {};
    res.status(201).json(await authService.createInvite(req.v2user, { email, role }, req));
  }));

  router.post('/invites/:id/revoke', requireSession, requireRole('owner'), wrap(async (req, res) => {
    res.json(await authService.revokeInvite(req.v2user, req.params.id, req));
  }));

  // --- Bearer-token introspection for the SPA (audience-checked) ---------------
  // Lets the existing dashboard verify v2-issued tokens without cookies.
  router.get('/token-check', wrap(async (req, res) => {
    const header = req.headers['authorization'] || '';
    const token = header.split(' ')[1];
    try {
      const claims = verifyTenantV2Token(token, config);
      res.json({ valid: true, claims: { id: claims.id, role: claims.role, tenant_id: claims.tenant_id } });
    } catch (_) {
      res.status(401).json({ valid: false });
    }
  }));

  // JSON error handler for this router (maps httpError statuses).
  router.use((err, req, res, _next) => {
    if (err && err.status) return res.status(err.status).json({ error: err.message });
    if (err && err.name === 'JsonWebTokenError') return res.status(401).json({ error: 'Invalid token' });
    if (err && err.name === 'TokenExpiredError') return res.status(401).json({ error: 'Token expired' });
    console.error('❌ auth-v2 error:', err);
    res.status(500).json({ error: 'Internal error' });
  });

  return router;
}

module.exports = { createAuthV2Router };
