/**
 * PostgreSQL integration tests for the automation migration, advisory locks,
 * and notification claims. Run only against a disposable test database.
 */
const { Pool } = require('pg');
const { randomUUID } = require('crypto');
const { withAdvisoryLock } = require('../lib/automation/job-lock');
const {
  claimNotification,
  markNotificationSent,
  markNotificationFailed
} = require('../lib/automation/notification-claims');

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL is required for automation database integration tests');
  process.exit(1);
}

const pool = new Pool({ connectionString: databaseUrl, max: 5 });
const recipientId = randomUUID();
const jobKey = randomUUID();

async function main() {
  // Verify migration 009 is present before testing behavior.
  const tables = await pool.query(`
    SELECT to_regclass('public.automation_job_runs') AS job_runs,
           to_regclass('public.automation_notification_claims') AS notification_claims
  `);
  if (!tables.rows[0].job_runs || !tables.rows[0].notification_claims) {
    throw new Error('Automation migration 009 has not been applied');
  }

  // Exactly one concurrent worker should claim a notification slot.
  const claims = await Promise.all([
    claimNotification(pool, { recipientId, template: 'integration_test', channel: 'email' }),
    claimNotification(pool, { recipientId, template: 'integration_test', channel: 'email' })
  ]);
  const acquired = claims.filter(Boolean);
  if (acquired.length !== 1) {
    throw new Error(`Expected exactly one concurrent notification claim, got ${acquired.length}`);
  }

  // A sent notification remains suppressed for the configured cooldown.
  if (!await markNotificationSent(pool, acquired[0])) {
    throw new Error('Could not finalize notification claim');
  }
  const suppressed = await claimNotification(pool, {
    recipientId, template: 'integration_test', channel: 'email'
  });
  if (suppressed !== null) throw new Error('Recently sent notification was claimed again');

  // Failed sends release the lease and can be retried immediately.
  const retryRecipient = randomUUID();
  const failedClaim = await claimNotification(pool, {
    recipientId: retryRecipient, template: 'integration_test', channel: 'email'
  });
  if (!failedClaim) throw new Error('Could not create retry test claim');
  if (!await markNotificationFailed(pool, failedClaim, 'simulated provider failure')) {
    throw new Error('Could not mark notification claim failed');
  }
  const retryClaim = await claimNotification(pool, {
    recipientId: retryRecipient, template: 'integration_test', channel: 'email'
  });
  if (!retryClaim) throw new Error('Failed notification claim was not eligible for retry');

  // Competing workers must not enter the same transaction-scoped job lock.
  const lockKey = `integration:${randomUUID()}`;
  const lockResults = await Promise.all([
    withAdvisoryLock(pool, lockKey, async (client) => {
      await client.query('SELECT pg_sleep(0.3)');
      return 'worker-a';
    }),
    withAdvisoryLock(pool, lockKey, async () => 'worker-b')
  ]);
  if (lockResults.filter((r) => r.acquired).length !== 1) {
    throw new Error('Advisory lock allowed zero or multiple workers');
  }

  // Verify durable job history can be inserted and finalized.
  const run = await pool.query(`
    INSERT INTO automation_job_runs
      (job_key, scope_key, status, attempt_count, idempotency_key, started_at)
    VALUES ('integration_test', 'platform', 'running', 1, $1, NOW())
    RETURNING id
  `, [jobKey]);
  await pool.query(`
    UPDATE automation_job_runs
    SET status = 'succeeded', finished_at = NOW(),
        result = '{"integration":true}'::jsonb, updated_at = NOW()
    WHERE id = $1
  `, [run.rows[0].id]);
  const completed = await pool.query(
    'SELECT status, result FROM automation_job_runs WHERE id = $1',
    [run.rows[0].id]
  );
  if (completed.rows[0].status !== 'succeeded' || completed.rows[0].result.integration !== true) {
    throw new Error('Automation job run history did not persist completion');
  }

  console.log('ALL AUTOMATION DATABASE INTEGRATION CHECKS PASSED');
}

main()
  .catch((err) => {
    console.error('automation database integration test failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await pool.query('DELETE FROM automation_notification_claims WHERE recipient_id = ANY($1::uuid[])', [[recipientId]]);
      await pool.query('DELETE FROM automation_notification_claims WHERE template = $1 AND recipient_id = $2', ['integration_test', recipientId]);
      await pool.query('DELETE FROM automation_notification_claims WHERE template = $1 AND recipient_id <> $2 AND recipient_id = ANY($3::uuid[])', ['integration_test', recipientId, []]);
      await pool.query('DELETE FROM automation_job_runs WHERE idempotency_key = $1', [jobKey]);
    } catch (_) {}
    await pool.end();
  });
