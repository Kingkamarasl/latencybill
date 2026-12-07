const assert = require('node:assert/strict');
const express = require('express');
const { registerPlatformPaymentIntegrationRoutes } = require('../routes/platform/payment-integrations');
const { PlatformPaymentIntegrations } = require('../lib/platform-payment-integrations');

const previousKey = process.env.CREDS_ENC_KEY;
process.env.CREDS_ENC_KEY = 'a'.repeat(64);

function makePool() {
  const rows = new Map();
  return {
    rows,
    async query(sql, params = []) {
      if (sql.includes('SELECT * FROM platform_payment_integrations')) {
        return { rows: rows.has(params[0]) ? [{ ...rows.get(params[0]) }] : [] };
      }
      if (sql.includes('SELECT id, provider, enabled, currency')) {
        return { rows: [...rows.values()].map((r) => ({ ...r, secret_key_hint: null })) };
      }
      if (sql.includes('INSERT INTO platform_payment_integrations')) {
        const [provider, enabled, currency, secretKey, webhookSecret, actor] = params;
        const existing = rows.get(provider);
        const row = {
          id: existing ? existing.id : 'integration-1',
          provider, enabled, currency,
          secret_key_enc: secretKey, webhook_secret_enc: webhookSecret,
          created_by: existing ? existing.created_by : actor,
          updated_by: actor,
          created_at: existing ? existing.created_at : new Date(),
          updated_at: new Date()
        };
        rows.set(provider, row);
        return { rows: [{ ...row }] };
      }
      if (sql.includes('UPDATE platform_payment_integrations')) {
        const [provider, actor] = params;
        const row = rows.get(provider);
        if (!row) return { rows: [] };
        row.enabled = false;
        row.updated_by = actor;
        return { rows: [{ ...row }] };
      }
      throw new Error('Unexpected SQL: ' + sql);
    }
  };
}

(async () => {
  const pool = makePool();
  const service = new PlatformPaymentIntegrations(pool);

  delete process.env.CREDS_ENC_KEY;
  await assert.rejects(
    () => service.save('stripe', { secretKey: 'sk_test_123', webhookSecret: 'whsec_123', enabled: true }, 'staff-1'),
    /CREDS_ENC_KEY must be configured/
  );
  process.env.CREDS_ENC_KEY = 'a'.repeat(64);
  // A 64-character encryption key is required; use valid test secrets below.
  const saved = await service.save('stripe', {
    secretKey: 'sk_test_example_123456789',
    webhookSecret: 'whsec_example_123456789',
    currency: 'usd',
    enabled: true
  }, 'staff-1');
  assert.equal(saved.provider, 'stripe');
  assert.equal(saved.enabled, true);
  assert.equal(saved.currency, 'USD');
  assert.equal(saved.secretKeyConfigured, true);
  assert.equal(saved.webhookSecretConfigured, true);
  assert.equal(JSON.stringify(saved).includes('sk_test_example'), false);
  assert.equal(JSON.stringify(saved).includes('whsec_example'), false);

  const runtime = await service.runtimeConfig('stripe');
  assert.equal(runtime.secretKey, 'sk_test_example_123456789');
  assert.equal(runtime.webhookSecret, 'whsec_example_123456789');

  const changed = await service.save('stripe', { currency: 'EUR' }, 'staff-2');
  assert.equal(changed.enabled, true);
  assert.equal(changed.currency, 'EUR');
  assert.equal((await service.runtimeConfig('stripe')).secretKey, 'sk_test_example_123456789');

  await assert.rejects(() => service.save('stripe', { currency: 'US' }, 'staff-1'), /three-letter/);
  await assert.rejects(() => service.save('stripe', { enabled: 'yes' }, 'staff-1'), /boolean/);
  await assert.rejects(() => service.save('not-real', {}, 'staff-1'), /Unsupported/);

  const disabled = await service.disable('stripe', 'staff-1');
  assert.equal(disabled.enabled, false);
  assert.equal(await service.runtimeConfig('stripe'), null);
  assert.equal((await service.list()).length, 1);

  // Platform endpoints require distinct read and credential-management permissions.
  let permissions = new Set();
  const guardedRouter = express.Router();
  const guards = {
    requireStaffSession: (req, _res, next) => { req.staff = { id: 'staff-1', email: 'owner@example.test' }; next(); },
    requirePerm: (permission) => (req, res, next) => permissions.has(permission)
      ? next()
      : res.status(403).json({ error: 'Missing required permission' })
  };
  const guardedPool = { async query() { throw new Error('database must not be reached when permission is missing'); } };
  registerPlatformPaymentIntegrationRoutes(guardedRouter, { pool: guardedPool, auditService: null, guards });
  async function invoke(method, routePath) {
    const layer = guardedRouter.stack.find((item) => item.route && item.route.path === routePath && item.route.methods[method.toLowerCase()]);
    assert.ok(layer);
    const stack = layer.route.stack;
    const req = { method, params: { provider: 'stripe' }, query: {}, body: {}, headers: {}, ip: '127.0.0.1' };
    let index = 0;
    return new Promise((resolve, reject) => {
      const res = {
        statusCode: 200, body: null,
        status(code) { this.statusCode = code; return this; },
        json(body) { this.body = body; resolve(this); return this; }
      };
      const next = (err) => {
        if (err) return reject(err);
        const handler = stack[index++];
        if (!handler) return resolve(res);
        try {
          const value = handler.handle(req, res, next);
          if (value && typeof value.then === 'function') value.catch(reject);
        } catch (err) { reject(err); }
      };
      next();
    });
  }
  const readDenied = await invoke('GET', '/integrations/payments');
  assert.equal(readDenied.statusCode, 403);
  permissions.add('finance.view');
  const writeDenied = await invoke('PUT', '/integrations/payments/:provider');
  assert.equal(writeDenied.statusCode, 403);

  if (previousKey === undefined) delete process.env.CREDS_ENC_KEY;
  else process.env.CREDS_ENC_KEY = previousKey;

  console.log('platform-payment-integrations: all checks passed');
})().catch((err) => {
  if (previousKey === undefined) delete process.env.CREDS_ENC_KEY;
  else process.env.CREDS_ENC_KEY = previousKey;
  console.error(err);
  process.exit(1);
});
