/**
 * Executes one approved maintenance task at most once.
 *
 * Disruptive tasks are fail-closed: a task that was already claimed by a
 * previous worker is never replayed. Ambiguous outcomes are sent to manual
 * review. Recovery jobs only perform read-only health checks.
 */
const { runAction, exportSnapshot } = require('../routeros-service');
const { enqueueJob } = require('./job-queue');

async function updateTask(pool, job, status, fields = {}) {
  const result = await pool.query(`
    UPDATE router_maintenance_tasks
    SET execution_status = $1,
        execution_error = $2,
        execution_result = $3::jsonb,
        execution_finished_at = CASE WHEN $1 IN ('succeeded', 'failed', 'manual_review', 'skipped') THEN NOW() ELSE execution_finished_at END,
        operation_id = COALESCE($4, operation_id)
    WHERE id = $5 AND window_id = $6 AND tenant_id = $7\n      AND execution_status NOT IN ('succeeded', 'awaiting_verification')
    RETURNING id, execution_status
  `, [
    status,
    fields.error || null,
    JSON.stringify(fields.result || {}),
    fields.operationId || null,
    job.payload.taskId,
    job.payload.windowId,
    job.tenant_id
  ]);
  return result.rows[0] || null;
}

async function saveMaintenanceSnapshot(pool, device, task) {
  const snapshot = await exportSnapshot(device, 'maintenance-snap');
  const result = await pool.query(`
    INSERT INTO config_backups
      (tenant_id, device_id, label, source, contents, size_bytes, created_by)
    VALUES ($1, $2, $3, 'scheduled', $4, $5, $6)
    RETURNING id, label, source, size_bytes, created_at
  `, [
    task.tenant_id, device.id,
    'Maintenance window ' + task.window_id,
    snapshot.contents, snapshot.sizeBytes, task.approved_by || null
  ]);
  return result.rows[0];
}

async function createOperation(pool, task, action, parameters = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const inserted = await client.query(`
      INSERT INTO router_operations
        (tenant_id, device_id, actor_id, action, parameters, status)
      VALUES ($1, $2, $3, $4, $5::jsonb, 'requested')
      RETURNING id
    `, [
      task.tenant_id, task.device_id, task.approved_by || null, action,
      JSON.stringify({ source: 'approved_maintenance_window', windowId: task.window_id, taskId: task.task_id, ...parameters })
    ]);
    const operationId = inserted.rows[0].id;
    await client.query(`
      INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
      VALUES ($1, $2, 'requested', $3::jsonb)
    `, [operationId, task.tenant_id, JSON.stringify({ source: 'maintenance_worker', taskId: task.task_id })]);
    await client.query(`
      UPDATE router_maintenance_tasks
      SET operation_id = $1
      WHERE id = $2 AND tenant_id = $3 AND execution_status = 'running'
    `, [operationId, task.task_id, task.tenant_id]);
    await client.query('COMMIT');
    return operationId;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function markDispatched(pool, task, operationId, action, result) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      UPDATE router_operations
      SET status = 'dispatched', dispatched_at = NOW(), result_summary = $1::jsonb
      WHERE id = $2 AND tenant_id = $3 AND status = 'requested'
    `, [JSON.stringify({ sent: true, source: 'maintenance_worker' }), operationId, task.tenant_id]);
    await client.query(`
      INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
      VALUES ($1, $2, 'dispatched', $3::jsonb)
    `, [operationId, task.tenant_id, JSON.stringify({ source: 'maintenance_worker', action })]);
    await client.query(`
      UPDATE router_maintenance_tasks
      SET execution_status = 'awaiting_verification', execution_result = $1::jsonb
      WHERE id = $2 AND tenant_id = $3 AND operation_id = $4
    `, [JSON.stringify({ sent: true, note: result.note || null }), task.task_id, task.tenant_id, operationId]);
    await enqueueJob(client, {
      jobKey: 'router_recovery_check',
      tenantId: task.tenant_id,
      payload: { action, deviceId: task.device_id, operationId },
      idempotencyKey: 'router-recovery:' + operationId,
      availableAt: new Date(Date.now() + 10000),
      maxAttempts: 10
    });
    await client.query('COMMIT');
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) {}
    // The router command may already have been sent. Attempt a non-transactional
    // idempotent recovery enqueue; if this also fails, leave the task for review.
    try {
      const updated = await pool.query(`
        UPDATE router_operations
        SET status = 'dispatched', dispatched_at = COALESCE(dispatched_at, NOW()),
            result_summary = $1::jsonb
        WHERE id = $2 AND tenant_id = $3 AND status = 'requested'
        RETURNING id
      `, [JSON.stringify({ sent: true, source: 'maintenance_worker', trackingWarning: true }), operationId, task.tenant_id]);
      if (updated.rows.length) {
        await pool.query(`
          INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
          VALUES ($1, $2, 'dispatched_tracking_recovery', $3::jsonb)
        `, [operationId, task.tenant_id, JSON.stringify({ source: 'maintenance_worker', message: 'Recovered dispatch audit after transaction failure' })]);
      }
      await pool.query(`
        UPDATE router_maintenance_tasks
        SET execution_status = 'awaiting_verification'
        WHERE id = $1 AND tenant_id = $2 AND operation_id = $3
          AND execution_status = 'running'
      `, [task.task_id, task.tenant_id, operationId]);
      await enqueueJob(pool, {
        jobKey: 'router_recovery_check',
        tenantId: task.tenant_id,
        payload: { action, deviceId: task.device_id, operationId },
        idempotencyKey: 'router-recovery:' + operationId,
        availableAt: new Date(Date.now() + 10000),
        maxAttempts: 10
      });
      return;
    } catch (fallbackError) {
      throw Object.assign(err, {
        maintenanceDispatchMayHaveOccurred: true, operationId,
        recoveryError: String(fallbackError.message || fallbackError).slice(0, 500)
      });
    }
  } finally {
    client.release();
  }
}

async function finishOperation(pool, task, operationId, status, error) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      UPDATE router_operations
      SET status = $1, completed_at = NOW(), error_message = $2
      WHERE id = $3 AND tenant_id = $4 AND status = 'requested'
    `, [status, error ? String(error.message || error).slice(0, 1000) : null, operationId, task.tenant_id]);
    await client.query(`
      INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
      VALUES ($1, $2, $3, $4::jsonb)
    `, [operationId, task.tenant_id, status, JSON.stringify({ source: 'maintenance_worker', error: error ? String(error.message || error).slice(0, 500) : null })]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function runMaintenanceTask(pool, job, { leaseLost = () => false } = {}) {
  const { taskId, windowId, deviceId } = job.payload;
  const claimClient = await pool.connect();
  let task;
  let claimResult = null;
  try {
    await claimClient.query('BEGIN');
    const selected = await claimClient.query(`
      SELECT t.id AS task_id, t.tenant_id, t.window_id, t.device_id, t.task_type, t.execution_status,
             w.status AS window_status, w.approval_status, w.starts_at, w.ends_at,
             w.approved_by, d.*
      FROM router_maintenance_tasks t
      JOIN router_maintenance_windows w ON w.id = t.window_id AND w.tenant_id = t.tenant_id
      JOIN mikrotik_devices d ON d.id = t.device_id AND d.tenant_id = t.tenant_id
      WHERE t.id = $1 AND t.window_id = $2 AND t.device_id = $3 AND t.tenant_id = $4
      FOR UPDATE OF t, w
    `, [taskId, windowId, deviceId, job.tenant_id]);
    task = selected.rows[0];
    if (!task) {
      await claimClient.query('COMMIT');
      return { skipped: true, reason: 'Task, window or tenant-scoped router no longer exists' };
    }

    if (task.execution_status !== 'queued') {
      if (task.execution_status === 'running') {
        await claimClient.query(`
          UPDATE router_maintenance_tasks
          SET execution_status = 'manual_review',
              execution_error = 'A previous worker claimed this task but did not finalize it. No router command was replayed.',
              execution_finished_at = NOW()
          WHERE id = $1 AND tenant_id = $2 AND execution_status = 'running'
        `, [task.task_id, task.tenant_id]);
        claimResult = { manualReview: true, reason: 'Prior execution may have started' };
      } else {
        claimResult = { skipped: true, reason: 'Task is already ' + task.execution_status };
      }
      await claimClient.query('COMMIT');
      return claimResult;
    }

    if (task.window_status !== 'planned' || task.approval_status !== 'approved') {
      await claimClient.query(`
        UPDATE router_maintenance_tasks
        SET execution_status = 'skipped', execution_error = 'Window is not active and approved',
            execution_finished_at = NOW()
        WHERE id = $1 AND tenant_id = $2 AND execution_status = 'queued'
      `, [task.task_id, task.tenant_id]);
      await claimClient.query('COMMIT');
      return { skipped: true, reason: 'Window is not active and approved' };
    }

    const now = Date.now();
    if (now < new Date(task.starts_at).getTime()) {
      await claimClient.query('COMMIT');
      throw new Error('Maintenance window has not started');
    }
    if (now >= new Date(task.ends_at).getTime()) {
      await claimClient.query(`
        UPDATE router_maintenance_tasks
        SET execution_status = 'skipped', execution_error = 'Maintenance window has ended',
            execution_finished_at = NOW()
        WHERE id = $1 AND tenant_id = $2 AND execution_status = 'queued'
      `, [task.task_id, task.tenant_id]);
      await claimClient.query('COMMIT');
      return { skipped: true, reason: 'Maintenance window has ended' };
    }

    const claimed = await claimClient.query(`
      UPDATE router_maintenance_tasks
      SET execution_status = 'running', execution_started_at = NOW(), execution_error = NULL
      WHERE id = $1 AND tenant_id = $2 AND execution_status = 'queued'
      RETURNING id
    `, [task.task_id, task.tenant_id]);
    await claimClient.query('COMMIT');
    if (!claimed.rows.length) return { skipped: true, reason: 'Task was claimed by another worker' };
  } catch (err) {
    try { await claimClient.query('ROLLBACK'); } catch (_) {}
    throw err;
  } finally {
    claimClient.release();
  }

  if (leaseLost()) {\n    await updateTask(pool, job, 'manual_review', { error: 'Worker lease was lost before task execution; no command was sent.' });\n    return { manualReview: true, reason: 'Worker lease lost before execution' };\n  }\n\n  if (task.task_type === 'routerboard_upgrade') {
    await updateTask(pool, job, 'manual_review', {
      error: 'RouterBOOT upgrade is not supported by the current RouterOS action whitelist; no command was sent.'
    });
    return { manualReview: true, reason: 'RouterBOOT upgrade is not supported' };
  }

  try {
    if (task.task_type === 'firmware_review') {
      const inventory = await runAction(task, 'checkUpgrade');
      await updateTask(pool, job, 'succeeded', { result: inventory });
      return { completed: true, inventory };
    }

    if (task.task_type === 'config_backup') {
      const backup = await saveMaintenanceSnapshot(pool, task, task);
      await updateTask(pool, job, 'succeeded', { result: { backup } });
      return { completed: true, backup };
    }

    if (!['reboot', 'routeros_upgrade'].includes(task.task_type)) {
      await updateTask(pool, job, 'failed', { error: 'Unsupported maintenance task type' });
      return { failed: true, reason: 'Unsupported maintenance task type' };
    }

    // Both reboot and upgrade require a fresh backup immediately before dispatch.
    const backup = await saveMaintenanceSnapshot(pool, task, task);
    if (task.task_type === 'routeros_upgrade') {
      const preflight = await runAction(task, 'checkUpgrade');
      if (preflight.partial || preflight.updateAvailable !== true) {
        await updateTask(pool, job, 'skipped', {
          result: { backup, preflight },
          error: preflight.partial ? 'Fresh firmware preflight was incomplete; no upgrade was sent.' : 'No RouterOS package update is available; no upgrade was sent.'
        });
        return { skipped: true, reason: 'Fresh firmware preflight did not authorize an upgrade' };
      }
    }

    const action = task.task_type === 'reboot' ? 'reboot' : 'installUpgrade';
    const operationId = await createOperation(pool, task, action, { backupId: backup.id });
    try {
      const result = await runAction(task, action, { confirm: true });
      if (!result || result.sent !== true) throw new Error('RouterOS did not confirm command dispatch');
      await markDispatched(pool, task, operationId, action, result);
      return { dispatched: true, operationId, backupId: backup.id };
    } catch (err) {
      if (err.maintenanceDispatchMayHaveOccurred) {
        await updateTask(pool, job, 'manual_review', {
          operationId, error: 'Command may have been sent but durable recovery scheduling failed. Do not retry. ' + String(err.message || err)
        });
        throw err;
      }
      await finishOperation(pool, task, operationId, 'failed', err);
      await updateTask(pool, job, 'manual_review', {
        operationId,
        error: 'The RouterOS dispatch outcome is uncertain. The command will not be retried. ' + String(err.message || err)
      });
      return { manualReview: true, operationId };
    }
  } catch (err) {
    if (err.maintenanceDispatchMayHaveOccurred) throw err;
    await updateTask(pool, job, 'failed', { error: String(err.message || err).slice(0, 1000) });
    throw err;
  }
}

module.exports = { runMaintenanceTask, updateTask };
