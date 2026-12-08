/**
 * Durable, read-only verification for dispatched RouterOS maintenance commands.
 * This worker never retries the reboot or upgrade command itself.
 */
const { runAction } = require('../routeros-service');

async function verifyRouterRecovery(pool, job) {
  const { operationId, deviceId, action } = job.payload;
  const result = await pool.query(`
    SELECT o.id, o.tenant_id, o.device_id, o.action AS operation_action, o.status AS operation_status,
           d.*
    FROM router_operations o
    JOIN mikrotik_devices d ON d.id = o.device_id AND d.tenant_id = o.tenant_id
    WHERE o.id = $1 AND o.device_id = $2 AND o.tenant_id = $3
      AND o.action = $4
  `, [operationId, deviceId, job.tenant_id, action]);

  const row = result.rows[0];
  // Deleted router/operation or a terminal operation: nothing remains to verify.
  if (!row || row.operation_status !== 'dispatched') return { done: true, skipped: true };

  const health = await runAction(row, 'systemHealth');
  const resource = health.resource || {};
  const identity = health.identity || {};
  const clock = health.clock || {};
  if (!Object.keys(resource).length && !Object.keys(identity).length && !Object.keys(clock).length) {
    throw new Error('Router API connected without usable system-health data');
  }

  const version = resource.version ? String(resource.version).slice(0, 100) : null;
  const uptime = resource.uptime ? String(resource.uptime).slice(0, 100) : null;
  const message = 'Background worker reconnected to RouterOS and received live system data.';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(`
      UPDATE router_operations
      SET status = 'verified', completed_at = NOW(), verification_attempts = $1,
          verified_version = $2, verified_uptime = $3, verification_message = $4
      WHERE id = $5 AND tenant_id = $6 AND device_id = $7 AND status = 'dispatched'
      RETURNING id
    `, [job.attempt_count, version, uptime, message, operationId, job.tenant_id, deviceId]);
    if (updated.rows[0]) {
      await client.query(`
        INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
        VALUES ($1, $2, 'verified', $3::jsonb)
      `, [operationId, job.tenant_id, JSON.stringify({
        attempts: job.attempt_count, version, uptime, message, source: 'background_worker'
      })]);
      await client.query(`
        UPDATE router_maintenance_tasks
        SET execution_status = 'succeeded', execution_finished_at = NOW(),
            execution_error = NULL,
            execution_result = execution_result || $1::jsonb
        WHERE operation_id = $2 AND tenant_id = $3
          AND execution_status IN ('awaiting_verification', 'manual_review')
      `, [JSON.stringify({ verified: true, version, uptime }), operationId, job.tenant_id]);
    }
    await client.query('COMMIT');
    return { done: true, verified: Boolean(updated.rows[0]), version, uptime };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function markRouterRecoveryTimeout(pool, job, error) {
  const { operationId, deviceId } = job.payload;
  const message = 'Router recovery could not be verified within the background retry window. The maintenance command was not repeated.';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const updated = await client.query(`
      UPDATE router_operations
      SET status = 'verification_timeout', completed_at = NOW(),
          verification_attempts = $1, verification_message = $2
      WHERE id = $3 AND tenant_id = $4 AND device_id = $5 AND status = 'dispatched'
      RETURNING id
    `, [job.attempt_count, message, operationId, job.tenant_id, deviceId]);
    if (updated.rows[0]) {
      await client.query(`
        INSERT INTO router_operation_events (operation_id, tenant_id, event_type, details)
        VALUES ($1, $2, 'verification_timeout', $3::jsonb)
      `, [operationId, job.tenant_id, JSON.stringify({
        attempts: job.attempt_count, message, lastError: String(error && error.message || error || '').slice(0, 300),
        source: 'background_worker'
      })]);
      await client.query(`
        UPDATE router_maintenance_tasks
        SET execution_status = 'manual_review', execution_finished_at = NOW(),
            execution_error = $1,
            execution_result = execution_result || $2::jsonb
        WHERE operation_id = $3 AND tenant_id = $4
          AND execution_status = 'awaiting_verification'
      `, [message, JSON.stringify({ verified: false, verificationTimeout: true }), operationId, job.tenant_id]);
    }
    await client.query('COMMIT');
    return Boolean(updated.rows[0]);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { verifyRouterRecovery, markRouterRecoveryTimeout };
