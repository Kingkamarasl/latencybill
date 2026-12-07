const assert = require('node:assert/strict');
const { completeWebhookPayment } = require('../lib/payment-settlement');

function makePool(options = {}) {
  const state = { queries: [], committed: false, rolledBack: false, released: false, paymentCompleted: false, invoicePaid: false, customerActivated: false };
  const invoice = options.invoice === undefined ? {
    id: 'invoice-1', customer_id: 'customer-1', tenant_id: 'tenant-1',
    amount: '50.00', currency: 'USD', status: 'unpaid'
  } : options.invoice;
  const pending = options.pending === undefined ? {
    id: 'payment-1', invoice_id: 'invoice-1', customer_id: 'customer-1',
    tenant_id: 'tenant-1', amount: '50.00', currency: 'USD',
    provider: 'stripe', intent_id: 'cs_123', status: 'pending'
  } : options.pending;
  let sumCount = 0;
  const client = {
    async query(sql, params = []) {
      state.queries.push({ sql, params });
      if (sql === 'BEGIN') return { rows: [] };
      if (sql === 'COMMIT') { state.committed = true; return { rows: [] }; }
      if (sql === 'ROLLBACK') { state.rolledBack = true; return { rows: [] }; }
      if (sql.includes('FROM invoices')) return { rows: invoice ? [invoice] : [] };
      if (sql.includes('FROM payments') && sql.includes('intent_id')) return { rows: pending ? [pending] : [] };
      if (sql.includes('COALESCE(SUM(amount)')) {
        sumCount++;
        return { rows: [{ paid: sumCount === 1 ? (options.paidBefore || 0) : (options.paidAfter === undefined ? 50 : options.paidAfter) }] };
      }
      if (options.failOnUpdate && sql.includes('UPDATE payments')) throw new Error('simulated database failure');
      if (sql.includes("UPDATE payments SET status = 'completed'")) { state.paymentCompleted = true; return { rows: [] }; }
      if (sql.includes("UPDATE invoices SET status = 'paid'")) { state.invoicePaid = true; return { rows: [] }; }
      if (sql.includes("UPDATE customers SET status = 'active'")) { state.customerActivated = true; return { rows: [] }; }
      return { rows: [] };
    },
    release() { state.released = true; }
  };
  return { state, async connect() { return client; } };
}

const base = {
  provider: 'stripe', invoiceId: 'invoice-1', customerId: 'customer-1',
  amount: 50, currency: 'USD', intentId: 'cs_123'
};

(async () => {
  {
    const pool = makePool();
    const result = await completeWebhookPayment(pool, base);
    assert.deepEqual(result, { ok: true, duplicate: false, invoicePaid: true });
    assert.equal(pool.state.paymentCompleted, true);
    assert.equal(pool.state.invoicePaid, true);
    assert.equal(pool.state.customerActivated, true);
    assert.equal(pool.state.committed, true);
    assert.equal(pool.state.released, true);
  }
  {
    const pool = makePool({ invoice: { id: 'invoice-1', customer_id: 'customer-1', tenant_id: 'tenant-1', amount: '100.00', currency: 'USD', status: 'unpaid' }, paidAfter: 50 });
    const result = await completeWebhookPayment(pool, base);
    assert.deepEqual(result, { ok: true, duplicate: false, invoicePaid: false });
    assert.equal(pool.state.paymentCompleted, true);
    assert.equal(pool.state.invoicePaid, false);
    assert.equal(pool.state.customerActivated, false);
  }
  {
    const pool = makePool();
    const result = await completeWebhookPayment(pool, { ...base, amount: 5 });
    assert.equal(result.ok, false);
    assert.equal(pool.state.paymentCompleted, false);
    assert.equal(pool.state.rolledBack, true);
  }
  {
    const pool = makePool();
    const result = await completeWebhookPayment(pool, { ...base, currency: 'EUR' });
    assert.equal(result.ok, false);
    assert.equal(pool.state.paymentCompleted, false);
  }
  {
    const pool = makePool({ paidBefore: 20 });
    const result = await completeWebhookPayment(pool, base);
    assert.equal(result.ok, false);
    assert.match(result.reason, /exceeds the balance/);
  }
  {
    const pool = makePool({ pending: { id: 'payment-1', invoice_id: 'invoice-1', customer_id: 'customer-1', tenant_id: 'tenant-1', amount: '50.00', currency: 'USD', provider: 'stripe', intent_id: 'cs_123', status: 'completed' } });
    const result = await completeWebhookPayment(pool, base);
    assert.deepEqual(result, { ok: true, duplicate: true, invoicePaid: false });
    assert.equal(pool.state.paymentCompleted, false);
  }
  {
    const pool = makePool({ pending: null });
    const result = await completeWebhookPayment(pool, base);
    assert.equal(result.ok, false);
    assert.match(result.reason, /No matching pending/);
  }
  {
    const pool = makePool({ invoice: { id: 'invoice-1', customer_id: 'someone-else', tenant_id: 'tenant-1', amount: '50.00', currency: 'USD', status: 'unpaid' } });
    const result = await completeWebhookPayment(pool, base);
    assert.equal(result.ok, false);
    assert.match(result.reason, /Customer does not match/);
  }
  {
    const pool = makePool({ failOnUpdate: true });
    await assert.rejects(() => completeWebhookPayment(pool, base), /simulated database failure/);
    assert.equal(pool.state.rolledBack, true);
    assert.equal(pool.state.released, true);
  }

  console.log('payment-settlement: all checks passed');
})().catch((err) => { console.error(err); process.exit(1); });
