/**
 * Multi-Tenancy Middleware (Phase 3)
 * ----------------------------------
 * Resolves the tenant for each request and attaches it as req.tenant.
 * All subsequent queries should include WHERE tenant_id = $1.
 *
 * Resolution rules (header values are NEVER trusted from non-super-admins):
 *   1. Verified JWT with tenant_id  -> that tenant (must be active)
 *   2. Verified JWT super-admin (role 'admin', tenant_id null)
 *        -> X-Tenant-Id / X-Tenant-Subdomain header override, else default tenant
 *   3. No/invalid JWT (login, webhooks) -> default tenant (first active);
 *      protected routes still fail at authenticateToken.
 *
 * This middleware runs BEFORE route-level authenticateToken, so it verifies
 * the Authorization header itself (stateless jwt.verify) instead of relying
 * on req.user.
 */

const jwt = require('jsonwebtoken');

class TenantContext {
  constructor(pool, jwtSecret) {
    this.pool = pool;
    this.jwtSecret = jwtSecret;
  }

  _verifyToken(req) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];
    if (!token || !this.jwtSecret) return null;
    try {
      return jwt.verify(token, this.jwtSecret);
    } catch (_) {
      return null; // route-level authenticateToken will reject it
    }
  }

  async _byId(id) {
    const result = await this.pool.query(
      'SELECT * FROM tenants WHERE id = $1 AND is_active = true',
      [id]
    );
    return result.rows[0] || null;
  }

  async _bySubdomain(subdomain) {
    const result = await this.pool.query(
      'SELECT * FROM tenants WHERE subdomain = $1 AND is_active = true',
      [subdomain]
    );
    return result.rows[0] || null;
  }

  async _defaultTenant() {
    const result = await this.pool.query(
      'SELECT * FROM tenants WHERE is_active = true ORDER BY created_at ASC LIMIT 1'
    );
    return result.rows[0] || null;
  }

  /**
   * Resolve the tenant for the current request.
   * Returns a tenant row or null.
   */
  async resolve(req) {
    const claims = this._verifyToken(req);

    if (claims && claims.tenant_id) {
      // Normal users are locked to the tenant in their token; headers ignored.
      return this._byId(claims.tenant_id);
    }

    if (claims && claims.role === 'admin') {
      // Super-admin: explicit header override allowed
      const tenantIdHeader = req.headers['x-tenant-id'];
      if (tenantIdHeader) {
        const tenant = await this._byId(tenantIdHeader);
        if (tenant) return tenant;
      }
      const subdomainHeader = req.headers['x-tenant-subdomain'];
      if (subdomainHeader) {
        const tenant = await this._bySubdomain(subdomainHeader);
        if (tenant) return tenant;
      }
      return this._defaultTenant();
    }

    // Unauthenticated (login, webhooks) or token without tenant: default tenant
    return this._defaultTenant();
  }

  async middleware(req, res, next) {
    try {
      const tenant = await this.resolve(req);
      if (!tenant) {
        return res.status(400).json({ error: 'No active tenant found' });
      }
      req.tenant = tenant;
      next();
    } catch (err) {
      console.error('❌ Tenant middleware error:', err.message);
      res.status(500).json({ error: 'Tenant resolution failed' });
    }
  }
}

module.exports = { TenantContext };
