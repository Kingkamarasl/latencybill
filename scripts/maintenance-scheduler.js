#!/usr/bin/env node
/**
 * Enqueue approved maintenance tasks when their maintenance window begins.
 * Run every minute. The scheduler never connects to RouterOS.
 */
require('dotenv').config();
const { Pool } = require('pg');
const { enqueueJob } = require('../lib/automation/job-queue');

async function enqueueDueMaintenanceTasks(pool, now = new Date()) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Expired work is terminally skipped. A queued job left in the queue will
    // see this state and safely no-op when claimed later.
    await client.query(`
      UPDATE router_maintenance_tasks t
      SET execution_status = 'skipped',
          execution_error = 'Maintenance window ended before this task started',
          execution_finished_at = NOW()
      FROM router_maintenance_windows w
      WHERE w.id = t.window_id AND w.tenant_id = t.tenant_id
        AND w.status = 'planned' AND w.approval_status = 'approved'
        AND w.ends_at <= $1
        AND t.execution_status IN ('not_scheduled', 'queued')
    `, [now]);

    // If a worker disappeared while a task was running, do not replay it.
    // Mark it for human review after the maximum queue lease plus a generous
    // allowance for slow RouterOS snapshot operations.
    await client.query(`
      UPDATE router_maintenance_tasks
      SET execution_status = 'manual_review',
          execution_error = 'Worker did not finalize this task before the recovery deadline. No command was replayed.',
          execution_finished_at = NOW()
      WHERE execution_status = 'running'
        AND execution_started_at < $1::timestamptz - INTERVAL '25 minutes'
    `, [now]);

    const due = await client.query(`
      SELECT t.id, t.tenant_id, t.window_id, t.device_id, w.starts_at
      FROM router_maintenance_tasks t
      JOIN router_maintenance_windows w ON w.id = t.window_id AND w.tenant_id = t.tenant_id
      WHERE w.status = 'planned' AND w.approval_status = 'approved'
        AND w.starts_at <= $1 AND w.ends_at > $1
        AND t.execution_status = 'not_scheduled'
      ORDER BY w.starts_at ASC,
        CASE t.task_type
          WHEN 'config_backup' THEN 1
          WHEN 'firmware_review' THEN 2
          WHEN 'routeros_upgrade' THEN 3
          WHEN 'reboot' THEN 4
          ELSE 5
        END,
        t.created_at ASC
      FOR UPDATE OF t SKIP LOCKED
      LIMIT 100
    `, [now]);

    const queued = [];
    for (const task of due.rows) {
      const job = await enqueueJob(client, {
        jobKey: 'router_maintenance_task',
        tenantId: task.tenant_id,
        payload: { taskId: task.id, windowId: task.window_id, deviceId: task.device_id },
        idempotencyKey: 'maintenance-task:' + task.id,
        availableAt: new Date(now),
        maxAttempts: 1
      });
      await client.query(`
        UPDATE router_maintenance_tasks
        SET execution_status = 'queued'
        WHERE id = $1 AND tenant_id = $2 AND execution_status = 'not_scheduled'
      `, [task.id, task.tenant_id]);
      queued.push({ taskId: task.id, jobId: job.id });
    }
    await client.query('COMMIT');
    return { queued: queued.length, tasks: queued };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
  try {
    const result = await enqueueDueMaintenanceTasks(pool);
    if (result.queued) console.log('Queued ' + result.queued + ' approved maintenance task(s)');
  } finally {
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err) => { console.error('Maintenance scheduler failed:', err.message); process.exitCode = 1; });
}

module.exports = { enqueueDueMaintenanceTasks };
