/**
 * Platform audit trail routes (stage 2), registered on the /api/platform
 * router by createPlatformAdminRouter:
 *   GET /audit         — search (audit.view)
 *   GET /audit/export  — CSV download (audit.export)
 *   GET /audit/verify  — recompute the hash chain (audit.view)
 */

function registerPlatformAuditRoutes(router, { auditService, guards }) {
  const { requireStaffSession, requirePerm } = guards;
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  function filtersFromQuery(q) {
    return {
      action: q.action || null,
      actorId: q.actorId || null,
      entityType: q.entityType || null,
      entityId: q.entityId || null,
      tenantId: q.tenantId || null,
      from: q.from || null,
      to: q.to || null,
      beforeId: q.cursor || null,
      limit: q.limit ? parseInt(q.limit, 10) : 100
    };
  }

  router.get('/audit', requireStaffSession, requirePerm('audit.view'), wrap(async (req, res) => {
    res.json(await auditService.search(filtersFromQuery(req.query)));
  }));

  router.get('/audit/export', requireStaffSession, requirePerm('audit.export'), wrap(async (req, res) => {
    const csv = await auditService.exportCsv(filtersFromQuery(req.query));
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="platform-audit-${stamp}.csv"`);
    res.send(csv);
  }));

  router.get('/audit/verify', requireStaffSession, requirePerm('audit.view'), wrap(async (req, res) => {
    res.json(await auditService.verifyChain());
  }));
}

module.exports = { registerPlatformAuditRoutes };
