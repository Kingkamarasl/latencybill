/**
 * Offline smoke tests for PostgreSQL transaction-scoped advisory locks.
 * Uses a stub pool; integration tests must also exercise real PostgreSQL.
 */
const { withAdvisoryLock } = require('../lib/automation/job-lock');

let failures = 0;
function check(name, condition) {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}`);
  if (!condition) failures++;
}

function stubPool(locked = true) {
  const calls = [];
  let released = false;
  const client = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (/pg_try_advisory_xact_lock/.test(sql)) {
        return { rows: [{ locked }] };
      }
      return { rows: [] };
    },
    release() { released = true; }
  };
  return {
    calls,
    get released() { return released; },
    async connect() { return client; }
  };
}

(async () => {
  {
    const pool = stubPool(true);
    let taskClient = null;
    const outcome = await withAdvisoryLock(pool, 'tenant:1:expiry', async (client) => {
      taskClient = client;
      await client.query('UPDATE sample SET value = 1');
      return 'completed';
    });
    check('acquired lock runs task', outcome.acquired === true);
    check('task result returned', outcome.result === 'completed');
    check('task receives same lock-holding client', taskClient !== null);
    check('lock key passed as parameter', pool.calls.some(c => c.params && c.params[0] === 'tenant:1:expiry'));
    check('transaction commits after task', pool.calls.some(c => c.sql === 'COMMIT'));
    check('client released', pool.released);
  }

  {
    const pool = stubPool(false);
    let called = false;
    const outcome = await withAdvisoryLock(pool, 'tenant:2:expiry', async () => {
      called = true;
    });
    check('busy lock returns acquired false', outcome.acquired === false);
    check('busy lock does not run task', called === false);
    check('busy lock rolls back transaction', pool.calls.some(c => c.sql === 'ROLLBACK'));
    check('busy lock releases client', pool.released);
  }

  {
    const pool = stubPool(true);
    let threw = false;
    try {
      await withAdvisoryLock(pool, 'tenant:3:expiry', async () => {
        throw new Error('expected failure');
      });
    } catch (err) {
      threw = err.message === 'expected failure';
    }
    check('task error is propagated', threw);
    check('task error rolls back transaction', pool.calls.some(c => c.sql === 'ROLLBACK'));
    check('task error releases client', pool.released);
  }

  {
    const pool = stubPool(true);
    let invalid = 0;
    for (const [key, task] of [[ '', async () => {} ], [ 'valid', null ]]) {
      try { await withAdvisoryLock(pool, key, task); } catch (_) { invalid++; }
    }
    check('invalid arguments are rejected', invalid === 2);
  }

  if (failures) {
    console.log(`\\n${failures} AUTOMATION LOCK CHECK(S) FAILED`);
    process.exit(1);
  }
  console.log('\\nALL AUTOMATION LOCK CHECKS PASSED');
})().catch((err) => {
  console.error('automation lock smoke test crashed:', err);
  process.exit(1);
});
