/**
 * PostgreSQL integration tests for durable automation queue semantics.
 * Run only against a disposable database after migrations have been applied.
 */
const { Pool } = require('pg');
const { randomUUID } = require('crypto');
const {
  enqueueJob, claimNextJob, renewLease, completeJob, failJob
} = require('../lib/automation/job-queue');

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 8 });
const prefix = `queue-test:${randomUUID()}`;
const ids = [];

async function main() {
  const tables = await pool.query("SELECT to_regclass('public.automation_jobs') AS queue");
  if (!tables.rows[0].queue) throw new Error('Migration 010 has not been applied');

  // Enqueue is idempotent and collisions cannot silently change job intent.
  const first = await enqueueJob(pool, {
    jobKey: 'expiry_cron', payload: {},
    idempotencyKey: `${prefix}:idempotent`, maxAttempts: 3
  });
  ids.push(first.id);
  const duplicate = await enqueueJob(pool, {
    jobKey: 'expiry_cron', payload: {},
    idempotencyKey: `${prefix}:idempotent`, maxAttempts: 3
  });
  if (first.id !== duplicate.id) throw new Error('Duplicate enqueue created a second job');
  let collisionRejected = false;
  try {
    await enqueueJob(pool, {
      jobKey: 'expiry_cron', payload: {}, tenantId: randomUUID(),
      idempotencyKey: `${prefix}:idempotent`, maxAttempts: 3
    });
  } catch (_) { collisionRejected = true; }
  if (!collisionRejected) throw new Error('Idempotency collision changed or accepted a different job intent');

  // SKIP LOCKED semantics: concurrent workers cannot claim the same queue row.
  const claimed = await Promise.all([
    claimNextJob(pool, { workerId: 'integration-worker-a', leaseSeconds: 60 }),
    claimNextJob(pool, { workerId: 'integration-worker-b', leaseSeconds: 60 })
  ]);
  const winners = claimed.filter((job) => job && job.id === first.id);
  if (winners.length !== 1) throw new Error(`Expected one concurrent claimant, got ${winners.length}`);
  const job = winners[0];
  if (!await renewLease(pool, job.id, job.lease_token, 60)) throw new Error('Lease heartbeat failed');

  // A failed attempt is requeued with bounded retry metadata.
  const retry = await failJob(pool, job.id, job.lease_token, new Error('simulated provider outage'), { retryDelaySeconds: 1 });
  if (!retry || retry.status !== 'queued' || retry.attempt_count !== 1) throw new Error('Failed attempt was not safely requeued');
  await pool.query('UPDATE automation_jobs SET available_at = NOW() WHERE id = $1', [job.id]);
  const second = await claimNextJob(pool, { workerId: 'integration-worker-c', leaseSeconds: 60 });
  if (!second || second.id !== job.id || second.attempt_count !== 2) throw new Error('Retry claim did not increment attempt count');
  if (!await completeJob(pool, second.id, second.lease_token)) throw new Error('Worker could not complete owned job');

  const completed = await pool.query('SELECT status, lease_token, lease_expires_at, attempt_count FROM automation_jobs WHERE id = $1', [job.id]);
  if (completed.rows[0].status !== 'succeeded' || completed.rows[0].lease_token !== null ||
      completed.rows[0].lease_expires_at !== null || completed.rows[0].attempt_count !== 2) {
    throw new Error('Completion did not clear the lease and persist attempts');
  }

  // An exhausted job transitions to dead and cannot be claimed again.
  const terminal = await enqueueJob(pool, {
    jobKey: 'expiry_cron', payload: {},
    idempotencyKey: `${prefix}:terminal`, maxAttempts: 1
  });
  ids.push(terminal.id);
  const finalClaim = await claimNextJob(pool, { workerId: 'integration-worker-d', leaseSeconds: 60 });
  if (!finalClaim || finalClaim.id !== terminal.id) throw new Error('Could not claim terminal test job');
  const dead = await failJob(pool, finalClaim.id, finalClaim.lease_token, 'permanent test failure');
  if (!dead || dead.status !== 'dead') throw new Error('Exhausted job did not move to dead-letter state');
  if (await claimNextJob(pool, { workerId: 'integration-worker-e', leaseSeconds: 60 })) {
    throw new Error('Dead-letter job was claimed again');
  }

  // Invalid job types and payload keys are rejected before reaching the DB.
  let invalidType = false;
  try { await enqueueJob(pool, { jobKey: 'arbitrary_shell', payload: {}, idempotencyKey: `${prefix}:invalid` }); }
  catch (_) { invalidType = true; }
  if (!invalidType) throw new Error('Unregistered automation job type was accepted');

  console.log('ALL DURABLE AUTOMATION QUEUE INTEGRATION CHECKS PASSED');
}

main()
  .catch((err) => { console.error('durable automation queue integration failed:', err); process.exitCode = 1; })
  .finally(async () => {
    try { await pool.query('DELETE FROM automation_job_runs WHERE queue_job_id = ANY($1::uuid[])', [ids]); } catch (_) {}
    try { await pool.query('DELETE FROM automation_jobs WHERE id = ANY($1::uuid[])', [ids]); } catch (_) {}
    await pool.end();
  });
