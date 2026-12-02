/**
 * Feature Flags
 * -------------
 * Tenant-scoped gradual rollout for the expansion features.
 * Resolution order: per-tenant row (tenant_id = X) wins; otherwise the
 * global default row (tenant_id IS NULL); otherwise false.
 *
 * Results are cached in memory for CACHE_TTL ms (flags change rarely;
 * PATCH /api/feature-flags/:flag invalidates the cache on this process).
 *
 * Usage in server.js:
 *   const featureFlags = new FeatureFlags(pool);
 *   app.get('/api/adoption/...', authenticateToken, featureFlags.require('router_adoption'), handler);
 */

class FeatureFlags {
  constructor(pool, { cacheTtlMs = 60000 } = {}) {
    this.pool = pool;
    this.cacheTtlMs = cacheTtlMs;
    this.cache = new Map(); // `${tenantId}:${flag}` -> { value, at }
  }

  async isEnabled(flag, tenantId) {
    const key = `${tenantId || 'global'}:${flag}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < this.cacheTtlMs) return hit.value;

    const result = await this.pool.query(
      `SELECT enabled FROM feature_flags
       WHERE flag = $1 AND (tenant_id = $2 OR tenant_id IS NULL)
       ORDER BY tenant_id NULLS LAST
       LIMIT 1`,
      [flag, tenantId || null]
    );
    const value = result.rows.length > 0 ? result.rows[0].enabled === true : false;
    this.cache.set(key, { value, at: Date.now() });
    return value;
  }

  /** All flags visible to a tenant, merged (tenant override > global). */
  async listForTenant(tenantId) {
    const result = await this.pool.query(
      `SELECT DISTINCT ON (flag) flag, enabled FROM feature_flags
       WHERE tenant_id = $1 OR tenant_id IS NULL
       ORDER BY flag, tenant_id NULLS LAST`,
      [tenantId || null]
    );
    const flags = {};
    for (const row of result.rows) flags[row.flag] = row.enabled === true;
    return flags;
  }

  /** Upsert the tenant-level override and invalidate the cache. */
  async setForTenant(flag, tenantId, enabled) {
    await this.pool.query(
      `INSERT INTO feature_flags (tenant_id, flag, enabled)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, flag) WHERE tenant_id IS NOT NULL
       DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = NOW()`,
      [tenantId, flag, Boolean(enabled)]
    );
    this.invalidate();
  }

  invalidate() {
    this.cache.clear();
  }

  /** Express middleware: 403 unless the flag is enabled for req.tenant. */
  require(flag) {
    return async (req, res, next) => {
      try {
        const tenantId = req.tenant ? req.tenant.id : null;
        const enabled = await this.isEnabled(flag, tenantId);
        if (!enabled) {
          return res.status(403).json({ error: `Feature '${flag}' is not enabled for this tenant` });
        }
        next();
      } catch (err) {
        console.error('❌ Feature flag check failed:', err.message);
        res.status(500).json({ error: 'Feature flag check failed' });
      }
    };
  }
}

module.exports = FeatureFlags;
