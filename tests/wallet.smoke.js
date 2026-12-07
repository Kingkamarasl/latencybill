/**
 * Wallet service offline smoke tests: cycle-aware auto-renew window,
 * paid-day preservation (GREATEST anchor), tenant scoping, batch
 * resilience. Uses a stub pg pool — no DB required.
 */
const path = require('path');
const WalletService = require(path.join(__dirname, '..', 'lib', 'wallet-service'));

let failures = 0;
function check(name, cond) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}`);
  if (!cond) failures++;
}

// --- Stub pool ---------------------------------------------------------------
function makeStubPool({ balance = 100, customerRows = [], expiryDate = null, lockAcquired = true, existingRenewal = null } = {}) {
  const queries = [];
  const client = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (/pg_try_advisory_xact_lock/.test(sql)) return { rows: [{ locked: lockAcquired }] };
      if (/FOR UPDATE/.test(sql)) {
        const customerId = params && params[0];
        const matched = customerRows.find((row) => row.id === customerId);
        return { rows: [{
          credit_balance: balance,
          plan_id: matched ? matched.plan_id || 'p1' : 'p1',
          status: 'active',
          expiry_date: matched ? matched.expiry_date : expiryDate
        }] };
      }
      if (/FROM wallet_transactions/.test(sql)) return { rows: existingRenewal ? [existingRenewal] : [] };
      if (/INSERT INTO invoices/.test(sql)) return { rows: [{ id: 'inv-auto-1', invoice_number: 'INV-AUTO-1' }] };
      if (/INSERT INTO wallet_transactions/.test(sql)) return { rows: [{ id: 'tx-1' }] };
      return { rows: [] };
    },
    release() {}
  };
  return {
    queries,
    clientQueries: queries,
    async query(sql, params) {
      queries.push({ sql, params });
      if (/FROM customers c/.test(sql)) return { rows: customerRows };
      return { rows: [] };
    },
    async connect() { return client; }
  };
}

function findQuery(queries, pattern) {
  return queries.find((q) => pattern.test(q.sql)) || null;
}

(async () => {
  // --- cycleToInterval -------------------------------------------------------
  check('cycleToInterval daily', WalletService.cycleToInterval('daily') === '1 day');
  check('cycleToInterval weekly', WalletService.cycleToInterval('weekly') === '1 week');
  check('cycleToInterval monthly', WalletService.cycleToInterval('monthly') === '1 month');
  check('cycleToInterval yearly', WalletService.cycleToInterval('yearly') === '1 year');
  check('cycleToInterval unknown falls back to monthly', WalletService.cycleToInterval('fortnightly') === '1 month');
  check('cycleToInterval null falls back to monthly', WalletService.cycleToInterval(null) === '1 month');
  check('cycleToInterval is case-insensitive', WalletService.cycleToInterval('DAILY') === '1 day');

  // --- renewPlan: sufficient balance ------------------------------------------
  {
    const pool = makeStubPool({ balance: 100 });
    const svc = new WalletService(pool);
    const res = await svc.renewPlan({
      customerId: 'cust-1', planPrice: 10, tenantId: 'ten-1',
      invoiceId: 'inv-1', billingCycle: 'daily'
    });
    check('renewPlan succeeds with sufficient balance', res.success === true);
    check('renewPlan debits the price', res.balanceAfter === 90);
    check('renewPlan returns transaction id', res.transactionId === 'tx-1');

    const expiry = findQuery(pool.clientQueries, /SET expiry_date =/);
    check('expiry update issued', Boolean(expiry));
    check('expiry anchored at GREATEST(expiry, NOW()) - paid days preserved',
      expiry && /GREATEST\(COALESCE\(expiry_date, NOW\(\)\), NOW\(\)\)/.test(expiry.sql));
    check('expiry extended by cycle interval parameter',
      expiry && /\+ \$1::interval/.test(expiry.sql) && expiry.params[0] === '1 day');
    check('expiry update targets the customer', expiry && expiry.params[1] === 'cust-1');

    const tx = findQuery(pool.clientQueries, /INSERT INTO wallet_transactions/);
    check('wallet transaction records negative amount', tx && tx.params[2] === -10);
    check('wallet transaction references the invoice', tx && tx.params[4] === 'inv-1');
  }

  // --- renewPlan: repeated invoice reference cannot debit twice ---------------
  {
    const pool = makeStubPool({
      balance: 90,
      existingRenewal: { id: 'tx-existing', balance_after: '90.00' }
    });
    const svc = new WalletService(pool);
    const res = await svc.renewPlan({
      customerId: 'cust-1',
      planPrice: 10,
      tenantId: 'ten-1',
      invoiceId: 'inv-1',
      billingCycle: 'daily'
    });
    check('existing invoice renewal is idempotent success', res.success === true && res.alreadyProcessed === true);
    check('existing invoice renewal returns original transaction', res.transactionId === 'tx-existing');
    check('existing invoice renewal does not debit again', !findQuery(pool.clientQueries, /INSERT INTO wallet_transactions/));
    check('existing invoice renewal does not extend expiry again', !findQuery(pool.clientQueries, /SET expiry_date =/));
  }

  // --- renewPlan: invoice, debit and expiry are one idempotent transaction -----
  {
    const expiry = new Date('2026-12-10T10:00:00.000Z');
    const pool = makeStubPool({ balance: 100, expiryDate: expiry });
    const svc = new WalletService(pool);
    const res = await svc.renewPlan({
      customerId: 'cust-auto',
      planPrice: 25,
      tenantId: 'ten-auto',
      billingCycle: 'monthly',
      expectedExpiryDate: expiry,
      invoice: {
        planId: 'plan-auto',
        amount: 25,
        currency: 'USD',
        tenantId: 'ten-auto',
        description: 'Auto-renewal: Test plan',
        issueDate: new Date('2026-12-07T00:00:00.000Z')
      }
    });
    check('automatic renewal succeeds with invoice payload', res.success === true);
    check('automatic renewal returns generated invoice id', res.invoiceId === 'inv-auto-1');
    check('automatic renewal returns generated invoice number', res.invoiceNumber === 'INV-AUTO-1');
    const invoiceInsert = findQuery(pool.clientQueries, /INSERT INTO invoices/);
    const walletInsert = findQuery(pool.clientQueries, /INSERT INTO wallet_transactions/);
    check('paid invoice is inserted in transaction', Boolean(invoiceInsert) && /'paid'/.test(invoiceInsert.sql));
    check('wallet debit references generated invoice', walletInsert && walletInsert.params[4] === 'inv-auto-1');
    check('per-customer advisory lock is acquired', findQuery(pool.clientQueries, /pg_try_advisory_xact_lock/).params[0] === 'wallet-renewal:ten-auto:cust-auto');
    check('invoice and wallet debit share same client transaction', pool.clientQueries[0].sql === 'BEGIN' && pool.clientQueries[pool.clientQueries.length - 1].sql === 'COMMIT');
  }

  // --- renewPlan: stale candidate cannot be charged twice ----------------------
  {
    const currentExpiry = new Date('2026-12-11T10:00:00.000Z');
    const pool = makeStubPool({ balance: 100, expiryDate: currentExpiry });
    const svc = new WalletService(pool);
    const res = await svc.renewPlan({
      customerId: 'cust-stale',
      planPrice: 15,
      tenantId: 'ten-auto',
      expectedExpiryDate: new Date('2026-12-10T10:00:00.000Z'),
      invoice: { planId: 'p1', amount: 15, currency: 'USD', tenantId: 'ten-auto' }
    });
    check('stale renewal candidate is skipped', res.success === false);
    check('stale renewal explains prior processing', /already been processed/.test(res.reason));
    check('stale candidate creates no invoice', !findQuery(pool.clientQueries, /INSERT INTO invoices/));
    check('stale candidate creates no wallet debit', !findQuery(pool.clientQueries, /INSERT INTO wallet_transactions/));
    check('stale candidate rolls back transaction', pool.clientQueries.some(q => q.sql === 'ROLLBACK'));
  }

  // --- renewPlan: competing worker does not enter renewal transaction ----------
  {
    const pool = makeStubPool({ lockAcquired: false });
    const svc = new WalletService(pool);
    const res = await svc.renewPlan({
      customerId: 'cust-busy',
      planPrice: 10,
      tenantId: 'ten-auto',
      invoice: { planId: 'p1', amount: 10, currency: 'USD', tenantId: 'ten-auto' }
    });
    check('busy renewal lock is a safe no-op', res.success === false);
    check('busy renewal lock has retryable reason', /in progress/.test(res.reason));
    check('busy renewal does not query or debit customer', !findQuery(pool.clientQueries, /FROM customers/));
    check('busy renewal creates no invoice', !findQuery(pool.clientQueries, /INSERT INTO invoices/));
  }

  // --- renewPlan: cycle defaults to monthly ------------------------------------
  {
    const pool = makeStubPool({ balance: 50 });
    const svc = new WalletService(pool);
    await svc.renewPlan({ customerId: 'cust-2', planPrice: 5, tenantId: 'ten-1' });
    const expiry = findQuery(pool.clientQueries, /SET expiry_date =/);
    check('missing billingCycle defaults to 1 month', expiry && expiry.params[0] === '1 month');
  }

  // --- renewPlan: insufficient balance ------------------------------------------
  {
    const pool = makeStubPool({ balance: 5 });
    const svc = new WalletService(pool);
    const res = await svc.renewPlan({
      customerId: 'cust-3', planPrice: 10, tenantId: 'ten-1', billingCycle: 'daily'
    });
    check('insufficient balance -> success false', res.success === false);
    check('insufficient balance -> reason given', res.reason === 'Insufficient balance');
    check('insufficient balance -> balance untouched', res.balanceAfter === 5);
    check('insufficient balance -> no expiry extension',
      !findQuery(pool.clientQueries, /SET expiry_date =/));
    check('insufficient balance -> customer marked expired',
      Boolean(findQuery(pool.clientQueries, /status = 'expired'/)));
  }

  // --- renewPlan: invalid price ---------------------------------------------------
  {
    const pool = makeStubPool();
    const svc = new WalletService(pool);
    let threw = false;
    try {
      await svc.renewPlan({ customerId: 'c', planPrice: 0, tenantId: 't' });
    } catch (_) { threw = true; }
    check('non-positive price throws', threw);
  }

  // --- autoRenewExpiring: window capped per cycle, tenant scoping ------------------
  {
    const rows = [
      { id: 'c1', tenant_id: 'ten-1', plan_id: 'p1', plan_name: 'Daily', expiry_date: new Date('2026-12-08T00:00:00.000Z'), credit_balance: 100, price: 2, currency: 'USD', billing_cycle: 'daily' },
      { id: 'c2', tenant_id: 'ten-1', plan_id: 'p2', plan_name: 'Monthly', expiry_date: new Date('2026-12-08T00:00:00.000Z'), credit_balance: 100, price: 20, currency: 'USD', billing_cycle: 'monthly' }
    ];
    const pool = makeStubPool({ balance: 100, customerRows: rows });
    const svc = new WalletService(pool);
    const results = await svc.autoRenewExpiring('ten-1');

    const candidates = findQuery(pool.queries, /FROM customers c/);
    check('candidate query issued', Boolean(candidates));
    check('renewal window capped with LEAST(window, cycle)',
      candidates && /LEAST\(interval '3 days',/.test(candidates.sql));
    check('window CASE covers daily cycle', candidates && /WHEN 'daily' THEN interval '1 day'/.test(candidates.sql));
    check('tenant filter is mandatory', candidates && /AND c\.tenant_id = \$1/.test(candidates.sql));
    check('tenant id is bound as query parameter', candidates && candidates.params[0] === 'ten-1');
    check('both customers renewed', results.length === 2 && results.every((r) => r.success === true));

    const expiryUpdates = pool.clientQueries.filter((q) => /SET expiry_date =/.test(q.sql));
    check('daily customer renewed with 1 day interval',
      expiryUpdates.some((q) => q.params[0] === '1 day' && q.params[1] === 'c1'));
    check('monthly customer renewed with 1 month interval',
      expiryUpdates.some((q) => q.params[0] === '1 month' && q.params[1] === 'c2'));
  }

  {
    const pool = makeStubPool({ customerRows: [] });
    const svc = new WalletService(pool);
    await svc.autoRenewExpiring('ten-9');
    const candidates = findQuery(pool.queries, /FROM customers c/);
    check('tenant filter applied when scoped', candidates && /AND c\.tenant_id = \$1/.test(candidates.sql));
    check('tenant id passed as param', candidates && candidates.params[0] === 'ten-9');
  }

  // --- autoRenewExpiring: tenant scope is mandatory ---------------------------
  {
    const svc = new WalletService(makeStubPool());
    let threw = false;
    try { await svc.autoRenewExpiring(); } catch (err) {
      threw = /tenantId is required/.test(err.message);
    }
    check('unscoped wallet renewal batch is rejected', threw);
  }

  // --- autoRenewExpiring: one bad customer does not abort the batch ----------------
  {
    const rows = [
      { id: 'bad', tenant_id: 'ten-1', plan_id: 'p1', plan_name: 'Bad', expiry_date: new Date('2026-12-08T00:00:00.000Z'), credit_balance: 100, price: 0, currency: 'USD', billing_cycle: 'daily' },
      { id: 'good', tenant_id: 'ten-1', plan_id: 'p2', plan_name: 'Good', expiry_date: new Date('2026-12-08T00:00:00.000Z'), credit_balance: 100, price: 5, currency: 'USD', billing_cycle: 'weekly' }
    ];
    const pool = makeStubPool({ balance: 100, customerRows: rows });
    const svc = new WalletService(pool);
    const results = await svc.autoRenewExpiring('ten-1');
    check('bad customer reported as failure', results[0].customerId === 'bad' && results[0].success === false);
    check('good customer still renewed after failure', results[1].customerId === 'good' && results[1].success === true);
  }

  if (failures > 0) {
    console.log(`\n${failures} WALLET CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('\nALL WALLET CHECKS PASSED');
})().catch((err) => {
  console.error('wallet smoke test crashed:', err);
  process.exit(1);
});
