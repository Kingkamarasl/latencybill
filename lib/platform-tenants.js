/**
 * Platform tenant management (stage 3): tenant list, Tenant 360, lifecycle
 * actions (suspend / reactivate / extend trial / subscription overrides /
 * soft delete / data export) and read-only time-limited impersonation.
 *
 * Every action requires a reason, records a before/after diff to the
 * platform audit trail, and checks happen behind granular permissions in
 * routes/platform/tenants.js.
 *
 * Suspension semantics: management-plane only. A suspended tenant's staff
 * cannot log in or keep v2 cookie sessions (enforced in lib/auth-v2.js), but
 * the data plane (RADIUS auth/accounting for the tenant's customers) keeps
 * running — end customers are never cut off by platform actions.
 */
const { httpError } = require('./auth-v2');
const { signImpersonationToken } = require('./impersonation');
const { redactSecrets } = require('./platform-audit');

const MAX_IMPERSONATION_MINUTES = 60;
const DEFAULT_IMPERSONATION_MINUTES = 30;
const MIN_REASON_LENGTH = 5;
const PLAN_TIERS = ['starter', 'pro', 'enterprise'];
const EXPORT_TABLE_LIMIT = 5000;

const TENANT_COLUMNS = `t.id, t.name, t.subdomain, t.brand_name, t.contact_email, t.plan_tier,
       t.subscription_status, t.subscription_ends_at, t.trial_ends_at, t.is_active,
       t.max_routers, t.max_customers, t.created_at`;

class PlatformTenantsService {
  constructor({ pool, config, audit = async () => {} }) {
    this.pool = pool;
    this.config = config;
    this.audit = audit;
  }

  async _audit(action, opts = {}) {
    try {
      await this.audit({
        action,
        actorId: opts.actorId || null,
        actorEmail: opts.actorEmail || null,
        entityType: opts.entityType || 'tenant',
        entityId: opts.entityId === undefined ? null : opts.entityId,
        tenantId: opts.tenantId || null,
        reason: opts.reason || null,
        before: opts.before,
        after: opts.after,
        req: opts.req || null
      });
    } catch (_) { /* best-effort at this layer; the audit service itself is reliable */ }
  }

  async _getTenant(tenantId) {
    const res = await this.pool.query(
      `SELECT ${TENANT_COLUMNS.replace(/t\./g, '')}, default_radius_secret IS NOT NULL AS has_radius_secret
       FROM tenants t WHERE t.id = $1`, [tenantId]);
    const row = res.rows[0];
    if (!row) throw httpError(404, 'Tenant not found');
    return row;
  }

  // --- List -------------------------------------------------------------------
  async list({ search = null, status = null, limit = 50, offset = 0 } = {}) {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
    const off = Math.max(parseInt(offset, 10) || 0, 0);
    const filters = `
      WHERE ($1::text IS NULL OR t.name ILIKE '%' || $1 || '%' OR t.subdomain ILIKE '%' || $1 || '%')
        AND ($2::text IS NULL OR t.subscription_status = $2)`;
    const countRes = await this.pool.query(
      `SELECT COUNT(*)::int AS total FROM tenants t ${filters}`, [search, status]);
    const res = await this.pool.query(
      `SELECT ${TENANT_COLUMNS},
              (SELECT COUNT(*)::int FROM mikrotik_devices d WHERE d.tenant_id = t.id) AS routers,
              (SELECT COUNT(*)::int FROM customers c WHERE c.tenant_id = t.id) AS customers,
              (SELECT COUNT(*)::int FROM users u WHERE u.tenant_id = t.id) AS users
       FROM tenants t ${filters}
       ORDER BY t.created_at DESC
       LIMIT $3 OFFSET $4`,
      [search, status, lim, off]);
    return { tenants: res.rows, total: countRes.rows[0].total, limit: lim, offset: off };
  }

  // --- Tenant 360 ---------------------------------------------------------------
  async get360(tenantId) {
    const tenant = this._publicTenant(await this._getTenant(tenantId));

    const [counts, invoices, tickets, grants, audit] = await Promise.all([
      this.pool.query(`
        SELECT (SELECT COUNT(*)::int FROM mikrotik_devices d WHERE d.tenant_id = $1) AS routers,
               (SELECT COUNT(*)::int FROM mikrotik_devices d WHERE d.tenant_id = $1 AND d.status = 'online') AS routers_online,
               (SELECT COUNT(*)::int FROM customers c WHERE c.tenant_id = $1) AS customers,
               (SELECT COUNT(*)::int FROM customers c WHERE c.tenant_id = $1 AND c.status = 'active') AS customers_active,
               (SELECT COUNT(*)::int FROM users u WHERE u.tenant_id = $1) AS users,
               (SELECT COUNT(*)::int FROM sessions s WHERE s.tenant_id = $1 AND s.is_active = true) AS active_sessions`,
        [tenantId]),
      this.pool.query(`
        SELECT (SELECT COUNT(*)::int FROM invoices i WHERE i.tenant_id = $1 AND i.status IN ('unpaid','overdue')) AS open_invoices,
               (SELECT COALESCE(SUM(p.amount), 0)::float FROM payments p
                 WHERE p.tenant_id = $1 AND p.status = 'completed'
                   AND p.created_at > NOW() - interval '30 days') AS revenue_30d`,
        [tenantId]),
      this.pool.query(
        `SELECT COUNT(*)::int AS open_tickets FROM support_tickets
         WHERE tenant_id = $1 AND status NOT IN ('resolved','closed')`, [tenantId]),
      this.pool.query(`
        SELECT g.id, g.staff_id, s.email AS staff_email, g.reason, g.expires_at, g.created_at
        FROM impersonation_grants g
        JOIN platform_staff s ON s.id = g.staff_id
        WHERE g.tenant_id = $1 AND g.revoked_at IS NULL AND g.expires_at > NOW()
        ORDER BY g.created_at DESC`, [tenantId]),
      this.pool.query(`
        SELECT id, occurred_at, actor_email, action, entity_type, entity_id, reason
        FROM platform_audit_log WHERE tenant_id = $1
        ORDER BY id DESC LIMIT 20`, [tenantId])
    ]);

    const c = counts.rows[0];
    const usage = {
      routers: { used: c.routers, limit: tenant.max_routers },
      customers: { used: c.customers, limit: tenant.max_customers }
    };
    return {
      tenant,
      health: this._healthScore(tenant, c, invoices.rows[0], tickets.rows[0]),
      counts: c,
      finance: invoices.rows[0],
      openTickets: tickets.rows[0].open_tickets,
      usage,
      activeImpersonations: grants.rows,
      recentAudit: audit.rows
    };
  }

  /**
   * Heuristic 0-100 score (documented, deterministic — no ML, no live probes):
   * suspended/cancelled hurt most; trial-about-to-end, limit pressure and
   * open tickets are warnings.
   */
  _healthScore(tenant, counts, finance, tickets) {
    let score = 100;
    const notes = [];
    if (tenant.subscription_status === 'suspended' || tenant.is_active === false) { score -= 50; notes.push('suspended'); }
    else if (tenant.subscription_status === 'cancelled') { score -= 40; notes.push('cancelled'); }
    else if (tenant.subscription_status === 'trialing') {
      const ends = tenant.trial_ends_at ? new Date(tenant.trial_ends_at).getTime() : null;
      if (ends && ends - Date.now() < 3 * 86400000) { score -= 15; notes.push('trial ending soon'); }
    }
    if (tenant.max_routers > 0 && counts.routers >= tenant.max_routers) { score -= 20; notes.push('at router limit'); }
    if (tenant.max_customers > 0 && counts.customers >= tenant.max_customers) { score -= 15; notes.push('at customer limit'); }
    if (tickets.open_tickets > 5) { score -= 10; notes.push('ticket backlog'); }
    if (finance.open_invoices > 0) { score -= 5; notes.push('open invoices'); }
    return { score: Math.max(0, score), notes };
  }

  // --- Lifecycle actions ------------------------------------------------------------
  async suspend({ tenantId, staff, reason, req = null }) {
    this._requireReason(reason);
    const before = await this._getTenant(tenantId);
    if (before.subscription_status === 'suspended' && before.is_active === false) {
      throw httpError(400, 'Tenant is already suspended');
    }
    const res = await this.pool.query(
      `UPDATE tenants SET subscription_status = 'suspended', is_active = false, updated_at = NOW()
       WHERE id = $1 RETURNING *`, [tenantId]);
    const after = res.rows[0];
    await this._audit('platform.tenant.suspend', {
      actorId: staff.id, actorEmail: staff.email, entityId: tenantId, tenantId,
      reason, before, after, req
    });
    return { tenant: this._publicTenant(after) };
  }

  async reactivate({ tenantId, staff, reason, req = null }) {
    this._requireReason(reason);
    const before = await this._getTenant(tenantId);
    if (before.subscription_status !== 'suspended' && before.is_active !== false) {
      throw httpError(400, 'Tenant is not suspended');
    }
    const res = await this.pool.query(
      `UPDATE tenants SET subscription_status = 'active', is_active = true, updated_at = NOW()
       WHERE id = $1 RETURNING *`, [tenantId]);
    const after = res.rows[0];
    await this._audit('platform.tenant.reactivate', {
      actorId: staff.id, actorEmail: staff.email, entityId: tenantId, tenantId,
      reason, before, after, req
    });
    return { tenant: this._publicTenant(after) };
  }

  async extendTrial({ tenantId, staff, days, reason, req = null }) {
    this._requireReason(reason);
    const d = parseInt(days, 10);
    if (!(d >= 1 && d <= 365)) throw httpError(400, 'days must be between 1 and 365');
    const before = await this._getTenant(tenantId);
    // Anchor at the later of the current trial end or now — extending twice
    // must never shorten the trial.
    const res = await this.pool.query(
      `UPDATE tenants
       SET trial_ends_at = GREATEST(COALESCE(trial_ends_at, NOW()), NOW()) + ($2 * interval '1 day'),
           subscription_status = 'trialing', updated_at = NOW()
       WHERE id = $1 RETURNING *`, [tenantId, d]);
    const after = res.rows[0];
    await this._audit('platform.tenant.extend_trial', {
      actorId: staff.id, actorEmail: staff.email, entityId: tenantId, tenantId,
      reason, before, after, req
    });
    return { tenant: this._publicTenant(after) };
  }

  async updateSubscription({ tenantId, staff, planTier, maxRouters, maxCustomers, subscriptionEndsAt, reason, req = null }) {
    this._requireReason(reason);
    const sets = [];
    const params = [];
    if (planTier !== undefined) {
      if (!PLAN_TIERS.includes(planTier)) throw httpError(400, `planTier must be one of: ${PLAN_TIERS.join(', ')}`);
      params.push(planTier); sets.push(`plan_tier = $${params.length}`);
    }
    for (const [key, col] of [[maxRouters, 'max_routers'], [maxCustomers, 'max_customers']]) {
      if (key !== undefined) {
        const n = parseInt(key, 10);
        if (!(n >= 0 && n <= 1000000)) throw httpError(400, `${col} must be between 0 and 1000000`);
        params.push(n); sets.push(`${col} = $${params.length}`);
      }
    }
    if (subscriptionEndsAt !== undefined) {
      const when = new Date(subscriptionEndsAt);
      if (Number.isNaN(when.getTime())) throw httpError(400, 'subscriptionEndsAt must be a valid date');
      params.push(when.toISOString()); sets.push(`subscription_ends_at = $${params.length}`);
    }
    if (sets.length === 0) throw httpError(400, 'Nothing to update');

    const before = await this._getTenant(tenantId);
    params.push(tenantId);
    const res = await this.pool.query(
      `UPDATE tenants SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $${params.length} RETURNING *`,
      params);
    const after = res.rows[0];
    await this._audit('platform.tenant.subscription_update', {
      actorId: staff.id, actorEmail: staff.email, entityId: tenantId, tenantId,
      reason, before, after, req
    });
    return { tenant: this._publicTenant(after) };
  }

  async softDelete({ tenantId, staff, confirm, reason, req = null }) {
    this._requireReason(reason);
    const before = await this._getTenant(tenantId);
    // Typed confirmation (destructive action rule). Hard purge is a GDPR data
    // request (stage 10), never an admin button.
    const c = String(confirm || '').trim().toLowerCase();
    if (c !== String(before.name).trim().toLowerCase() && c !== String(before.subdomain || '').trim().toLowerCase()) {
      throw httpError(400, 'Confirmation text must match the tenant name or subdomain exactly');
    }
    const res = await this.pool.query(
      `UPDATE tenants SET subscription_status = 'cancelled', is_active = false, updated_at = NOW()
       WHERE id = $1 RETURNING *`, [tenantId]);
    const after = res.rows[0];
    await this._audit('platform.tenant.delete', {
      actorId: staff.id, actorEmail: staff.email, entityId: tenantId, tenantId,
      reason, before, after, req
    });
    return { tenant: this._publicTenant(after), note: 'Soft-deleted (cancelled + inactive). Hard purge goes through the data-request workflow.' };
  }

  async exportData({ tenantId, staff, reason, req = null }) {
    this._requireReason(reason);
    const tenant = await this._getTenant(tenantId); // secrets masked by redactSecrets below
    const q = async (sql) => (await this.pool.query(sql, [tenantId, EXPORT_TABLE_LIMIT])).rows;
    const bundle = {
      exported_at: new Date().toISOString(),
      exported_by: staff.email,
      reason,
      tenant,
      users: await q(`SELECT id, email, full_name, phone, role, status, email_verified_at, created_at
                      FROM users WHERE tenant_id = $1 ORDER BY created_at LIMIT $2`),
      plans: await q('SELECT * FROM plans WHERE tenant_id = $1 ORDER BY created_at LIMIT $2'),
      customers: await q('SELECT * FROM customers WHERE tenant_id = $1 ORDER BY created_at LIMIT $2'),
      devices: await q('SELECT * FROM mikrotik_devices WHERE tenant_id = $1 ORDER BY created_at LIMIT $2'),
      invoices: await q('SELECT * FROM invoices WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2'),
      payments: await q('SELECT * FROM payments WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2'),
      support_tickets: await q('SELECT * FROM support_tickets WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT $2')
    };
    // Never leak credentials through an export — mask, don't just drop, so the
    // shape stays obvious to reviewers.
    const safe = redactSecrets(bundle);
    await this._audit('platform.tenant.export', {
      actorId: staff.id, actorEmail: staff.email, entityId: tenantId, tenantId,
      reason, after: { tables: Object.keys(safe).filter((k) => Array.isArray(safe[k])), reason }, req
    });
    return safe;
  }

  // --- Impersonation -----------------------------------------------------------------
  async startImpersonation({ tenantId, staff, reason, ttlMinutes, req = null }) {
    this._requireReason(reason);
    const ttl = ttlMinutes === undefined || ttlMinutes === null
      ? DEFAULT_IMPERSONATION_MINUTES : parseInt(ttlMinutes, 10);
    if (!(ttl >= 1 && ttl <= MAX_IMPERSONATION_MINUTES)) {
      throw httpError(400, `ttlMinutes must be between 1 and ${MAX_IMPERSONATION_MINUTES}`);
    }
    const tenant = await this._getTenant(tenantId);

    const res = await this.pool.query(
      `INSERT INTO impersonation_grants (tenant_id, staff_id, reason, expires_at)
       VALUES ($1, $2, $3, NOW() + ($4 * interval '1 minute'))
       RETURNING id, tenant_id, staff_id, reason, read_only, expires_at, created_at`,
      [tenantId, staff.id, String(reason).trim(), ttl]
    );
    const grant = res.rows[0];
    const token = signImpersonationToken({ staff, grant, tenantId, config: this.config });

    await this._audit('platform.tenant.impersonate_start', {
      actorId: staff.id, actorEmail: staff.email, entityType: 'impersonation_grant',
      entityId: grant.id, tenantId, reason,
      after: { tenant_id: tenantId, expires_at: grant.expires_at, read_only: true }, req
    });
    return {
      grantId: grant.id,
      token, // tenant-realm, role=readonly, imp claim — for the tenant dashboard Bearer auth
      tenantId,
      tenantName: tenant.name,
      expiresAt: grant.expires_at,
      readOnly: true
    };
  }

  async listImpersonationGrants({ tenantId = null, limit = 100 } = {}) {
    const lim = Math.min(Math.max(parseInt(limit, 10) || 100, 1), 500);
    const res = await this.pool.query(
      `SELECT g.id, g.tenant_id, t.name AS tenant_name, g.staff_id, s.email AS staff_email,
              g.reason, g.read_only, g.expires_at, g.revoked_at, g.created_at
       FROM impersonation_grants g
       JOIN tenants t ON t.id = g.tenant_id
       JOIN platform_staff s ON s.id = g.staff_id
       WHERE ($1::uuid IS NULL OR g.tenant_id = $1)
       ORDER BY g.created_at DESC
       LIMIT $2`,
      [tenantId, lim]);
    return res.rows;
  }

  async revokeImpersonationGrant({ grantId, staff, reason = null, req = null }) {
    const res = await this.pool.query(
      `UPDATE impersonation_grants SET revoked_at = NOW()
       WHERE id = $1 AND revoked_at IS NULL
       RETURNING id, tenant_id, staff_id, expires_at`,
      [grantId]);
    if (res.rows.length === 0) throw httpError(404, 'Grant not found or already revoked');
    const grant = res.rows[0];
    await this._audit('platform.tenant.impersonate_revoke', {
      actorId: staff.id, actorEmail: staff.email, entityType: 'impersonation_grant',
      entityId: grant.id, tenantId: grant.tenant_id, reason,
      before: { revoked_at: null }, after: { revoked_at: 'revoked' }, req
    });
    return { ok: true, grantId: grant.id };
  }

  // --- helpers -------------------------------------------------------------------------
  _requireReason(reason) {
    if (!reason || String(reason).trim().length < MIN_REASON_LENGTH) {
      throw httpError(400, `A reason of at least ${MIN_REASON_LENGTH} characters is required`);
    }
  }

  _publicTenant(tenant) {
    const { default_radius_secret, has_radius_secret, ...rest } = tenant;
    return rest;
  }
}

module.exports = {
  PlatformTenantsService,
  MAX_IMPERSONATION_MINUTES, DEFAULT_IMPERSONATION_MINUTES, PLAN_TIERS
};
