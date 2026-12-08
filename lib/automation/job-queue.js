const { randomUUID } = require('crypto');

const ALLOWED_JOB_KEYS = new Set(['expiry_cron', 'router_recovery_check', 'router_maintenance_task']);

function validateJob(jobKey, payload = {}, tenantId = null) {
  if (!ALLOWED_JOB_KEYS.has(jobKey)) throw new TypeError('Unsupported automation job type');
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('Job payload must be an object');
  if (jobKey === 'expiry_cron' && Object.keys(payload).length) throw new TypeError('This job type does not accept payload fields');
  if (jobKey === 'router_maintenance_task') {
    if (!tenantId) throw new TypeError('Maintenance jobs must be tenant-scoped');
    const keys = Object.keys(payload).sort();
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (keys.join(',') !== 'deviceId,taskId,windowId' ||
        !uuid.test(String(payload.deviceId || '')) ||
        !uuid.test(String(payload.taskId || '')) ||
        !uuid.test(String(payload.windowId || ''))) {
      throw new TypeError('Invalid maintenance task job payload');
    }
  }
  if (jobKey === 'router_recovery_check') {
    if (!tenantId) throw new TypeError('Router recovery jobs must be tenant-scoped');
    const keys = Object.keys(payload).sort();
    if (keys.join(',') !== 'action,deviceId,operationId' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(payload.deviceId || '')) ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(payload.operationId || '')) ||
        !['reboot', 'installUpgrade'].includes(payload.action)) {
      throw new TypeError('Invalid router recovery job payload');
    }
  }
  if (tenantId !== null && tenantId !== undefined && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(tenantId))) {
    throw new TypeError('Invalid tenantId');
  }
  return { tenantId: tenantId || null };
}

async function enqueueJob(pool, { jobKey, payload = {}, tenantId = null, idempotencyKey, availableAt = new Date(), maxAttempts = 5 }) {
  const scope = validateJob(jobKey, payload, tenantId);
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || idempotencyKey.length > 255) {
    throw new TypeError('A bounded idempotencyKey is required');
  }
  if (!(availableAt instanceof Date) || !Number.isFinite(availableAt.getTime())) throw new TypeError('availableAt must be a valid Date');
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) throw new TypeError('maxAttempts must be between 1 and 10');

  const result = await pool.query(`
    INSERT INTO automation_jobs
      (tenant_id, job_key, payload, idempotency_key, available_at, max_attempts)
    VALUES ($1, $2, $3::jsonb, $4, $5, $6)
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id, tenant_id, job_key, payload, status, attempt_count, max_attempts, available_at
  `, [scope.tenantId, jobKey, JSON.stringify(payload), idempotencyKey, availableAt, maxAttempts]);
  if (result.rows[0]) return result.rows[0];
  const existing = await pool.query(`
    SELECT id, tenant_id, job_key, payload, status, attempt_count, max_attempts, available_at
    FROM automation_jobs WHERE idempotency_key = $1
  `, [idempotencyKey]);
  const row = existing.rows[0];
  if (!row || row.job_key !== jobKey || String(row.tenant_id || '') !== String(scope.tenantId || '') ||
      JSON.stringify(row.payload) !== JSON.stringify(payload) || row.max_attempts !== maxAttempts) {
    throw new Error('Idempotency key is already associated with a different automation job');
  }
  return row;
}

async function claimNextJob(pool, { workerId, leaseSeconds = 120 } = {}) {
  if (!workerId || typeof workerId !== 'string' || workerId.length > 150) throw new TypeError('workerId is required');
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 900) throw new TypeError('leaseSeconds must be between 30 and 900');

  await pool.query(`
    UPDATE automation_job_runs
    SET status = 'failed', finished_at = NOW(),
        error_message = COALESCE(error_message, 'Worker lease expired before completion'),
        updated_at = NOW()
    WHERE status = 'running' AND queue_job_id IN (
      SELECT id FROM automation_jobs
      WHERE status = 'running' AND lease_expires_at <= NOW()
    )
  `);

  await pool.query(`
    UPDATE automation_jobs
    SET status = 'dead', lease_token = NULL, lease_expires_at = NULL,
        last_error = COALESCE(last_error, 'Worker lease expired after final attempt'),
        updated_at = NOW()
    WHERE status = 'running' AND lease_expires_at <= NOW()
      AND attempt_count >= max_attempts
  `);

  const result = await pool.query(`
    WITH candidate AS (
      SELECT id
      FROM automation_jobs
      WHERE (
        (status = 'queued' AND available_at <= NOW())
        OR (status = 'running' AND lease_expires_at <= NOW() AND attempt_count < max_attempts)
      )
      ORDER BY available_at ASC, created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    )
    UPDATE automation_jobs AS job
    SET status = 'running',
        attempt_count = job.attempt_count + 1,
        lease_token = uuid_generate_v4(),
        lease_expires_at = NOW() + ($2 * INTERVAL '1 second'),
        locked_by = $1,
        started_at = NOW(),
        updated_at = NOW()
    FROM candidate
    WHERE job.id = candidate.id
    RETURNING job.*
  `, [workerId, leaseSeconds]);
  return result.rows[0] || null;
}

async function renewLease(pool, jobId, leaseToken, leaseSeconds = 120) {
  const result = await pool.query(`
    UPDATE automation_jobs
    SET lease_expires_at = NOW() + ($3 * INTERVAL '1 second'), updated_at = NOW()
    WHERE id = $1 AND lease_token = $2 AND status = 'running'
      AND lease_expires_at > NOW()
    RETURNING id
  `, [jobId, leaseToken, leaseSeconds]);
  return result.rowCount === 1;
}

async function completeJob(pool, jobId, leaseToken) {
  const result = await pool.query(`
    UPDATE automation_jobs
    SET status = 'succeeded', completed_at = NOW(),
        lease_token = NULL, lease_expires_at = NULL, locked_by = NULL,
        last_error = NULL, updated_at = NOW()
    WHERE id = $1 AND lease_token = $2 AND status = 'running'
    RETURNING id
  `, [jobId, leaseToken]);
  return result.rowCount === 1;
}

async function failJob(pool, jobId, leaseToken, error, { retryDelaySeconds = 60 } = {}) {
  if (!Number.isInteger(retryDelaySeconds) || retryDelaySeconds < 1 || retryDelaySeconds > 3600) {
    throw new TypeError('retryDelaySeconds must be between 1 and 3600');
  }
  const message = String(error && error.message ? error.message : error || 'Unknown automation error')
    .replace(/\\bBearer\\s+\\S+/ig, 'Bearer [redacted]')
    .replace(/([\"']?(?:password|secret|token|api[_-]?key|client[_-]?secret)[\"']?\\s*[:=]\\s*[\"']?)[^\"'\\s,;}]+([\"']?)/ig, '$1[redacted]$2')
    .slice(0, 2000);
  const result = await pool.query(`
    UPDATE automation_jobs
    SET status = CASE WHEN attempt_count >= max_attempts THEN 'dead' ELSE 'queued' END,
        available_at = CASE WHEN attempt_count >= max_attempts THEN available_at
                            ELSE NOW() + ($3 * INTERVAL '1 second') END,
        lease_token = NULL, lease_expires_at = NULL, locked_by = NULL,
        last_error = $4,
        completed_at = CASE WHEN attempt_count >= max_attempts THEN NOW() ELSE NULL END,
        updated_at = NOW()
    WHERE id = $1 AND lease_token = $2 AND status = 'running'
    RETURNING status, attempt_count, max_attempts, available_at
  `, [jobId, leaseToken, retryDelaySeconds, message]);
  return result.rows[0] || null;
}

module.exports = { ALLOWED_JOB_KEYS, validateJob, enqueueJob, claimNextJob, renewLease, completeJob, failJob };
