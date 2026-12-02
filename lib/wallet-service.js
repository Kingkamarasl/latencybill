/**
 * Prepaid Wallet Service (Phase 3)
 * --------------------------------
 * Customers maintain a balance. Plans auto-renew from the wallet.
 * Supports top-ups, plan renewals, and balance-based suspension.
 */

class WalletService {
  constructor(pool) {
    this.pool = pool;
  }

  /**
   * Get customer wallet balance (tenant-scoped).
   */
  async getBalance(customerId, tenantId) {
    const result = await this.pool.query(
      'SELECT credit_balance FROM customers WHERE id = $1 AND tenant_id = $2',
      [customerId, tenantId]
    );
    if (result.rows.length === 0) throw new Error('Customer not found');
    return parseFloat(result.rows[0].credit_balance || 0);
  }

  /**
   * Top up customer wallet.
   * Returns { balanceAfter, transactionId }
   */
  async topUp({ customerId, amount, reference, description, tenantId }) {
    const numericAmount = parseFloat(amount);
    if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
      throw new Error('Amount must be a positive number');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      // Lock customer row (tenant-scoped)
      const current = await client.query(
        'SELECT credit_balance FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [customerId, tenantId]
      );
      if (current.rows.length === 0) throw new Error('Customer not found');

      const currentBalance = parseFloat(current.rows[0].credit_balance || 0);
      const newBalance = currentBalance + numericAmount;

      await client.query(
        'UPDATE customers SET credit_balance = $1, updated_at = NOW() WHERE id = $2',
        [newBalance, customerId]
      );

      const tx = await client.query(`
        INSERT INTO wallet_transactions (customer_id, tenant_id, type, amount, balance_after, reference, description)
        VALUES ($1, $2, 'top_up', $3, $4, $5, $6)
        RETURNING id
      `, [customerId, tenantId, numericAmount, newBalance, reference, description]);

      await client.query('COMMIT');
      return {
        balanceAfter: newBalance,
        transactionId: tx.rows[0].id
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Debit wallet for plan renewal.
   * Returns { success, balanceAfter, transactionId, reason }
   */
  async renewPlan({ customerId, planPrice, tenantId, invoiceId }) {
    const price = parseFloat(planPrice);
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error('planPrice must be a positive number');
    }

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');

      const customer = await client.query(
        'SELECT credit_balance, plan_id, status FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [customerId, tenantId]
      );
      if (customer.rows.length === 0) throw new Error('Customer not found');

      const balance = parseFloat(customer.rows[0].credit_balance || 0);

      if (balance < price) {
        // Not enough balance - mark as expired/suspended if not already
        await client.query(
          "UPDATE customers SET status = 'expired', updated_at = NOW() WHERE id = $1 AND status != 'suspended'",
          [customerId]
        );
        await client.query('COMMIT');
        return {
          success: false,
          balanceAfter: balance,
          reason: 'Insufficient balance'
        };
      }

      const newBalance = balance - price;

      await client.query(
        'UPDATE customers SET credit_balance = $1, updated_at = NOW() WHERE id = $2',
        [newBalance, customerId]
      );

      const tx = await client.query(`
        INSERT INTO wallet_transactions (customer_id, tenant_id, type, amount, balance_after, reference, description)
        VALUES ($1, $2, 'plan_renewal', $3, $4, $5, $6)
        RETURNING id
      `, [customerId, tenantId, -price, newBalance, invoiceId, `Plan renewal for invoice ${invoiceId}`]);

      // Extend expiry
      await client.query(`
        UPDATE customers
        SET expiry_date = NOW() + interval '1 month',
            status = 'active',
            updated_at = NOW()
        WHERE id = $1
      `, [customerId]);

      await client.query('COMMIT');
      return {
        success: true,
        balanceAfter: newBalance,
        transactionId: tx.rows[0].id,
        reason: 'Plan renewed successfully'
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Auto-renew all customers with auto_renew enabled whose plans are expiring.
   * Called by cron.
   */
  async autoRenewExpiring() {
    const result = await this.pool.query(`
      SELECT c.id, c.tenant_id, c.credit_balance, c.auto_renew,
             p.id AS plan_id, p.price, p.currency, p.billing_cycle
      FROM customers c
      JOIN plans p ON c.plan_id = p.id
      WHERE c.auto_renew = true
        AND c.status = 'active'
        AND c.expiry_date IS NOT NULL
        AND c.expiry_date <= NOW() + interval '3 days'
    `);

    const results = [];
    for (const customer of result.rows) {
      try {
        const renewal = await this.renewPlan({
          customerId: customer.id,
          planPrice: customer.price,
          tenantId: customer.tenant_id,
          invoiceId: null // will be created by caller if needed
        });
        results.push({
          customerId: customer.id,
          ...renewal
        });
      } catch (err) {
        // One bad customer must not abort the whole batch
        results.push({ customerId: customer.id, success: false, reason: err.message });
      }
    }
    return results;
  }

  /**
   * List wallet transactions for a customer (tenant-scoped).
   */
  async transactions(customerId, tenantId, limit = 50) {
    const result = await this.pool.query(`
      SELECT * FROM wallet_transactions
      WHERE customer_id = $1 AND tenant_id = $2
      ORDER BY created_at DESC
      LIMIT $3
    `, [customerId, tenantId, limit]);
    return result.rows;
  }
}

module.exports = WalletService;
