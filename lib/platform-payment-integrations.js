/**
 * Platform-owned payment integration configuration.
 *
 * Provider secrets are encrypted before persistence and are never returned
 * from list/get operations. CREDS_ENC_KEY must be configured; this service
 * deliberately refuses plaintext fallback for payment credentials.
 */
const { encryptSecret, decryptSecret, isEncrypted } = require('./crypto-service');

const SUPPORTED_PROVIDERS = new Set(['stripe']);

function normalizeProvider(provider) {
  const value = String(provider || '').trim().toLowerCase();
  if (!SUPPORTED_PROVIDERS.has(value)) {
    const err = new Error('Unsupported payment provider');
    err.status = 400;
    throw err;
  }
  return value;
}

function maskSecret(value) {
  if (!value) return null;
  const raw = String(value);
  return raw.length <= 8 ? '••••••••' : `${raw.slice(0, 4)}••••${raw.slice(-4)}`;
}

function publicIntegration(row) {
  if (!row) return null;
  return {
    id: row.id,
    provider: row.provider,
    enabled: Boolean(row.enabled),
    currency: row.currency,
    secretKeyConfigured: Boolean(row.secret_key_enc),
    webhookSecretConfigured: Boolean(row.webhook_secret_enc),
    secretKeyHint: row.secret_key_hint || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

class PlatformPaymentIntegrations {
  constructor(pool) {
    this.pool = pool;
  }

  _encrypt(value, field) {
    if (value === undefined || value === null || value === '') return null;
    const encrypted = encryptSecret(String(value).trim());
    if (!isEncrypted(encrypted)) {
      const err = new Error('CREDS_ENC_KEY must be configured before saving payment credentials');
      err.status = 503;
      throw err;
    }
    return encrypted;
  }

  async list() {
    const result = await this.pool.query(`
      SELECT id, provider, enabled, currency,
             secret_key_enc, webhook_secret_enc,
             CASE WHEN secret_key_enc IS NULL THEN NULL
                  ELSE right(secret_key_enc, 0) END AS secret_key_hint,
             created_at, updated_at
      FROM platform_payment_integrations
      ORDER BY provider
    `);
    return result.rows.map(publicIntegration);
  }

  async get(provider) {
    const normalized = normalizeProvider(provider);
    const result = await this.pool.query(
      'SELECT * FROM platform_payment_integrations WHERE provider = $1',
      [normalized]
    );
    return result.rows[0] || null;
  }

  async runtimeConfig(provider) {
    const row = await this.get(provider);
    if (!row || !row.enabled) return null;
    return {
      provider: row.provider,
      currency: row.currency,
      secretKey: decryptSecret(row.secret_key_enc),
      webhookSecret: decryptSecret(row.webhook_secret_enc),
      updatedAt: row.updated_at
    };
  }

  async save(provider, input, actorStaffId) {
    const normalized = normalizeProvider(provider);
    const body = input && typeof input === 'object' ? input : {};
    const currency = String(body.currency || 'USD').trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) {
      const err = new Error('currency must be a three-letter ISO currency code');
      err.status = 400;
      throw err;
    }
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
      const err = new Error('enabled must be a boolean');
      err.status = 400;
      throw err;
    }

    const existing = await this.get(normalized);
    const secretKey = body.secretKey === undefined || body.secretKey === ''
      ? (existing && existing.secret_key_enc)
      : this._encrypt(body.secretKey, 'secretKey');
    const webhookSecret = body.webhookSecret === undefined || body.webhookSecret === ''
      ? (existing && existing.webhook_secret_enc)
      : this._encrypt(body.webhookSecret, 'webhookSecret');
    const enabled = body.enabled === undefined ? Boolean(existing && existing.enabled) : body.enabled;

    if (enabled && (!secretKey || !webhookSecret)) {
      const err = new Error('Both provider secret key and webhook signing secret are required before enabling');
      err.status = 400;
      throw err;
    }
    if (enabled && (!isEncrypted(secretKey) || !isEncrypted(webhookSecret))) {
      const err = new Error('Payment credentials must be encrypted before enabling this provider');
      err.status = 503;
      throw err;
    }

    const result = await this.pool.query(`
      INSERT INTO platform_payment_integrations
        (provider, enabled, currency, secret_key_enc, webhook_secret_enc, created_by, updated_by)
      VALUES ($1, $2, $3, $4, $5, $6, $6)
      ON CONFLICT (provider) DO UPDATE SET
        enabled = EXCLUDED.enabled,
        currency = EXCLUDED.currency,
        secret_key_enc = EXCLUDED.secret_key_enc,
        webhook_secret_enc = EXCLUDED.webhook_secret_enc,
        updated_by = EXCLUDED.updated_by,
        updated_at = NOW()
      RETURNING id, provider, enabled, currency, secret_key_enc, webhook_secret_enc,
                created_at, updated_at
    `, [normalized, enabled, currency, secretKey, webhookSecret, actorStaffId || null]);
    return publicIntegration(result.rows[0]);
  }

  async disable(provider, actorStaffId) {
    const normalized = normalizeProvider(provider);
    const result = await this.pool.query(`
      UPDATE platform_payment_integrations
      SET enabled = FALSE, updated_by = $2, updated_at = NOW()
      WHERE provider = $1
      RETURNING id, provider, enabled, currency, secret_key_enc, webhook_secret_enc,
                created_at, updated_at
    `, [normalized, actorStaffId || null]);
    return result.rows[0] ? publicIntegration(result.rows[0]) : null;
  }
}

module.exports = { PlatformPaymentIntegrations, SUPPORTED_PROVIDERS, normalizeProvider, publicIntegration, maskSecret };
