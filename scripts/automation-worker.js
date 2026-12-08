#!/usr/bin/env node
/**
 * Durable automation worker.
 * Only explicitly registered, bounded job handlers may execute here.
 */
require('dotenv').config();
const { Pool } = require('pg');
const { spawn } = require('child_process');
const { randomUUID } = require('crypto');
const {
  claimNextJob, renewLease, completeJob, failJob, validateJob
} = require('../lib/automation/job-queue');
const { tenantScopedEnvironment } = require('../lib/automation/tenant-scope');
const { verifyRouterRecovery, markRouterRecoveryTimeout } = require('../lib/automation/router-recovery');
const { runMaintenanceTask, updateTask } = require('../lib/automation/router-maintenance-worker');

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('DATABASE_URL is required');
  process.exit(1);
}

const WORKER_ID = process.env.AUTOMATION_WORKER_ID || `worker-${process.pid}-${randomUUID().slice(0, 8)}`;
const LEASE_SECONDS = Math.min(900, Math.max(30, Number(process.env.AUTOMATION_LEASE_SECONDS) || 120));
const IDLE_POLL_MS = Math.min(30000, Math.max(1000, Number(process.env.AUTOMATION_POLL_MS) || 5000));
const JOB_TIMEOUT_MS = Math.min(60 * 60 * 1000, Math.max(60000, Number(process.env.AUTOMATION_JOB_TIMEOUT_MS) || 45 * 60 * 1000));
const pool = new Pool({ connectionString: DATABASE_URL, max: 5 });
let stopping = false;
let activeChild = null;

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function safeDiagnostic(value) {
  return String(value || '')
    .replace(/\\bBearer\\s+\\S+/ig, 'Bearer [redacted]')
    .replace(/([\"']?(?:password|secret|token|api[_-]?key|client[_-]?secret)[\"']?\\s*[:=]\\s*[\"']?)[^\"'\\s,;}]+([\"']?)/ig, '$1[redacted]$2')
    .slice(0, 2000);
}

function runExpiryCron(job, runId, leaseLost) {
  const validated = validateJob(job.job_key, job.payload, job.tenant_id);
  const env = { ...process.env, TENANT_ID: validated.tenantId || '' };
  if (validated.tenantId) Object.assign(env, tenantScopedEnvironment(env, validated.tenantId));
  env.AUTOMATION_QUEUE_JOB_ID = job.id;
  env.AUTOMATION_QUEUE_ATTEMPT = String(job.attempt_count);
  env.AUTOMATION_QUEUE_RUN_ID = runId;

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [require('path').join(__dirname, 'expiry-cron.js')], {
      env, stdio: ['ignore', 'pipe', 'pipe']
    });
    activeChild = child;
    let output = '';
    let settled = false;
    const append = (chunk) => { output = (output + chunk.toString()).slice(-12000); };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const timeout = setTimeout(() => child.kill('SIGTERM'), JOB_TIMEOUT_MS);
    const abortCheck = setInterval(() => {
      if (leaseLost()) child.kill('SIGTERM');
    }, 1000);
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(abortCheck);
      activeChild = null;
      reject(err);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      clearInterval(abortCheck);
      activeChild = null;
      if (leaseLost()) return reject(new Error('Worker lease was lost; child execution was stopped'));
      if (code === 0) return resolve({ exitCode: code, output });
      reject(new Error(`expiry_cron exited with code ${code} signal ${signal || 'none'}: ${output.slice(-4000)}`));
    });
  });
}

async function createRun(job) {
  const scopeKey = job.tenant_id || 'all-tenants';
  const idempotencyKey = `queue:${job.id}:${job.attempt_count}`;
  const result = await pool.query(`
    INSERT INTO automation_job_runs
      (tenant_id, job_key, scope_key, status, attempt_count, max_attempts,
       idempotency_key, queue_job_id, started_at)
    VALUES ($1, $2, $3, 'running', $4, $5, $6, $7, NOW())
    RETURNING id
  `, [job.tenant_id, job.job_key, scopeKey, job.attempt_count, job.max_attempts, idempotencyKey, job.id]);
  return result.rows[0].id;
}

async function processJob(job) {
  let lostLease = false;
  let heartbeatBusy = false;
  const runId = await createRun(job);
  const heartbeat = setInterval(async () => {
    if (heartbeatBusy || lostLease) return;
    heartbeatBusy = true;
    try {
      if (!await renewLease(pool, job.id, job.lease_token, LEASE_SECONDS)) {
        lostLease = true;
        if (activeChild) activeChild.kill('SIGTERM');
      }
    } catch (err) {
      console.error('Automation lease heartbeat failed:', err.message);
      // Fail closed if lease renewal cannot be confirmed.
      lostLease = true;
      if (activeChild) activeChild.kill('SIGTERM');
    } finally {
      heartbeatBusy = false;
    }
  }, Math.max(10000, Math.floor(LEASE_SECONDS * 1000 / 3)));
  heartbeat.unref();

  try {
    validateJob(job.job_key, job.payload, job.tenant_id);
    let result;
    if (job.job_key === 'expiry_cron') {
      result = await runExpiryCron(job, runId, () => lostLease);
    } else if (job.job_key === 'router_recovery_check') {
      if (lostLease()) throw new Error('Worker lease was lost before router recovery check');
      result = await verifyRouterRecovery(pool, job);
    } else if (job.job_key === 'router_maintenance_task') {
      if (lostLease()) throw new Error('Worker lease was lost before maintenance task execution');
      result = await runMaintenanceTask(pool, job, { leaseLost: () => lostLease });
    } else {
      throw new Error(`No registered handler for job type: ${job.job_key}`);
    }
    if (!await completeJob(pool, job.id, job.lease_token)) {
      throw new Error('Job completed but its queue lease was no longer owned by this worker');
    }
    console.log(`Completed ${job.job_key} job ${job.id} attempt ${job.attempt_count}`);
    return result;
  } catch (err) {
    if (job.job_key === 'router_maintenance_task') {
      try {
        await updateTask(pool, job, 'manual_review', {
          error: 'Maintenance worker failed. The task will not be replayed automatically. ' + String(err.message || err).slice(0, 800)
        });
      } catch (taskErr) {
        console.error('Could not mark maintenance task for manual review:', taskErr.message);
      }
    }
    const retryDelaySeconds = job.job_key === 'router_recovery_check'
      ? 12 + Math.floor(Math.random() * 4)
      : Math.min(1800, 30 * (2 ** Math.max(0, job.attempt_count - 1))) + Math.floor(Math.random() * 10);
    const failed = await failJob(pool, job.id, job.lease_token, err, { retryDelaySeconds });
    await pool.query(`
      UPDATE automation_job_runs
      SET status = 'failed', finished_at = NOW(), error_message = $2, updated_at = NOW()
      WHERE id = $1 AND status = 'running'
    `, [runId, String(err.message || err).slice(0, 2000)]);
    if (failed && failed.status === 'dead' && job.job_key === 'router_recovery_check') {
      await markRouterRecoveryTimeout(pool, job, err);
    }
    if (!failed) console.error(`Could not finalize queue job ${job.id}; lease may have expired`);
    else console.error(`Job ${job.id} ${failed.status}; attempt ${failed.attempt_count}/${failed.max_attempts}; next eligible ${failed.available_at}`);
    throw err;
  } finally {
    clearInterval(heartbeat);
  }
}

async function main() {
  console.log(`Automation worker ${WORKER_ID} started; lease=${LEASE_SECONDS}s`);
  while (!stopping) {
    let job;
    try {
      job = await claimNextJob(pool, { workerId: WORKER_ID, leaseSeconds: LEASE_SECONDS });
      if (!job) {
        await sleep(IDLE_POLL_MS);
        continue;
      }
      console.log(`Claimed ${job.job_key} ${job.id} attempt ${job.attempt_count}/${job.max_attempts}`);
      await processJob(job);
    } catch (err) {
      console.error('Automation worker cycle failed:', safeDiagnostic(err.message));
      if (!stopping) await sleep(IDLE_POLL_MS);
    }
  }
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`Automation worker received ${signal}; finishing current job`);
  // Keep the active child alive during graceful shutdown. The lease heartbeat
  // remains active until processJob finishes.
}
process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
process.on('SIGINT', () => { void shutdown('SIGINT'); });

main()
  .catch((err) => { console.error('Automation worker stopped:', err); process.exitCode = 1; })
  .finally(async () => {
    try { await pool.end(); } catch (_) {}
  });
