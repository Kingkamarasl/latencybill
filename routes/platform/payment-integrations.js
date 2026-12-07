/**
 * Central payment provider integrations for Platform Admin.
 *
 * Only platform staff with finance permissions can inspect or change these
 * settings. Tenant routes and tenant settings never receive provider secrets.
 */
const express = require('express');
const { createRateLimiter } = require('../../lib/enrollment-service');
const { PlatformPaymentIntegrations } = require('../../lib/platform-payment-integrations');

function registerPlatformPaymentIntegrationRoutes(router, { pool, auditService, guards }) {
  const { requireStaffSession, requirePerm } = guards;
  const service = new PlatformPaymentIntegrations(pool);
  const limiter = createRateLimiter({ windowMs: 60000, max: 30, message: 'Too many payment integration requests — slow down' });
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  router.get('/integrations/payments', limiter, requireStaffSession, requirePerm('finance.view'), wrap(async (_req, res) => {
    res.json({ integrations: await service.list() });
  }));

  router.put('/integrations/payments/:provider', limiter, requireStaffSession, requirePerm('finance.gateway_keys'), wrap(async (req, res) => {
    if (req.body && req.body.enabled === true) {
      try { require.resolve('stripe'); }
      catch (_) {
        const err = new Error('Install and lock the Stripe Node SDK in the deployment before enabling Stripe');
        err.status = 503;
        throw err;
      }
    }
    const integration = await service.save(req.params.provider, req.body || {}, req.staff.id);
    if (auditService) {
      await auditService.log({
        actorId: req.staff.id,
        actorEmail: req.staff.email,
        action: 'payment_integration.updated',
        entityType: 'payment_integration',
        entityId: integration.id,
        after: {
          provider: integration.provider,
          enabled: integration.enabled,
          currency: integration.currency,
          secretKeyConfigured: integration.secretKeyConfigured,
          webhookSecretConfigured: integration.webhookSecretConfigured
        },
        ipAddress: req.ip,
        userAgent: req.get('User-Agent')
      });
    }
    res.json({ integration });
  }));

  router.post('/integrations/payments/:provider/disable', limiter, requireStaffSession, requirePerm('finance.gateway_keys'), wrap(async (req, res) => {
    const integration = await service.disable(req.params.provider, req.staff.id);
    if (!integration) return res.status(404).json({ error: 'Payment integration not found' });
    if (auditService) {
      await auditService.log({
        actorId: req.staff.id,
        actorEmail: req.staff.email,
        action: 'payment_integration.disabled',
        entityType: 'payment_integration',
        entityId: integration.id,
        after: { provider: integration.provider, enabled: false },
        ipAddress: req.ip,
        userAgent: req.get('User-Agent')
      });
    }
    res.json({ integration });
  }));

  return router;
}

module.exports = { registerPlatformPaymentIntegrationRoutes };
