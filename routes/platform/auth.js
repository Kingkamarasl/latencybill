/**
 * Platform Admin routes — /api/platform/*  (stage 1: staff realm + RBAC)
 * -----------------------------------------------------------------------
 * Mounted from server.js WITHOUT touching existing routes. Fully separate
 * from the tenant realm:
 *  - own cookie names (nb_admin_session / nb_admin_csrf),
 *  - MFA is mandatory (password login yields a ticket; the session is only
 *    created after a valid TOTP code),
 *  - every route requires an admin session — tenant Bearer JWTs and tenant
 *    v2 cookies are meaningless here, and admin cookies are meaningless on
 *    tenant routes (proven by tests/platform-admin.smoke.js).
 *
 * Conventions (mirroring routes/auth-v2.js):
 *  - Mutations require the X-CSRF-Token header matching the nb_admin_csrf
 *    cookie (double-submit); pre-auth endpoints are rate-limited instead.
 *  - All errors are JSON { error } with proper status codes.
 *  - The whole surface is gated by the 'platform_admin' feature flag.
 *  - Sensitive routes check granular permissions via lib/rbac.js.
 */

const express = require('express');
const {
  adminSessionCookies, clearAdminCookies,
  httpError
} = require('../../lib/platform-auth');
const { createRateLimiter } = require('../../lib/enrollment-service');
const { makePlatformGuards } = require('./guards');
const { registerPlatformAuditRoutes } = require('./audit');
const { registerPlatformTenantRoutes } = require('./tenants');
const { registerPlatformAutomationRoutes } = require('./automation');
const { registerPlatformPaymentIntegrationRoutes } = require('./payment-integrations');

function createPlatformAdminRouter({ authService, rbac, featureFlags, config, pool = null, auditService = null, tenantsService = null }) {
  const router = express.Router();

  const loginLimiter = createRateLimiter({ windowMs: 900000, max: 20, message: 'Too many login attempts — try again later' });
  const mutationLimiter = createRateLimiter({ windowMs: 60000, max: 120, message: 'Too many requests — slow down' });

  // Dark-launch gate (global flag row; tenant resolution is irrelevant here).
  router.use(featureFlags.require('platform_admin'));

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  const guards = makePlatformGuards({ authService, rbac });
  const { requireStaffSession, requirePerm } = guards;

  function setCookies(res, result) {
    res.setHeader('Set-Cookie', adminSessionCookies({
      sessionToken: result.sessionToken,
      csrfToken: result.csrfToken,
      maxAgeDays: config.sessionTtlHours / 24,
      secure: config.cookieSecure
    }));
  }

  function clearCookies(res) {
    res.setHeader('Set-Cookie', clearAdminCookies({ secure: config.cookieSecure }));
  }

  // --- pre-auth (rate-limited) -------------------------------------------------
  router.post('/login', loginLimiter, wrap(async (req, res) => {
    const { email, password } = req.body || {};
    const result = await authService.login({ email, password, req });
    res.json(result); // { next: 'enroll'|'totp', ticket }
  }));

  router.post('/mfa/enroll', loginLimiter, wrap(async (req, res) => {
    const { ticket } = req.body || {};
    res.json(await authService.mfaEnroll({ ticket }));
  }));

  router.post('/login/complete', loginLimiter, wrap(async (req, res) => {
    const { ticket, code } = req.body || {};
    const result = await authService.loginComplete({ ticket, code, req });
    setCookies(res, result);
    res.json({ staff: result.staff, expiresAt: result.expiresAt, csrfToken: result.csrfToken });
  }));

  router.post('/logout', wrap(async (req, res) => {
    await authService.logout(req);
    clearCookies(res);
    res.json({ ok: true });
  }));

  // --- session ------------------------------------------------------------------
  router.get('/me', requireStaffSession, wrap(async (req, res) => {
    const [roles, permissions] = await Promise.all([
      rbac.rolesOf(req.staff.id),
      rbac.effectivePermissions(req.staff.id)
    ]);
    res.json({
      staff: {
        id: req.staff.id, email: req.staff.email, full_name: req.staff.full_name,
        status: req.staff.status, mfa_enabled: Boolean(req.staff.mfa_enabled_at),
        last_login_at: req.staff.last_login_at
      },
      roles,
      permissions: [...permissions].sort(),
      sessionExpiresAt: req.staffSessionExpiresAt || undefined
    });
  }));

  router.get('/sessions', requireStaffSession, wrap(async (req, res) => {
    res.json({ sessions: await authService.listSessions(req.staff.id) });
  }));

  router.post('/sessions/revoke', requireStaffSession, wrap(async (req, res) => {
    const { sessionId, all } = req.body || {};
    if (all) return res.json(await authService.revokeAllSessions(req.staff.id));
    if (!sessionId) throw httpError(400, 'sessionId or all:true is required');
    res.json(await authService.revokeSession(req.staff.id, sessionId));
  }));

  // --- staff management -----------------------------------------------------------
  router.get('/staff', requireStaffSession, requirePerm('staff.view'), wrap(async (req, res) => {
    res.json({ staff: await authService.listStaff() });
  }));

  router.post('/staff', mutationLimiter, requireStaffSession, requirePerm('staff.manage'), wrap(async (req, res) => {
    const { email, fullName, password, roleIds, ipAllowlist } = req.body || {};
    const staff = await authService.createStaff({
      email, fullName, password, roleIds, ipAllowlist,
      actorStaffId: req.staff.id, req
    });
    res.status(201).json({ staff });
  }));

  router.patch('/staff/:id', mutationLimiter, requireStaffSession, requirePerm('staff.manage'), wrap(async (req, res) => {
    const { fullName, status, ipAllowlist, roleIds, reason } = req.body || {};
    const staff = await authService.updateStaff({
      staffId: req.params.id, actorStaffId: req.staff.id,
      fullName, status, ipAllowlist, roleIds, reason, req
    });
    if (roleIds !== undefined) rbac.invalidate(req.params.id);
    res.json({ staff });
  }));

  router.post('/staff/:id/password', mutationLimiter, requireStaffSession, requirePerm('staff.manage'), wrap(async (req, res) => {
    const { newPassword, reason } = req.body || {};
    res.json(await authService.changePassword({
      staffId: req.params.id, newPassword, actorStaffId: req.staff.id, reason, req
    }));
  }));

  // --- roles & permissions ----------------------------------------------------------
  router.get('/permissions', requireStaffSession, requirePerm('staff.view'), wrap(async (req, res) => {
    res.json({ permissions: await rbac.listPermissions() });
  }));

  router.get('/roles', requireStaffSession, requirePerm('staff.view'), wrap(async (req, res) => {
    res.json({ roles: await rbac.listRoles() });
  }));

  router.post('/roles', mutationLimiter, requireStaffSession, requirePerm('roles.manage'), wrap(async (req, res) => {
    const { name, description, permissionIds } = req.body || {};
    res.status(201).json({ role: await rbac.createRole({ name, description, permissionIds }) });
  }));

  router.patch('/roles/:id', mutationLimiter, requireStaffSession, requirePerm('roles.manage'), wrap(async (req, res) => {
    const { name, description, permissionIds } = req.body || {};
    res.json({ role: await rbac.updateRole(req.params.id, { name, description, permissionIds }) });
  }));

  router.delete('/roles/:id', mutationLimiter, requireStaffSession, requirePerm('roles.manage'), wrap(async (req, res) => {
    res.json(await rbac.deleteRole(req.params.id));
  }));

  router.post('/staff/:id/roles', mutationLimiter, requireStaffSession, requirePerm('roles.manage'), wrap(async (req, res) => {
    const { roleIds } = req.body || {};
    if (!Array.isArray(roleIds)) throw httpError(400, 'roleIds must be an array');
    res.json(await rbac.assignRoles(req.params.id, roleIds, req.staff.id));
  }));

  // --- Central payment integrations: platform-owned credentials/config ----------------
  if (pool) registerPlatformPaymentIntegrationRoutes(router, { pool, auditService, guards });

  // --- audit trail (stage 2): /audit, /audit/export, /audit/verify --------------------
  if (auditService) {
    registerPlatformAuditRoutes(router, { auditService, guards });
  }

  // --- automation operations console (stage 4): read-only job observability -----------
  if (pool) registerPlatformAutomationRoutes(router, { pool, auditService, guards });

  // --- tenant management (stage 3): list, Tenant 360, actions, impersonation -----------
  if (tenantsService) {
    registerPlatformTenantRoutes(router, { tenantsService, guards, featureFlags });
  }

  // --- errors -------------------------------------------------------------------------
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    const status = err && err.status ? err.status : 500;
    if (status >= 500) console.error('[platform-admin]', err);
    res.status(status).json({ error: err && err.message ? err.message : 'Internal error' });
  });

  return router;
}

module.exports = { createPlatformAdminRouter };
