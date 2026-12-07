/**
 * Expiry Automation Cron
 * ----------------------
 * Runs periodically (e.g. hourly) and drives the whole expiry loop:
 *   1. Sweep stale sessions (no Interim-Update for STALE_SESSION_MINUTES —
 *      e.g. a router that crashed without sending Accounting-On)
 *   2. Auto-renew from prepaid wallet using one transaction for invoice,
 *      wallet debit, and expiry extension, protected against concurrent runs
 *   3. Send expiry warnings (EXPIRY_WARN_DAYS ahead) using durable database
 *      claims, a lease, and a 20-hour per-customer cooldown
 *   4. Suspend customers past expiry_date + grace_period_days (or with
 *      overdue unpaid invoices) and kick their sessions via RADIUS
 *      Disconnect-Request
 *   5. Mark unpaid invoices past due_date as overdue
 *
 * Run as cron: 0 * * * * node /path/to/scripts/expiry-cron.js  (every hour)
 * Or once:     node scripts/expiry-cron.js
 * Or via API:  POST /api/expiry-cron (admin)
 */

require('dotenv').config();
const { Pool } = require('pg');
const { randomUUID } = require('crypto');
const { sendDisconnectRequest } = require('../lib/radius-client');
const { decryptSecret } = require('../lib/crypto-service');
const WalletService = require('../lib/wallet-service');
const NotificationService = require('../lib/notification-service');
const { claimNotification, markNotificationSent, markNotificationFailed } = require('../lib/automation/notification-claims');

const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) {
  console.error('❌ DATABASE_URL is required');
  process.exit(1);
}

const STALE_SESSION_MINUTES = parseInt(process.env.STALE_SESSION_MINUTES, 10) || 30;
const EXPIRY_WARN_DAYS = parseInt(process.env.EXPIRY_WARN_DAYS, 10) || 3;
const AUTO_RENEW_WINDOW_DAYS = parseInt(process.env.AUTO_RENEW_WINDOW_DAYS, 10) || 3;

// Optional tenant scoping for multi-tenant deployments. When set, only
// customers/devices in this tenant are processed; when unset, all tenants
// are processed (single-tenant backward compatibility).
const TENANT_ID = process.env.TENANT_ID || null;
const QUEUE_RUN_ID = process.env.AUTOMATION_QUEUE_RUN_ID || null;

const pool = new Pool({ connectionString: DATABASE_URL });
const walletService = new WalletService(pool);
const notificationService = new NotificationService({
  pool,
  fromEmail: process.env.FROM_EMAIL || 'noreply@isp.local',
  fromName: process.env.FROM_NAME || 'ISP Billing',
  twilioAccountSid: process.env.TWILIO_ACCOUNT_SID,
  twilioAuthToken: process.env.TWILIO_AUTH_TOKEN,
  twilioFromNumber: process.env.TWILIO_FROM_NUMBER,
  baseUrl: process.env.BASE_URL || 'http://localhost:3000'
});

// ---------------------------------------------------------------------------
// 1. Stale-session sweep
// ---------------------------------------------------------------------------
async function sweepStaleSessions(now) {
  // Sessions whose router stopped sending Interim-Updates entirely.
  // Auth sends Acct-Interim-Interval, so a live session refreshes
  // updated_at frequently; 30 missed updates = dead.
  const params = [now, STALE_SESSION_MINUTES];
  let tenantFilter = '';
  if (TENANT_ID) {
    tenantFilter = ' AND tenant_id = $3';
    params.push(TENANT_ID);
  }
  const result = await pool.query(`
    UPDATE sessions
    SET is_active = false, stop_time = $1, terminate_cause = 'Stale-Timeout', updated_at = $1
    WHERE is_active = true
      AND updated_at < $1 - ($2 * interval '1 minute')
      ${tenantFilter}
  `, params);
  if (result.rowCount > 0) {
    console.log(`🧹 Closed ${result.rowCount} stale session(s) (no update for ${STALE_SESSION_MINUTES}+ min)`);
  }
  return result.rowCount;
}

// ---------------------------------------------------------------------------
// 2. Auto-renewal from prepaid wallet
// ---------------------------------------------------------------------------
async function autoRenew(now) {
  const params = [now, AUTO_RENEW_WINDOW_DAYS];
  let tenantFilter = '';
  if (TENANT_ID) {
    tenantFilter = ' AND c.tenant_id = $3';
    params.push(TENANT_ID);
  }
  const candidates = await pool.query(`
    SELECT c.id, c.tenant_id, c.username, c.credit_balance, c.expiry_date,
           p.id AS plan_id, p.name AS plan_name, p.price, p.currency, p.billing_cycle
    FROM customers c
    JOIN plans p ON c.plan_id = p.id
    WHERE c.auto_renew = true
      AND c.status = 'active'
      AND c.expiry_date IS NOT NULL
      AND c.expiry_date > $1
      -- Window is capped at the billing cycle so a renewed daily plan
      -- (new expiry = old + 1 day) never re-qualifies on the next run.
      AND c.expiry_date <= $1 + LEAST(($2 * interval '1 day'),
            CASE p.billing_cycle
              WHEN 'daily' THEN interval '1 day'
              WHEN 'weekly' THEN interval '1 week'
              WHEN 'monthly' THEN interval '1 month'
              WHEN 'yearly' THEN interval '1 year'
              ELSE ($2 * interval '1 day')
            END)
      ${tenantFilter}
  `, params);

  const stats = { renewed: 0, skipped: 0, failed: 0 };
  for (const c of candidates.rows) {
    try {
      // The invoice, wallet debit, and expiry extension are committed as one
      // transaction inside WalletService. A stale candidate from another
      // worker cannot charge the customer a second time.
      const result = await walletService.renewPlan({
        customerId: c.id,
        planPrice: c.price,
        tenantId: c.tenant_id,
        billingCycle: c.billing_cycle,
        expectedExpiryDate: c.expiry_date,
        invoice: {
          planId: c.plan_id,
          amount: c.price,
          currency: c.currency,
          tenantId: c.tenant_id,
          description: `Auto-renewal: ${c.plan_name}`,
          issueDate: now
        }
      });

      if (result.success) {
        stats.renewed++;
        console.log(`♻️  Auto-renewed ${c.username} (${result.invoiceNumber}), balance ${result.balanceAfter}`);
        // A renewal must also lift a pending expiry-based Session-Timeout:
        // the router will re-learn the new deadline on the next re-auth, and
        // the next hourly run of this cron keeps things consistent.
      } else {
        stats.skipped++;
        console.log(`⚠️  Auto-renew skipped for ${c.username}: ${result.reason}`);
      }
    } catch (err) {
      stats.failed++;
      console.error(`⚠️  Auto-renew failed for ${c.username}: ${err.message}`);
    }
  }
  return stats;
}

// ---------------------------------------------------------------------------
// 3. Expiry warnings (deduped: one per customer per 20h)
// ---------------------------------------------------------------------------
async function sendExpiryWarnings(now) {
  const params = [now, EXPIRY_WARN_DAYS];
  let tenantFilter = '';
  if (TENANT_ID) {
    tenantFilter = ' AND c.tenant_id = $3';
    params.push(TENANT_ID);
  }
  const expiring = await pool.query(`
    SELECT c.id, c.username, c.email, c.tenant_id, c.expiry_date
    FROM customers c
    WHERE c.status = 'active'
      AND c.email IS NOT NULL
      AND c.expiry_date IS NOT NULL
      AND c.expiry_date > $1
      AND c.expiry_date <= $1 + ($2 * interval '1 day')
      ${tenantFilter}
  `, params);

  const stats = { sent: 0, skipped: 0, failed: 0 };
  for (const c of expiring.rows) {
    let claimId = null;
    try {
      claimId = await claimNotification(pool, {
        tenantId: c.tenant_id,
        recipientId: c.id,
        template: 'expiry_warning',
        channel: 'email',
        leaseMinutes: 15,
        cooldownHours: 20
      });
      if (!claimId) {
        stats.skipped++;
        continue;
      }

      await notificationService.sendExpiryWarning({
        customerEmail: c.email,
        customerName: c.username,
        expiryDate: c.expiry_date,
        recipientId: c.id,
        tenantId: c.tenant_id
      });

      const finalized = await markNotificationSent(pool, claimId);
      if (!finalized) throw new Error('Notification claim expired before it could be finalized');
      stats.sent++;
      console.log(`📧 Expiry warning sent to ${c.username} <${c.email}>`);
    } catch (err) {
      stats.failed++;
      if (claimId) {
        try { await markNotificationFailed(pool, claimId, err); }
        catch (claimErr) { console.error('⚠️  Could not release notification claim:', claimErr.message); }
      }
      console.error(`⚠️  Expiry warning failed for ${c.username}: ${err.message}`);
    }
  }
  return stats;
}

// ---------------------------------------------------------------------------
// 4. Suspension + RADIUS disconnect
// ---------------------------------------------------------------------------
async function suspendExpired(now) {
  const params = [now];
  let tenantFilter = '';
  if (TENANT_ID) {
    tenantFilter = ' AND c.tenant_id = $2';
    params.push(TENANT_ID);
  }
  const toSuspend = await pool.query(`
    SELECT DISTINCT c.id, c.username, c.expiry_date, c.grace_period_days, c.status, c.tenant_id
    FROM customers c
    LEFT JOIN invoices i ON i.customer_id = c.id AND i.status IN ('unpaid', 'overdue')
    WHERE c.status = 'active'
      AND (
        (c.expiry_date IS NOT NULL
         AND c.expiry_date + COALESCE(c.grace_period_days, 3) * interval '1 day' <= $1)
        OR (i.due_date IS NOT NULL AND i.due_date < $1)
      )
      ${tenantFilter}
  `, params);

  console.log(`🔍 Found ${toSuspend.rows.length} customer(s) to suspend`);

  for (const customer of toSuspend.rows) {
    console.log(`🚫 Suspending ${customer.username} (id=${customer.id})`);

    await pool.query(
      'UPDATE customers SET status = $1, updated_at = NOW() WHERE id = $2',
      ['suspended', customer.id]
    );

    // Kick every active session (the router may also self-terminate via the
    // Session-Timeout attribute handed out at auth time — belt and braces)
    const sessions = await pool.query(`
      SELECT s.session_id, s.calling_station_id, s.framed_ip_address, s.tenant_id,
             d.ip_address AS nas_ip, d.secret AS radius_secret, d.id AS device_id,
             c.username
      FROM sessions s
      JOIN mikrotik_devices d ON s.device_id = d.id
      JOIN customers c ON s.customer_id = c.id
      WHERE s.customer_id = $1 AND s.is_active = true
    `, [customer.id]);

    for (const session of sessions.rows) {
      const success = await sendDisconnectRequest({
        nas_ip: session.nas_ip,
        session_id: session.session_id,
        calling_station_id: session.calling_station_id || '',
        username: session.username,
        radius_secret: decryptSecret(session.radius_secret)
      });

      await pool.query(`
        INSERT INTO coa_requests (customer_id, device_id, session_id, coa_type, success, error_message, tenant_id)
        VALUES ($1, $2, $3, 'Disconnect-Request', $4, $5, $6)
      `, [customer.id, session.device_id, session.session_id, success, success ? null : 'No Disconnect-ACK received', session.tenant_id]);

      // Close the DB session either way; if the disconnect failed the next
      // cron run retries while the session still shows active — so only
      // mark it inactive on success, otherwise keep retrying.
      if (success) {
        await pool.query(
          "UPDATE sessions SET is_active = false, stop_time = NOW(), terminate_cause = 'Admin-Reset', updated_at = NOW() WHERE session_id = $1",
          [session.session_id]
        );
      }

      console.log(`   ${success ? '✅' : '❌'} Disconnect ${success ? 'ACKed' : 'failed (will retry next run)'} for session ${session.session_id}`);
    }
  }
  return toSuspend.rows.length;
}

// ---------------------------------------------------------------------------
// 5. Voucher expiry
// ---------------------------------------------------------------------------
async function expireVouchers(now) {
  const params = [now];
  let tenantFilter = '';
  if (TENANT_ID) {
    tenantFilter = ' AND tenant_id = $2';
    params.push(TENANT_ID);
  }
  const result = await pool.query(`
    UPDATE vouchers
    SET status = 'expired'
    WHERE status IN ('unused', 'disabled')
      AND expires_at IS NOT NULL
      AND expires_at <= $1
      ${tenantFilter}
    RETURNING id
  `, params);
  if (result.rowCount > 0) console.log(`⌛ Expired ${result.rowCount} voucher(s)`);
  return result.rowCount;
}

// ---------------------------------------------------------------------------
// 6. Overdue invoices
// ---------------------------------------------------------------------------
async function markOverdue(now) {
  const params = [now];
  let tenantFilter = '';
  if (TENANT_ID) {
    tenantFilter = ' AND tenant_id = $2';
    params.push(TENANT_ID);
  }
  const overdueResult = await pool.query(`
    UPDATE invoices
    SET status = 'overdue'
    WHERE status = 'unpaid'
      AND due_date IS NOT NULL
      AND due_date < $1
      ${tenantFilter}
    RETURNING id, customer_id
  `, params);

  if (overdueResult.rows.length > 0) {
    console.log(`📋 Marked ${overdueResult.rows.length} invoice(s) as overdue`);
  }
  return overdueResult.rows.length;
}

// ---------------------------------------------------------------------------

async function run() {
  const now = new Date();
  const lockClient = await pool.connect();
  let lockAcquired = false;
  let runId = QUEUE_RUN_ID;
  const lockKey = `latencybill:expiry-cron:${TENANT_ID || 'all-tenants'}`;

  try {
    const lock = await lockClient.query('SELECT pg_try_advisory_lock(hashtext($1)) AS locked', [lockKey]);
    lockAcquired = lock.rows[0].locked;
    if (!lockAcquired) throw new Error('An expiry automation cycle is already running for this scope');

    if (QUEUE_RUN_ID) {
      const existing = await pool.query(`
        UPDATE automation_job_runs
        SET status = 'running', started_at = COALESCE(started_at, NOW()),
            finished_at = NULL, error_message = NULL, updated_at = NOW()
        WHERE id = $1 AND status = 'running'
        RETURNING id
      `, [QUEUE_RUN_ID]);
      if (existing.rowCount !== 1) throw new Error('Queued automation run record is missing or no longer running');
    } else {
      const runKey = randomUUID();
      const started = await pool.query(`
        INSERT INTO automation_job_runs
          (tenant_id, job_key, scope_key, status, attempt_count, idempotency_key, started_at)
        VALUES ($1, 'expiry_cron', $2, 'running', 1, $3, $4)
        RETURNING id
      `, [TENANT_ID, TENANT_ID || 'all-tenants', runKey, now]);
      runId = started.rows[0].id;
    }

    console.log('⏰ Expiry cron starting at', now.toISOString(), 'run', runId);
    const summary = {
      staleSessionsClosed: await sweepStaleSessions(now),
      walletRenewals: await autoRenew(now),
      expiryWarnings: await sendExpiryWarnings(now),
      customersSuspended: await suspendExpired(now),
      vouchersExpired: await expireVouchers(now),
      invoicesMarkedOverdue: await markOverdue(now)
    };

    await pool.query(`
      UPDATE automation_job_runs
      SET status = 'succeeded', finished_at = NOW(), result = $2::jsonb,
          error_message = NULL, updated_at = NOW()
      WHERE id = $1
    `, [runId, JSON.stringify(summary)]);

    console.log('✅ Expiry cron complete', JSON.stringify(summary));
    return summary;
  } catch (err) {
    if (runId) {
      await pool.query(`
        UPDATE automation_job_runs
        SET status = 'failed', finished_at = NOW(),
            error_message = $2, updated_at = NOW()
        WHERE id = $1 AND status = 'running'
      `, [runId, String(err.message || err).slice(0, 1000)]);
    }
    throw err;
  } finally {
    if (lockAcquired) {
      try { await lockClient.query('SELECT pg_advisory_unlock(hashtext($1))', [lockKey]); }
      catch (err) { console.error('Could not release expiry cron advisory lock:', err.message); }
    }
    lockClient.release();
  }
}

run()
  .catch((err) => {
    console.error('❌ Expiry cron failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => {
    // Give the CoA socket time to close, then release the pool
    setTimeout(async () => {
      try { await pool.end(); } catch (_) {}
      process.exit(process.exitCode || 0);
    }, 500);
  });
