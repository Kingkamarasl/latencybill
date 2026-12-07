/**
 * PostgreSQL transaction-scoped advisory lock helper.
 *
 * A lock is held only for the lifetime of the transaction and is released
 * automatically on COMMIT/ROLLBACK or connection loss. The callback MUST use
 * the supplied client (not pool.query) so all protected writes share the
 * lock-holding transaction.
 */
async function withAdvisoryLock(pool, lockKey, task) {
  if (!pool || typeof pool.connect !== 'function') {
    throw new TypeError('A PostgreSQL pool with connect() is required');
  }
  if (typeof lockKey !== 'string' || lockKey.trim().length === 0) {
    throw new TypeError('lockKey must be a non-empty string');
  }
  if (typeof task !== 'function') {
    throw new TypeError('task must be a function');
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;

    const result = await client.query(
      'SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS locked',
      [lockKey]
    );
    const acquired = Boolean(result.rows[0] && result.rows[0].locked);
    if (!acquired) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return { acquired: false, result: undefined };
    }

    const value = await task(client);
    await client.query('COMMIT');
    transactionOpen = false;
    return { acquired: true, result: value };
  } catch (err) {
    if (transactionOpen) {
      try { await client.query('ROLLBACK'); } catch (_) {}
    }
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { withAdvisoryLock };
