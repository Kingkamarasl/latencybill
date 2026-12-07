/**
 * Durable provider webhook event bookkeeping.
 *
 * Failed/unprocessed events remain eligible for a later provider delivery.
 * Successfully processed events are acknowledged as duplicates. Payment
 * settlement itself is idempotent and serialized by invoice/payment row locks.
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

async function markWebhookProcessed(pool, { provider, eventId }) {
  const result = await pool.query(
    'UPDATE webhook_events SET processed = true, processed_at = NOW(), response_status = 200, last_error = NULL WHERE provider = $1 AND event_id = $2 AND processed = false RETURNING id',
    [provider, eventId]
  );
  return result.rows.length > 0;
}

async function markWebhookFailed(pool, { provider, eventId }) {
  if (!eventId) return false;
  const result = await pool.query(
    "UPDATE webhook_events SET response_status = 500, last_error = 'Payment webhook processing failed' WHERE provider = $1 AND event_id = $2 AND processed = false RETURNING id",
    [provider, eventId]
  );
  return result.rows.length > 0;
}

module.exports = { beginWebhookDelivery, markWebhookProcessed, markWebhookFailed };
