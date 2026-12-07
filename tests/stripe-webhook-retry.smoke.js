const assert = require('node:assert/strict');
const { claimWebhookRetries, markWebhookFailed, markWebhookProcessed } = require('../lib/webhook-events');
const { processStripeWebhookRetry } = require('../lib/stripe-webhook-retry');

async function testClaimAndLeaseFencing() {
  const claimed = [];
  const pool = {
    async query(sql, params) {
      if (sql.includes('FOR UPDATE SKIP LOCKED')) {
        assert.match(sql, /provider = 'stripe'/);
        assert.match(sql, /retry_dead_at IS NULL/);
        assert.deepEqual(params, [10, 90]);
        return { rows: [{ event_id: 'evt_retry', retry_lease_token: '123e4567-e89b-42d3-a456-426614174000' }] };
      }
      if (sql.includes('SET response_status = 500')) {
        claimed.push({ failed: true, params });
        return { rows: [{ id: 'row-1' }] };
      }
      if (sql.includes('SET processed = true')) {
        claimed.push({ processed: true, params });
        return { rows: [{ id: 'row-1' }] };
      }
      throw new Error('Unexpected SQL: ' + sql);
    }
  };

  const rows = await claimWebhookRetries(pool, { limit: 10, leaseSeconds: 90 });
  assert.equal(rows.length, 1);
  assert.equal(await markWebhookFailed(pool, {
    provider: 'stripe', eventId: 'evt_retry', leaseToken: rows[0].retry_lease_token
  }), true);
  assert.equal(await markWebhookProcessed(pool, {
    provider: 'stripe', eventId: 'evt_retry', leaseToken: rows[0].retry_lease_token
  }), true);
  assert.equal(claimed.length, 2);
  await assert.rejects(() => claimWebhookRetries(pool, { limit: 101 }), /limit/);
  await assert.rejects(() => claimWebhookRetries(pool, { leaseSeconds: 10 }), /leaseSeconds/);
}

async function testVerifiedEventReplay() {
  const queries = [];
  let paidSumReads = 0;
  const client = {
    async query(sql, params = []) {
      queries.push(sql);
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('FROM invoices WHERE id = $1 FOR UPDATE')) {
        return { rows: [{ id: 'inv-1', customer_id: 'cus-local-1', tenant_id: 'tenant-1', amount: '25.00', currency: 'USD', status: 'unpaid' }] };
      }
      if (sql.includes('FROM payments') && sql.includes('FOR UPDATE')) {
        return { rows: [{ id: 'pay-1', invoice_id: 'inv-1', customer_id: 'cus-local-1', tenant_id: 'tenant-1', amount: '25.00', currency: 'USD', provider: 'stripe', intent_id: 'cs_test_1', status: 'pending' }] };
      }
      if (sql.includes('SELECT COALESCE(SUM(amount), 0) AS paid')) {
        paidSumReads += 1;
        return { rows: [{ paid: paidSumReads === 1 ? '0.00' : '25.00' }] };
      }
      if (sql.includes('UPDATE payments SET status')) return { rows: [] };
      if (sql.includes('UPDATE invoices SET status')) return { rows: [] };
      if (sql.includes('UPDATE customers SET status')) return { rows: [] };
      throw new Error('Unexpected settlement SQL: ' + sql);
    },
    release() {}
  };

  const pool = {
    connect: async () => client,
    async query(sql, params = []) {
      queries.push(sql);
      if (sql.includes('SET processed = true')) return { rows: [{ id: 'webhook-row-1' }] };
      if (sql.includes('SET response_status = 500')) return { rows: [{ id: 'webhook-row-1' }] };
      throw new Error('Unexpected pool SQL: ' + sql);
    }
  };
  const record = {
    event_id: 'evt_verified',
    event_type: 'checkout.session.completed',
    retry_lease_token: '123e4567-e89b-42d3-a456-426614174000'
  };
  const gateway = {
    currency: 'USD',
    fromSmallestUnit: (amount) => amount / 100,
    async retrieveEvent(id) {
      assert.equal(id, 'evt_verified');
      return {
        id,
        type: 'checkout.session.completed',
        data: { object: {
          id: 'cs_test_1',
          payment_status: 'paid',
          amount_total: 2500,
          currency: 'usd',
          metadata: { customerId: 'cus-local-1', invoiceId: 'inv-1' }
        } }
      };
    }
  };

  const result = await processStripeWebhookRetry({ pool, gateway, record });
  assert.deepEqual(result, { processed: true, staleLease: false, eventType: 'checkout.session.completed' });
  assert.ok(queries.includes('BEGIN'));
  assert.ok(queries.includes('COMMIT'));
}

async function testUnpaidEventCannotSettle() {
  let failed = false;
  const pool = {
    async query(sql) {
      if (sql.includes('SET response_status = 500')) { failed = true; return { rows: [{ id: 'row-1' }] }; }
      throw new Error('Unexpected SQL: ' + sql);
    }
  };
  const gateway = {
    async retrieveEvent(id) {
      return { id, type: 'checkout.session.completed', data: { object: {
        id: 'cs_unpaid', payment_status: 'unpaid', amount_total: 1000, currency: 'usd',
        metadata: { customerId: 'cus-1', invoiceId: 'inv-1' }
      } } };
    }
  };
  await assert.rejects(
    () => processStripeWebhookRetry({
      pool, gateway,
      record: { event_id: 'evt_unpaid', retry_lease_token: '123e4567-e89b-42d3-a456-426614174000' }
    }),
    /not confirmed as paid/
  );
  assert.equal(failed, true);
}

(async () => {
  await testClaimAndLeaseFencing();
  await testVerifiedEventReplay();
  await testUnpaidEventCannotSettle();
  console.log('stripe-webhook-retry: all checks passed');
})().catch((error) => { console.error(error); process.exit(1); });
