/**
 * Platform Admin — automation operations console.
 *
 * Read-only job observability. Access is restricted to the separate platform
 * staff realm and the existing jobs.view RBAC permission. Tenant operators
 * never reach this cross-tenant API.
 */
const express = require('express');
const { createRateLimiter } = require('../../lib/enrollment-service');
const { makePlatformGuards } = require('./guards');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES = new Set(['queued', 'running', 'succeeded', 'failed', 'skipped']);

function safeError(value) {
  if (!value) return null;
  return String(value)
    .replace(/\bBearer\s+\S+/ig, 'Bearer [redacted]')
    .replace(/(["']?(?:password|secret|token|api[_-]?key|client[_-]?secret)["']?\s*[:=]\s*["']?)[^"'\s,;}]+(["']?)/ig, '$1[redacted]$2')
    .slice(0, 2000);
}

function registerPlatformAutomationRoutes(router, { pool, auditService, guards }) {
  const { requireStaffSession, requirePerm } = guards;
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const readLimiter = createRateLimiter({ windowMs: 60000, max: 60, message: 'Too many automation-console requests — slow down' });

  router.get('/automation/summary', readLimiter, requireStaffSession, requirePerm('jobs.view'), wrap(async (_req, res) => {
    const [totals, recentFailures, byJob, queueTotals] = await Promise.all([
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS runs_24h,
          COUNT(*) FILTER (WHERE status = 'running')::int AS running,
          COUNT(*) FILTER (WHERE status = 'queued')::int AS queued,
          COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= NOW() - INTERVAL '24 hours')::int AS failed_24h,
          COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_total,
          MAX(created_at) AS last_run_at
        FROM automation_job_runs
      `),
      pool.query(`
        SELECT id, job_key, scope_key, status, error_message, created_at, finished_at
        FROM automation_job_runs
        WHERE status = 'failed'
        ORDER BY created_at DESC
        LIMIT 5
      `),
      pool.query(`
        SELECT job_key,
          COUNT(*) FILTER (WHERE created_at >= NOW() - INTERVAL '24 hours')::int AS runs_24h,
          COUNT(*) FILTER (WHERE status = 'failed' AND created_at >= NOW() - INTERVAL '24 hours')::int AS failed_24h,
          MAX(created_at) AS last_run_at
        FROM automation_job_runs
        GROUP BY job_key
        ORDER BY job_key
      `),
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE status = 'queued')::int AS queued,
          COUNT(*) FILTER (WHERE status = 'running')::int AS running,
          COUNT(*) FILTER (WHERE status = 'dead')::int AS dead,
          MIN(available_at) FILTER (WHERE status = 'queued') AS oldest_queued_at
        FROM automation_jobs
      `)
    ]);

    res.json({
      metrics: totals.rows[0],
      queue: queueTotals.rows[0],
      recentFailures: recentFailures.rows.map((row) => ({ ...row, error_message: safeError(row.error_message) })),
      byJob: byJob.rows
    });
  }));

  router.get('/automation/jobs', readLimiter, requireStaffSession, requirePerm('jobs.view'), wrap(async (req, res) => {
    const status = req.query.status ? String(req.query.status) : null;
    const jobKey = req.query.jobKey ? String(req.query.jobKey).trim() : null;
    const tenantId = req.query.tenantId ? String(req.query.tenantId).trim() : null;
    const limitRaw = req.query.limit === undefined ? 25 : Number(req.query.limit);
    const cursor = req.query.cursor === undefined ? null : String(req.query.cursor);
    let cursorCreatedAt = null;
    let cursorId = null;

    if (status && !STATUSES.has(status)) return res.status(400).json({ error: 'Invalid job status filter' });
    if (jobKey && !/^[a-z0-9_.-]{1,100}$/i.test(jobKey)) return res.status(400).json({ error: 'Invalid job key filter' });
    if (tenantId && !UUID_RE.test(tenantId)) return res.status(400).json({ error: 'Invalid tenant ID filter' });
    if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) return res.status(400).json({ error: 'limit must be between 1 and 100' });
    if (cursor) {
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(cursor)) return res.status(400).json({ error: 'Invalid pagination cursor' });
      try {
        const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
        const separator = decoded.lastIndexOf('|');
        const date = new Date(decoded.slice(0, separator));
        const id = decoded.slice(separator + 1);
        if (separator < 0 || !Number.isFinite(date.getTime()) || !UUID_RE.test(id) || Buffer.from(decoded).toString('base64url') !== cursor) {
          return res.status(400).json({ error: 'Invalid pagination cursor' });
        }
        cursorCreatedAt = date.toISOString();
        cursorId = id;
      } catch (_) {
        return res.status(400).json({ error: 'Invalid pagination cursor' });
      }
    }

    const result = await pool.query(`
      SELECT id, tenant_id, job_key, scope_key, status, attempt_count, max_attempts,
             idempotency_key, scheduled_at, started_at, finished_at, result,
             error_message, created_at, updated_at
      FROM automation_job_runs
      WHERE ($1::text IS NULL OR status = $1)
        AND ($2::text IS NULL OR job_key = $2)
        AND ($3::uuid IS NULL OR tenant_id = $3)
        AND ($4::timestamptz IS NULL OR (created_at, id) < ($4::timestamptz, $5::uuid))
      ORDER BY created_at DESC, id DESC
      LIMIT $6
    `, [status, jobKey, tenantId, cursorCreatedAt, cursorId, limitRaw + 1]);

    const hasMore = result.rows.length > limitRaw;
    const rows = result.rows.slice(0, limitRaw);
    const jobs = rows.map((row) => ({ ...row, error_message: safeError(row.error_message) }));
    const last = jobs[jobs.length - 1];
    const nextCursor = hasMore && last
      ? Buffer.from(`${new Date(last.created_at).toISOString()}|${last.id}`).toString('base64url')
      : null;
    res.json({ jobs, nextCursor });
  }));


  router.get('/automation/queue', readLimiter, requireStaffSession, requirePerm('jobs.view'), wrap(async (req, res) => {
    const status = req.query.status ? String(req.query.status) : null;
    const limit = req.query.limit === undefined ? 25 : Number(req.query.limit);
    if (status && !new Set(['queued', 'running', 'succeeded', 'dead']).has(status)) {
      return res.status(400).json({ error: 'Invalid queue status filter' });
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({ error: 'limit must be between 1 and 100' });
    }
    const result = await pool.query(`
      SELECT id, tenant_id, job_key, status, attempt_count, max_attempts,
             available_at, lease_expires_at, locked_by, last_error, created_at, updated_at
      FROM automation_jobs
      WHERE ($1::text IS NULL OR status = $1)
      ORDER BY created_at DESC, id DESC
      LIMIT $2
    `, [status, limit]);
    res.json({ jobs: result.rows.map((job) => ({ ...job, last_error: safeError(job.last_error) })) });
  }));

  router.get('/automation/jobs/:id', readLimiter, requireStaffSession, requirePerm('jobs.view'), wrap(async (req, res) => {
    if (!UUID_RE.test(req.params.id)) return res.status(400).json({ error: 'Invalid job run ID' });
    const result = await pool.query(`
      SELECT id, tenant_id, job_key, scope_key, status, attempt_count, max_attempts,
             idempotency_key, scheduled_at, started_at, finished_at, result,
             error_message, created_at, updated_at
      FROM automation_job_runs
      WHERE id = $1
      LIMIT 1
    `, [req.params.id]);
    if (!result.rows.length) return res.status(404).json({ error: 'Automation run not found' });
    const job = { ...result.rows[0], error_message: safeError(result.rows[0].error_message) };
    res.json({ job });
  }));

  return router;
}

module.exports = { registerPlatformAutomationRoutes, safeError };
