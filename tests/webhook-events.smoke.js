const assert = require('node:assert/strict');
const { beginWebhookDelivery, markWebhookProcessed, markWebhookFailed } = require('../lib/webhook-events');

function makePool() {
  const rows = new Map();
  return {
    rows,
    async query(sql, params = []) {
      if (sql.startsWith('INSERT INTO webhook_events')) {
        const [provider, eventId, eventType] = params;
        if (rows.has(eventId)) return { rows: [] };
        rows.set(eventId, { provider, event_id: eventId, event_type: eventType, processed: false, attempt_count: 0, last_error: null });
        return { rows: [{ id: eventId }] };
      }
      if (sql.startsWith('SELECT provider, processed')) {
        const row = rows.get(params[0]);
        return { rows: row ? [{ provider: row.provider, processed: row.processed }] : [] };
      }
      if (sql.startsWith('UPDATE webhook_events SET attempt_count')) {
        const row = rows.get(params[1]);
        if (row && row.provider === params[0] && !row.processed) {
          row.attempt_count += 1;
          row.last_error = null;
        }
        return { rows: [] };
      }
      if (sql.includes('UPDATE webhook_events') && sql.includes('processed = true')) {
        const row = rows.get(params[1]);
        if (row && row.provider === params[0] && !row.processed) {
          row.processed = true;
          row.last_error = null;
          return { rows: [{ id: params[1] }] };
        }
        return { rows: [] };
      }
      if (sql.includes('UPDATE webhook_events') && sql.includes('response_status = 500')) {
        const row = rows.get(params[1]);
        if (row && row.provider === params[0] && !row.processed) {
          row.last_error = 'Payment webhook processing failed';
          return { rows: [{ id: params[1] }] };
        }
        return { rows: [] };
      }
      throw new Error('Unexpected SQL: ' + sql);
    }
  };
}

(async () => {
  const pool = makePool();
  const first = await beginWebhookDelivery(pool, { provider: 'stripe', eventId: 'evt_1', eventType: 'checkout.session.completed' });
  assert.deepEqual(first, { duplicate: false });
  assert.equal(pool.rows.get('evt_1').attempt_count, 1);

  assert.equal(await markWebhookFailed(pool, { provider: 'stripe', eventId: 'evt_1' }), true);
  assert.equal(pool.rows.get('evt_1').processed, false);

  const retry = await beginWebhookDelivery(pool, { provider: 'stripe', eventId: 'evt_1', eventType: 'checkout.session.completed' });
  assert.deepEqual(retry, { duplicate: false });
  assert.equal(pool.rows.get('evt_1').attempt_count, 2);
  assert.equal(pool.rows.get('evt_1').last_error, null);

  assert.equal(await markWebhookProcessed(pool, { provider: 'stripe', eventId: 'evt_1' }), true);
  const duplicate = await beginWebhookDelivery(pool, { provider: 'stripe', eventId: 'evt_1', eventType: 'checkout.session.completed' });
  assert.deepEqual(duplicate, { duplicate: true });
  assert.equal(pool.rows.get('evt_1').attempt_count, 2);

  await assert.rejects(
    () => beginWebhookDelivery(pool, { provider: 'mock', eventId: 'evt_1', eventType: 'checkout.session.completed' }),
    /collision across providers/
  );
  await assert.rejects(
    () => beginWebhookDelivery(pool, { provider: 'stripe', eventId: '', eventType: 'x' }),
    /required/
  );

  console.log('webhook-events: all checks passed');
})().catch((err) => { console.error(err); process.exit(1); });
