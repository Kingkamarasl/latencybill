const {
  claimNotification,
  markNotificationSent,
  markNotificationFailed
} = require('../lib/automation/notification-claims');

let failures = 0;
function check(name, condition) {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}`);
  if (!condition) failures++;
}

function makePool({ claimRows = [], rowCount = 1 } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/INSERT INTO automation_notification_claims/.test(sql)) return { rows: claimRows };
      return { rows: [], rowCount };
    }
  };
}

(async () => {
  {
    const pool = makePool({ claimRows: [{ id: 'claim-1' }] });
    const claim = await claimNotification(pool, {
      tenantId: 'tenant-1', recipientId: 'customer-1',
      template: 'expiry_warning', channel: 'email'
    });
    check('new notification claim returns id', claim === 'claim-1');
    check('claim uses atomic upsert', /ON CONFLICT/.test(pool.calls[0].sql));
    check('claim cooldown prevents repeat sends for 20 hours', /last_sent_at <= NOW\(\) - \(\$6 \* interval '1 hour'\)/.test(pool.calls[0].sql));
    check('claim lease is time-bounded', /lease_until = NOW\(\) \+ \(\$5 \* interval '1 minute'\)/.test(pool.calls[0].sql));
    check('tenant and recipient are bound parameters', pool.calls[0].params[0] === 'tenant-1' && pool.calls[0].params[1] === 'customer-1');
  }

  {
    const pool = makePool({ claimRows: [] });
    const claim = await claimNotification(pool, {
      tenantId: null, recipientId: 'legacy-customer',
      template: 'expiry_warning'
    });
    check('existing cooldown or active lease returns no claim', claim === null);
    check('legacy single-tenant claim permits NULL tenant', pool.calls[0].params[0] === null);
  }

  {
    const pool = makePool();
    check('sent claim is finalized', await markNotificationSent(pool, 'claim-1'));
    check('sent finalization clears lease and stamps sent time', /last_sent_at = NOW\(\)/.test(pool.calls[0].sql) && /lease_until = NULL/.test(pool.calls[0].sql));
  }

  {
    const pool = makePool();
    check('failed claim can be retried', await markNotificationFailed(pool, 'claim-2', new Error('mail provider down')));
    check('failure releases lease', /lease_until = NULL/.test(pool.calls[0].sql));
    check('failure message is bound, not interpolated', pool.calls[0].params[1] === 'mail provider down');
  }

  {
    let rejected = 0;
    for (const args of [
      { recipientId: null, template: 'expiry_warning' },
      { recipientId: 'c1', template: '' },
      { recipientId: 'c1', template: 'expiry_warning', leaseMinutes: 0 },
      { recipientId: 'c1', template: 'expiry_warning', cooldownHours: 0 }
    ]) {
      try { await claimNotification(makePool(), args); } catch (_) { rejected++; }
    }
    check('invalid notification claim inputs are rejected', rejected === 4);
  }

  if (failures) {
    console.error(`${failures} NOTIFICATION CLAIM CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('ALL NOTIFICATION CLAIM CHECKS PASSED');
})().catch((err) => {
  console.error('notification claim smoke test crashed:', err);
  process.exit(1);
});
