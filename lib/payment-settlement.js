/**
 * Transactional payment settlement.
 *
 * A provider callback may complete only a pending payment attempt created by
 * this application. Invoice row locking serializes settlement against manual
 * payments and concurrent webhook deliveries.
 */
async function completeWebhookPayment(pool, { provider, invoiceId, customerId, amount, currency, intentId }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const invoiceResult = await client.query(
      'SELECT id, customer_id, tenant_id, amount, currency, status FROM invoices WHERE id = $1 FOR UPDATE',
      [invoiceId]
    );
    if (invoiceResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Invoice not found' };
    }
    const invoice = invoiceResult.rows[0];

    if (String(invoice.customer_id) !== String(customerId)) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Customer does not match invoice' };
    }
    if (invoice.status === 'void') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Invoice is void' };
    }

    const paymentResult = await client.query(
      `SELECT id, invoice_id, customer_id, tenant_id, amount, currency, provider, intent_id, status
       FROM payments
       WHERE intent_id = $1 AND provider = $2 AND invoice_id = $3
       FOR UPDATE`,
      [intentId, provider, invoiceId]
    );
    if (!paymentResult.rows.length) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'No matching pending payment attempt' };
    }
    const pending = paymentResult.rows[0];
    if (pending.status === 'completed') {
      await client.query('COMMIT');
      return { ok: true, duplicate: true, invoicePaid: invoice.status === 'paid' };
    }
    if (invoice.status === 'paid') {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Invoice is already marked paid' };
    }

    const paidBefore = await client.query(
      "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = $1 AND tenant_id = $2 AND status = 'completed'",
      [invoiceId, invoice.tenant_id]
    );
    const outstandingBefore = Number((Number(invoice.amount) - Number(paidBefore.rows[0].paid || 0)).toFixed(2));
    if (outstandingBefore <= 0 || Number(pending.amount) > outstandingBefore) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Invoice balance was already settled or the pending amount now exceeds the balance' };
    }

    if (pending.status !== 'pending' ||
        String(pending.customer_id) !== String(customerId) ||
        String(pending.tenant_id) !== String(invoice.tenant_id) ||
        Number(pending.amount).toFixed(2) !== Number(amount).toFixed(2) ||
        String(pending.currency).toUpperCase() !== String(currency).toUpperCase() ||
        String(invoice.currency || pending.currency || 'USD').toUpperCase() !== String(currency).toUpperCase()) {
      await client.query('ROLLBACK');
      return { ok: false, reason: 'Payment amount, currency, customer, or tenant does not match the pending attempt' };
    }

    await client.query(
      "UPDATE payments SET status = 'completed', paid_at = NOW() WHERE id = $1 AND status = 'pending'",
      [pending.id]
    );

    const totals = await client.query(
      "SELECT COALESCE(SUM(amount), 0) AS paid FROM payments WHERE invoice_id = $1 AND tenant_id = $2 AND status = 'completed'",
      [invoiceId, invoice.tenant_id]
    );
    const fullyPaid = Number(totals.rows[0].paid || 0) >= Number(invoice.amount);
    if (fullyPaid) {
      await client.query(
        "UPDATE invoices SET status = 'paid', paid_date = NOW() WHERE id = $1 AND tenant_id = $2 AND status != 'paid'",
        [invoiceId, invoice.tenant_id]
      );
      await client.query(
        "UPDATE customers SET status = 'active', updated_at = NOW() WHERE id = $1 AND tenant_id = $2",
        [customerId, invoice.tenant_id]
      );
    }

    await client.query('COMMIT');
    return { ok: true, duplicate: false, invoicePaid: fullyPaid };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { completeWebhookPayment };
