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

  // Map billing cycle to a PostgreSQL interval for expiry extension.
  static cycleToInterval(billingCycle) {
    switch (String(billingCycle || 'monthly').toLowerCase()) {
      case 'daily': return '1 day';
      case 'weekly': return '1 week';
      case 'monthly': return '1 month';
      case 'yearly': return '1 year';
      default: return '1 month';
    }
  }

  /**
   * Debit wallet for plan renewal.
   * Returns { success, balanceAfter, transactionId, reason }
   */
  async renewPlan({
    customerId, planPrice, tenantId, invoiceId, billingCycle,
    invoice = null, expectedExpiryDate = null
  }) {
    const price = parseFloat(planPrice);
    if (!Number.isFinite(price) || price <= 0) {
      throw new Error('planPrice must be a positive number');
    }
    if (!tenantId) throw new Error('tenantId is required for wallet renewal');
    if (invoice && (invoice.tenantId !== tenantId || Number(invoice.amount) !== price)) {
      throw new Error('Renewal invoice must match the tenant and plan price');
    }

    const interval = WalletService.cycleToInterval(billingCycle);
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query('BEGIN');
      transactionOpen = true;

      // Serialize renewals per tenant/customer across all application workers.
      // The lock is transaction-scoped and released automatically on commit/rollback.
      const lock = await client.query(
        'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked',
        [`wallet-renewal:${tenantId}:${customerId}`]
      );
      if (!lock.rows[0] || !lock.rows[0].locked) {
        await client.query('ROLLBACK');
        transactionOpen = false;
        return { success: false, reason: 'Renewal already in progress' };
      }

      const customer = await client.query(
        'SELECT credit_balance, plan_id, status, expiry_date FROM customers WHERE id = $1 AND tenant_id = $2 FOR UPDATE',
        [customerId, tenantId]
      );
      if (customer.rows.length === 0) throw new Error('Customer not found');

      // A candidate may have been selected by another cron worker before it
      // completed. Require the expiry snapshot to remain unchanged; the first
      // successful renewal moves it forward and makes stale candidates no-ops.
      if (expectedExpiryDate !== null && expectedExpiryDate !== undefined) {
        const currentExpiry = customer.rows[0].expiry_date;
        const expectedMs = new Date(expectedExpiryDate).getTime();
        const currentMs = currentExpiry ? new Date(currentExpiry).getTime() : NaN;
        if (!Number.isFinite(expectedMs) || currentMs !== expectedMs) {
          await client.query('ROLLBACK');
          transactionOpen = false;
          return {
            success: false,
            reason: 'Renewal candidate is stale or has already been processed'
          };
        }
      }

      const balance = parseFloat(customer.rows[0].credit_balance || 0);

      // Legacy callers that provide a stable invoiceId get an explicit
      // idempotency check too. The previous debit and expiry update commit
      // together, so an existing wallet transaction means renewal is done.
      if (invoiceId && !invoice) {
        const priorRenewal = await client.query(`
          SELECT id, balance_after
          FROM wallet_transactions
          WHERE tenant_id = $1 AND customer_id = $2
            AND type = 'plan_renewal' AND reference = $3
          LIMIT 1
        `, [tenantId, customerId, invoiceId]);
        if (priorRenewal.rows.length > 0) {
          await client.query('COMMIT');
          transactionOpen = false;
          return {
            success: true,
            alreadyProcessed: true,
            balanceAfter: parseFloat(priorRenewal.rows[0].balance_after),
            transactionId: priorRenewal.rows[0].id,
            invoiceId,
            reason: 'Renewal was already processed'
          };
        }
      }

      if (balance < price) {
        await client.query(
          "UPDATE customers SET status = 'expired', updated_at = NOW() WHERE id = $1 AND tenant_id = $2 AND status != 'suspended'",
          [customerId, tenantId]
        );
        await client.query('COMMIT');
        transactionOpen = false;
        return {
          success: false,
          balanceAfter: balance,
          reason: 'Insufficient balance'
        };
      }

      // Create the paid renewal invoice inside the same transaction as the
      // wallet debit and expiry extension. A failure at any point rolls back
      // all three operations, so an orphaned paid invoice cannot be left behind.
      let effectiveInvoiceId = invoiceId || null;
      let invoiceNumber = null;
      if (invoice) {
        const createdInvoice = await client.query(`
          INSERT INTO invoices
            (customer_id, plan_id, amount, currency, status, description,
             issue_date, due_date, paid_date, tenant_id)
          VALUES ($1, $2, $3, $4, 'paid', $5, $6, $6, $6, $7)
          RETURNING id, invoice_number
        `, [
          customerId, invoice.planId, price, invoice.currency || 'USD',
          invoice.description || 'Automatic wallet renewal',
          invoice.issueDate || new Date(), tenantId
        ]);
        effectiveInvoiceId = createdInvoice.rows[0].id;
        invoiceNumber = createdInvoice.rows[0].invoice_number;
      }

      const newBalance = balance - price;
      await client.query(
        'UPDATE customers SET credit_balance = $1, updated_at = NOW() WHERE id = $2 AND tenant_id = $3',
        [newBalance, customerId, tenantId]
      );

      const tx = await client.query(`
        INSERT INTO wallet_transactions (customer_id, tenant_id, type, amount, balance_after, reference, description)
        VALUES ($1, $2, 'plan_renewal', $3, $4, $5, $6)
        RETURNING id
      `, [
        customerId, tenantId, -price, newBalance, effectiveInvoiceId,
        `Plan renewal${effectiveInvoiceId ? ` for invoice ${effectiveInvoiceId}` : ''}`
      ]);

      await client.query(`
        UPDATE customers
        SET expiry_date = GREATEST(COALESCE(expiry_date, NOW()), NOW()) + $1::interval,
            status = 'active',
            updated_at = NOW()
        WHERE id = $2 AND tenant_id = $3
      `, [interval, customerId, tenantId]);

      await client.query('COMMIT');
      transactionOpen = false;
      return {
        success: true,
        balanceAfter: newBalance,
        transactionId: tx.rows[0].id,
        invoiceId: effectiveInvoiceId,
        invoiceNumber,
        reason: 'Plan renewed successfully'
      };
    } catch (err) {
      if (transactionOpen) {
        try { await client.query('ROLLBACK'); } catch (_) {}
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Auto-renew customers in one explicit tenant whose plans are expiring.
   * Platform-wide runs are handled only by the trusted expiry-cron entry point.
   */
  async autoRenewExpiring(tenantId) {
    if (!tenantId) throw new Error('tenantId is required for automatic wallet renewals');

    const result = await this.pool.query(`
      SELECT c.id, c.tenant_id, c.credit_balance, c.auto_renew, c.expiry_date,
             p.id AS plan_id, p.name AS plan_name, p.price, p.currency, p.billing_cycle
      FROM customers c
      JOIN plans p ON c.plan_id = p.id
      WHERE c.auto_renew = true
        AND c.status = 'active'
        AND c.expiry_date IS NOT NULL
        -- Window is capped at the billing cycle so a renewed daily plan
        -- (new expiry = old + 1 day) never re-qualifies on the next run.
        AND c.expiry_date <= NOW() + LEAST(interval '3 days',
              CASE p.billing_cycle
                WHEN 'daily' THEN interval '1 day'
                WHEN 'weekly' THEN interval '1 week'
                WHEN 'monthly' THEN interval '1 month'
                WHEN 'yearly' THEN interval '1 year'
                ELSE interval '3 days'
              END)
        AND c.tenant_id = $1
    `, [tenantId]);

    const results = [];
    for (const customer of result.rows) {
      try {
        const renewal = await this.renewPlan({
          customerId: customer.id,
          planPrice: customer.price,
          tenantId: customer.tenant_id,
          billingCycle: customer.billing_cycle,
          expectedExpiryDate: customer.expiry_date,
          invoice: {
            planId: customer.plan_id,
            amount: customer.price,
            currency: customer.currency,
            tenantId: customer.tenant_id,
            description: `Auto-renewal: ${customer.plan_name || 'plan'}`
          }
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
