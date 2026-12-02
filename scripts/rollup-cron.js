/**
 * Rollup Cron — pre-aggregated metrics + attention items (Feature 4 / Command Center)
 *
 * Runs periodically (e.g. every 5 minutes) to:
 *   1. Aggregate per-tenant daily metrics into metric_rollups_daily
 *   2. Evaluate attention rules and upsert into attention_items
 *   3. Auto-resolve items that no longer trigger
 *
 * Migration 008 creates the tables; this script populates them.
 * Run as cron: (every 5 minutes) node scripts/rollup-cron.js
 */

require('dotenv').config();
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('❌ DATABASE_URL is required');
  process.exit(1);
}

const pool = new Pool({ connectionString: DATABASE_URL });

const ROLLUP_DATE = new Date();
ROLLUP_DATE.setHours(0, 0, 0, 0);
const ROLLUP_DATE_STR = ROLLUP_DATE.toISOString().split('T')[0];

// --- Helpers ---------------------------------------------------------------

async function getTenantCounts(client, tenantId) {
  const counts = await client.query(`
    SELECT
      (SELECT COUNT(*)::int FROM mikrotik_devices d WHERE d.tenant_id = $1) AS routers,
      (SELECT COUNT(*)::int FROM mikrotik_devices d WHERE d.tenant_id = $1 AND d.status = 'online') AS routers_online,
      (SELECT COUNT(*)::int FROM customers c WHERE c.tenant_id = $1) AS customers,
      (SELECT COUNT(*)::int FROM customers c WHERE c.tenant_id = $1 AND c.status = 'active') AS customers_active,
      (SELECT COUNT(*)::int FROM sessions s WHERE s.tenant_id = $1 AND s.is_active = true) AS active_sessions,
      (SELECT COUNT(*)::int FROM support_tickets t WHERE t.tenant_id = $1 AND t.status NOT IN ('resolved','closed')) AS open_tickets,
      (SELECT COALESCE(SUM(i.amount),0)::float FROM invoices i WHERE i.tenant_id = $1 AND i.status = 'paid' AND i.created_at > NOW() - interval '30 days') AS revenue_30d,
      (SELECT COUNT(*)::int FROM invoices i WHERE i.tenant_id = $1 AND i.status IN ('unpaid','overdue')) AS open_invoices
  `, [tenantId]);
  return counts.rows[0];
}

async function upsertRollup(client, tenantId, metrics) {
  await client.query(`
    INSERT INTO metric_rollups_daily (rollup_date, tenant_id, metrics, computed_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (rollup_date, tenant_id)
    DO UPDATE SET metrics = $3, computed_at = NOW()
  `, [ROLLUP_DATE_STR, tenantId, JSON.stringify(metrics)]);
}

async function upsertAttentionItem(client, tenantId, kind, severity, title, detail) {
  const dedupeKey = `${kind}:${tenantId || 'platform'}`;
  await client.query(`
    INSERT INTO attention_items (dedupe_key, kind, severity, tenant_id, title, detail, status, last_seen_at)
    VALUES ($1, $2, $3, $4, $5, $6, 'open', NOW())
    ON CONFLICT (dedupe_key)
    DO UPDATE SET
      severity = EXCLUDED.severity,
      title = EXCLUDED.title,
      detail = EXCLUDED.detail,
      last_seen_at = NOW(),
      status = CASE WHEN attention_items.status = 'dismissed' THEN 'dismissed' ELSE 'open' END
  `, [dedupeKey, kind, severity, tenantId, title, JSON.stringify(detail)]);
}

async function autoResolveItem(client, tenantId, kind) {
  const dedupeKey = `${kind}:${tenantId || 'platform'}`;
  await client.query(`
    UPDATE attention_items
    SET status = 'resolved', resolved_at = NOW()
    WHERE dedupe_key = $1 AND status = 'open'
  `, [dedupeKey]);
}

// --- Attention rules ---------------------------------------------------------

async function evaluateRules(client) {
  const tenants = await client.query('SELECT id, name, subdomain, max_routers, max_customers, subscription_status, is_active FROM tenants');
  const now = new Date();

  for (const tenant of tenants.rows) {
    const tenantId = tenant.id;
    const counts = await getTenantCounts(client, tenantId);

    // Router limit reached
    if (tenant.max_routers > 0 && counts.routers >= tenant.max_routers) {
      await upsertAttentionItem(client, tenantId, 'at_router_limit', 'warn',
        `Router limit reached (${counts.routers}/${tenant.max_routers})`,
        { routers: counts.routers, limit: tenant.max_routers });
    } else {
      await autoResolveItem(client, tenantId, 'at_router_limit');
    }

    // Customer limit reached
    if (tenant.max_customers > 0 && counts.customers >= tenant.max_customers) {
      await upsertAttentionItem(client, tenantId, 'at_customer_limit', 'warn',
        `Customer limit reached (${counts.customers}/${tenant.max_customers})`,
        { customers: counts.customers, limit: tenant.max_customers });
    } else {
      await autoResolveItem(client, tenantId, 'at_customer_limit');
    }

    // Trial expiring soon
    if (tenant.subscription_status === 'trialing' && tenant.trial_ends_at) {
      const ends = new Date(tenant.trial_ends_at).getTime();
      const daysLeft = (ends - now.getTime()) / 86400000;
      if (daysLeft <= 7 && daysLeft > 0) {
        await upsertAttentionItem(client, tenantId, 'trial_expiring', 'warn',
          `Trial expires in ${Math.ceil(daysLeft)} day(s)`,
          { trial_ends_at: tenant.trial_ends_at, days_left: Math.ceil(daysLeft) });
      } else {
        await autoResolveItem(client, tenantId, 'trial_expiring');
      }
    } else {
      await autoResolveItem(client, tenantId, 'trial_expiring');
    }

    // Open tickets backlog
    if (counts.open_tickets > 5) {
      await upsertAttentionItem(client, tenantId, 'ticket_backlog', 'warn',
        `Open support ticket backlog (${counts.open_tickets})`,
        { open_tickets: counts.open_tickets });
    } else {
      await autoResolveItem(client, tenantId, 'ticket_backlog');
    }

    // Open invoices
    if (counts.open_invoices > 0) {
      await upsertAttentionItem(client, tenantId, 'failed_payments', 'warn',
        `Unpaid/overdue invoices (${counts.open_invoices})`,
        { open_invoices: counts.open_invoices });
    } else {
      await autoResolveItem(client, tenantId, 'failed_payments');
    }

    // Routers offline (no RADIUS traffic in last RADIUS_STALE_MINUTES)
    const RADIUS_STALE_MINUTES = parseInt(process.env.RADIUS_STALE_MINUTES, 10) || 5;
    const offlineRouters = await client.query(`
      SELECT COUNT(*)::int AS offline_count
      FROM mikrotik_devices
      WHERE tenant_id = $1
        AND is_active = true
        AND (last_seen IS NULL OR last_seen < NOW() - ($2 * interval '1 minute'))
    `, [tenantId, RADIUS_STALE_MINUTES]);
    const offlineCount = parseInt(offlineRouters.rows[0].offline_count, 10) || 0;
    if (offlineCount > 0) {
      await upsertAttentionItem(client, tenantId, 'routers_offline', 'critical',
        `Router(s) offline (${offlineCount})`,
        { offline_count: offlineCount });
    } else {
      await autoResolveItem(client, tenantId, 'routers_offline');
    }
  }

  // Platform-wide: total open tickets across all tenants
  const totalOpenTickets = await client.query(
    'SELECT COUNT(*)::int AS total FROM support_tickets WHERE status NOT IN (\'resolved\',\'closed\')'
  );
  const totalTickets = parseInt(totalOpenTickets.rows[0].total, 10) || 0;
  if (totalTickets > 50) {
    await upsertAttentionItem(client, null, 'ticket_backlog', 'warn',
      `Platform-wide open ticket backlog (${totalTickets})`,
      { total_open_tickets: totalTickets });
  } else {
    await autoResolveItem(client, null, 'ticket_backlog');
  }
}

// --- Main ------------------------------------------------------------------

async function run() {
  console.log('⏰ Rollup cron starting at', new Date().toISOString());

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Get all tenants with at least one device or customer
    const tenants = await client.query(
      'SELECT id FROM tenants WHERE is_active = true'
    );

    for (const tenant of tenants.rows) {
      const counts = await getTenantCounts(client, tenant.id);
      const metrics = {
        routers: counts.routers,
        routers_online: counts.routers_online,
        customers: counts.customers,
        customers_active: counts.customers_active,
        active_sessions: counts.active_sessions,
        open_tickets: counts.open_tickets,
        revenue_30d: counts.revenue_30d,
        open_invoices: counts.open_invoices,
      };
      await upsertRollup(client, tenant.id, metrics);
    }

    await evaluateRules(client);

    await client.query('COMMIT');
    console.log('✅ Rollup cron complete');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('❌ Rollup cron failed:', err.message);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run().catch((err) => {
  console.error('❌ Rollup cron crashed:', err.message);
  process.exitCode = 1;
});