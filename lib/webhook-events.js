/**
 * Durable provider webhook event bookkeeping.
 *
 * Failed/unprocessed events remain eligible for a bounded retry schedule.
 * Retry workers claim rows with expiring leases and SKIP LOCKED semantics so
 * multiple processes cannot own the same retry concurrently.
 */
async function beginWebhookDelivery(pool, { provider, eventId, eventType }) {
  if (!provider || !eventId) throw new Error('Webhook provider and event ID are required');
  const inserted = await pool.query(
    'INSERT INTO webhook_events (provider, event_id, event_type, processed) VALUES ($1, $2, $3, false) ON CONFLICT (event_id) DO NOTHING RETURNING id',
    [provider, eventId, eventType || 'unknown']
  );

  if (!inserted.rows.length) {
    const prior = await pool.query(
      'SELECT provider, processed FROM webhook_events WHERE event_id = $1',
      [eventId]
    );
    if (!prior.rows.length || prior.rows[0].provider !== provider) {
      throw new Error('Webhook event ID collision across providers');
    }
    if (prior.rows[0].processed) return { duplicate: true };
  }

  await pool.query(
    'UPDATE webhook_events SET attempt_count = attempt_count + 1, last_attempt_at = NOW(), last_error = NULL WHERE provider = $1 AND event_id = $2 AND processed = false',
    [provider, eventId]
  );
  return { duplicate: false };
}

async function markWebhookProcessed(pool, { provider, eventId, leaseToken = null }) {
  const result = await pool.query(
    `UPDATE webhook_events
     SET processed = true, processed_at = NOW(), response_status = 200,
         last_error = NULL, retry_after_at = NULL,
         retry_lease_token = NULL, retry_lease_expires_at = NULL
     WHERE provider = $1 AND event_id = $2 AND processed = false
       AND ($3::uuid IS NULL OR retry_lease_token = $3::uuid)
     RETURNING id`,
    [provider, eventId, leaseToken]
  );
  return result.rows.length > 0;
}

async function markWebhookFailed(pool, { provider, eventId, leaseToken = null, error = null }) {
  if (!eventId) return false;
  const result = await pool.query(
    `UPDATE webhook_events
     SET response_status = 500,
         last_error = 'Payment webhook processing failed',
         retry_after_at = CASE
           WHEN retry_attempt_count >= 8 THEN NULL
           ELSE NOW() + make_interval(secs => LEAST(3600, 30 * power(2, LEAST(retry_attempt_count, 7))::integer))
         END,
         retry_dead_at = CASE WHEN retry_attempt_count >= 8 THEN NOW() ELSE retry_dead_at END,
         retry_lease_token = NULL,
         retry_lease_expires_at = NULL
     WHERE provider = $1 AND event_id = $2 AND processed = false
       AND ($3::uuid IS NULL OR retry_lease_token = $3::uuid)
     RETURNING id`,
    [provider, eventId, leaseToken]
  );
  return result.rows.length > 0;
}

async function claimWebhookRetries(pool, { limit = 20, leaseSeconds = 120 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new TypeError('limit must be between 1 and 100');
  if (!Number.isInteger(leaseSeconds) || leaseSeconds < 30 || leaseSeconds > 900) {
    throw new TypeError('leaseSeconds must be between 30 and 900');
  }
  const result = await pool.query(`
    WITH due AS (
      SELECT id
      FROM webhook_events
      WHERE provider = 'stripe'
        AND processed = false
        AND retry_dead_at IS NULL
        AND retry_after_at IS NOT NULL
        AND retry_after_at <= NOW()
        AND (retry_lease_expires_at IS NULL OR retry_lease_expires_at < NOW())
      ORDER BY retry_after_at ASC, received_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT $1
    )
    UPDATE webhook_events AS event
    SET retry_lease_token = uuid_generate_v4(),
        retry_lease_expires_at = NOW() + make_interval(secs => $2),
        retry_attempt_count = retry_attempt_count + 1,
        last_retry_at = NOW()
    FROM due
    WHERE event.id = due.id
    RETURNING event.id, event.provider, event.event_id, event.event_type,
              event.retry_attempt_count, event.retry_lease_token
  `, [limit, leaseSeconds]);
  return result.rows;
}

module.exports = {
  beginWebhookDelivery,
  markWebhookProcessed,
  markWebhookFailed,
  claimWebhookRetries
};
