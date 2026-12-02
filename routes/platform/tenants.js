/**
 * Platform tenant routes (stage 3), registered on the /api/platform router:
 *   GET    /tenants                          tenants.view
 *   GET    /tenants/:id                      tenants.view   (Tenant 360)
 *   POST   /tenants/:id/suspend              tenants.suspend
 *   POST   /tenants/:id/reactivate           tenants.suspend
 *   POST   /tenants/:id/extend-trial         tenants.manage
 *   PATCH  /tenants/:id/subscription         tenants.override_limits
 *   POST   /tenants/:id/delete               tenants.delete   (typed confirmation)
 *   POST   /tenants/:id/export               tenants.export_data
 *   POST   /tenants/:id/impersonate          tenants.impersonate + 'impersonation' flag
 *   GET    /impersonation/grants             tenants.impersonate
 *   POST   /impersonation/grants/:gid/revoke tenants.impersonate
 *
 * Every mutation requires a reason (>=5 chars, validated in the service),
 * which lands in the hash-chained platform audit log with before/after state.
 */
const { createRateLimiter } = require('../../lib/enrollment-service');

function registerPlatformTenantRoutes(router, { tenantsService, guards, featureFlags }) {
  const { requireStaffSession, requirePerm } = guards;
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const actionLimiter = createRateLimiter({ windowMs: 60000, max: 60, message: 'Too many tenant actions — slow down' });

  router.get('/tenants', requireStaffSession, requirePerm('tenants.view'), wrap(async (req, res) => {
    const { search, status, limit, offset } = req.query;
    res.json(await tenantsService.list({ search, status, limit, offset }));
  }));

  router.get('/tenants/:id', requireStaffSession, requirePerm('tenants.view'), wrap(async (req, res) => {
    res.json(await tenantsService.get360(req.params.id));
  }));

  router.post('/tenants/:id/suspend', actionLimiter, requireStaffSession, requirePerm('tenants.suspend'), wrap(async (req, res) => {
    const { reason } = req.body || {};
    res.json(await tenantsService.suspend({ tenantId: req.params.id, staff: req.staff, reason, req }));
  }));

  router.post('/tenants/:id/reactivate', actionLimiter, requireStaffSession, requirePerm('tenants.suspend'), wrap(async (req, res) => {
    const { reason } = req.body || {};
    res.json(await tenantsService.reactivate({ tenantId: req.params.id, staff: req.staff, reason, req }));
  }));

  router.post('/tenants/:id/extend-trial', actionLimiter, requireStaffSession, requirePerm('tenants.manage'), wrap(async (req, res) => {
    const { days, reason } = req.body || {};
    res.json(await tenantsService.extendTrial({ tenantId: req.params.id, staff: req.staff, days, reason, req }));
  }));

  router.patch('/tenants/:id/subscription', actionLimiter, requireStaffSession, requirePerm('tenants.override_limits'), wrap(async (req, res) => {
    const { planTier, maxRouters, maxCustomers, subscriptionEndsAt, reason } = req.body || {};
    res.json(await tenantsService.updateSubscription({
      tenantId: req.params.id, staff: req.staff,
      planTier, maxRouters, maxCustomers, subscriptionEndsAt, reason, req
    }));
  }));

  router.post('/tenants/:id/delete', actionLimiter, requireStaffSession, requirePerm('tenants.delete'), wrap(async (req, res) => {
    const { confirm, reason } = req.body || {};
    res.json(await tenantsService.softDelete({ tenantId: req.params.id, staff: req.staff, confirm, reason, req }));
  }));

  router.post('/tenants/:id/export', actionLimiter, requireStaffSession, requirePerm('tenants.export_data'), wrap(async (req, res) => {
    const { reason } = req.body || {};
    const bundle = await tenantsService.exportData({ tenantId: req.params.id, staff: req.staff, reason, req });
    res.setHeader('Content-Disposition', `attachment; filename="tenant-${req.params.id}-export.json"`);
    res.json(bundle);
  }));

  // Impersonation is additionally gated by its own feature flag.
  router.post('/tenants/:id/impersonate', actionLimiter, featureFlags.require('impersonation'),
    requireStaffSession, requirePerm('tenants.impersonate'), wrap(async (req, res) => {
      const { reason, ttlMinutes } = req.body || {};
      res.json(await tenantsService.startImpersonation({
        tenantId: req.params.id, staff: req.staff, reason, ttlMinutes, req
      }));
    }));

  router.get('/impersonation/grants', requireStaffSession, requirePerm('tenants.impersonate'), wrap(async (req, res) => {
    res.json({ grants: await tenantsService.listImpersonationGrants({ tenantId: req.query.tenantId || null }) });
  }));

  router.post('/impersonation/grants/:gid/revoke', actionLimiter, requireStaffSession, requirePerm('tenants.impersonate'), wrap(async (req, res) => {
    const { reason } = req.body || {};
    res.json(await tenantsService.revokeImpersonationGrant({ grantId: req.params.gid, staff: req.staff, reason, req }));
  }));
}

module.exports = { registerPlatformTenantRoutes };
