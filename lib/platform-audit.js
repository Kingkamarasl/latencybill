/**
 * Platform audit log — append-only, hash-chained audit trail for the
 * platform-admin realm (stage 2).
 *
 * Chain: entry_hash = sha256(prev_hash | canonical_json(payload)). The genesis
 * row's prev_hash is 64 zeros; the DB enforces a linear chain with a UNIQUE
 * index on prev_hash and blocks UPDATE/DELETE/TRUNCATE with triggers
 * (migration 006). verifyChain() recomputes every hash and reports the first
 * tampered row.
 *
 * Writes are serialized in-process (promise queue) and additionally guarded
 * by a transaction-level advisory lock, with a retry on chain-tip races.
 * Secrets are redacted before they ever reach the table.
 */
const crypto = require('crypto');

const GENESIS_HASH = '0'.repeat(64);
const CHAIN_LOCK_KEY = 'platform_audit_chain';
const REDACTED = '[redacted]';

// Key substrings whose values must never be written to the audit trail.
const SENSITIVE_KEY = /pass|secret|token|credential|private_key|authorization|csrf|otp|mfa_secret/i;

function redactSecrets(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (depth > 8) return '[deep]';
  if (Array.isArray(value)) return value.map((v) => redactSecrets(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? REDACTED : redactSecrets(v, depth + 1);
    }
    return out;
  }
  return value;
}

/** Deterministic JSON: object keys sorted at every level. */
function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The exact payload that gets hashed — order-independent via canonicalJson. */
function hashPayload(row) {
  return {
    occurred_at: row.occurred_at instanceof Date ? row.occurred_at.toISOString() : row.occurred_at,
    actor_type: row.actor_type,
    actor_id: row.actor_id,
    actor_email: row.actor_email,
    action: row.action,
    entity_type: row.entity_type,
    entity_id: row.entity_id,
    tenant_id: row.tenant_id,
    before_state: row.before_state,
    after_state: row.after_state,
    reason: row.reason,
    ip_address: row.ip_address,
    user_agent: row.user_agent
  };
}

function computeEntryHash(prevHash, row) {
  return crypto
    .createHash('sha256')
    .update(`${prevHash}|${canonicalJson(hashPayload(row))}`)
    .digest('hex');
}

const SEARCH_SQL = `
  SELECT id, occurred_at, actor_type, actor_id, actor_email, action,
         entity_type, entity_id, tenant_id, reason, ip_address,
         before_state, after_state, prev_hash, entry_hash
  FROM platform_audit_log
  WHERE ($1::text IS NULL OR action ILIKE '%' || $1 || '%')
    AND ($2::uuid IS NULL OR actor_id = $2)
    AND ($3::text IS NULL OR entity_type = $3)
    AND ($4::text IS NULL OR entity_id = $4)
    AND ($5::uuid IS NULL OR tenant_id = $5)
    AND ($6::timestamptz IS NULL OR occurred_at >= $6)
    AND ($7::timestamptz IS NULL OR occurred_at <= $7)
    AND ($8::bigint IS NULL OR id < $8)
  ORDER BY id DESC
  LIMIT $9
`;

const VERIFY_SQL = `
  SELECT id, occurred_at, actor_type, actor_id, actor_email, action,
         entity_type, entity_id, tenant_id, before_state, after_state,
         reason, ip_address, user_agent, prev_hash, entry_hash
  FROM platform_audit_log
  WHERE id > $1
  ORDER BY id ASC
  LIMIT $2
`;

class PlatformAuditService {
  constructor(pool, { maxRetries = 3 } = {}) {
    this.pool = pool;
    this.maxRetries = maxRetries;
    this.queue = Promise.resolve();
  }

  /**
   * Serialize writes through a promise queue so in-process callers can never
   * fork the chain; cross-process races are caught by the unique prev_hash
   * index and retried.
   */
  log(entry) {
    const run = this.queue.then(() => this._logNow(entry), () => this._logNow(entry));
    this.queue = run.then(() => {}, () => {});
    return run;
  }

  async _logNow(entry, attempt = 0) {
    const row = {
      occurred_at: new Date().toISOString(),
      actor_type: entry.actorType || 'platform_staff',
      actor_id: entry.actorId || null,
      actor_email: entry.actorEmail || null,
      action: entry.action,
      entity_type: entry.entityType || null,
      entity_id: entry.entityId === undefined || entry.entityId === null ? null : String(entry.entityId),
      tenant_id: entry.tenantId || null,
      before_state: entry.before === undefined ? null : redactSecrets(entry.before),
      after_state: entry.after === undefined ? null : redactSecrets(entry.after),
      reason: entry.reason || null,
      ip_address: entry.ipAddress || null,
      user_agent: entry.userAgent || null
    };
    if (!row.action) throw new Error('audit: action is required');

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [CHAIN_LOCK_KEY]);
      const tail = await client.query(
        'SELECT entry_hash FROM platform_audit_log ORDER BY id DESC LIMIT 1'
      );
      const prevHash = tail.rows.length ? tail.rows[0].entry_hash : GENESIS_HASH;
      const entryHash = computeEntryHash(prevHash, row);
      const res = await client.query(
        `INSERT INTO platform_audit_log
           (occurred_at, actor_type, actor_id, actor_email, action, entity_type, entity_id,
            tenant_id, before_state, after_state, reason, ip_address, user_agent,
            prev_hash, entry_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         RETURNING id, entry_hash`,
        [row.occurred_at, row.actor_type, row.actor_id, row.actor_email, row.action,
         row.entity_type, row.entity_id, row.tenant_id,
         row.before_state === null ? null : JSON.stringify(row.before_state),
         row.after_state === null ? null : JSON.stringify(row.after_state),
         row.reason, row.ip_address, row.user_agent, prevHash, entryHash]
      );
      await client.query('COMMIT');
      return res.rows[0];
    } catch (err) {
      try { await client.query('ROLLBACK'); } catch (_) { /* ignore */ }
      // Lost a chain-tip race (unique prev_hash) -> re-read tail and retry.
      if (err && err.code === '23505' && attempt < this.maxRetries) {
        return this._logNow(entry, attempt + 1);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  _searchParams(f = {}) {
    return [
      f.action || null, f.actorId || null, f.entityType || null, f.entityId || null,
      f.tenantId || null, f.from || null, f.to || null, f.beforeId || null,
      Math.min(Math.max(parseInt(f.limit, 10) || 100, 1), 500)
    ];
  }

  async search(filters = {}) {
    const params = this._searchParams(filters);
    const res = await this.pool.query(SEARCH_SQL, params);
    const rows = res.rows;
    return {
      entries: rows,
      nextCursor: rows.length === params[8] ? String(rows[rows.length - 1].id) : null
    };
  }

  async exportCsv(filters = {}, { maxRows = 10000 } = {}) {
    const res = await this.pool.query(SEARCH_SQL, this._searchParams({ ...filters, limit: Math.min(maxRows, 500) }));
    // search caps at 500/page; walk the cursor for larger exports.
    const rows = [...res.rows];
    while (rows.length < maxRows && rows.length % 500 === 0 && rows.length > 0) {
      const last = rows[rows.length - 1].id;
      const page = await this.pool.query(SEARCH_SQL, this._searchParams({ ...filters, beforeId: String(last), limit: 500 }));
      if (page.rows.length === 0) break;
      rows.push(...page.rows);
    }
    return toCsv(rows);
  }

  async verifyChain({ batchSize = 1000 } = {}) {
    let cursor = 0;
    let expectedPrev = GENESIS_HASH;
    let checked = 0;
    for (;;) {
      const res = await this.pool.query(VERIFY_SQL, [String(cursor), batchSize]);
      if (res.rows.length === 0) break;
      for (const row of res.rows) {
        if (row.prev_hash !== expectedPrev) {
          return { ok: false, checked: checked + 1, firstBadId: String(row.id), problem: 'broken prev_hash link' };
        }
        const recomputed = computeEntryHash(row.prev_hash, row);
        if (recomputed !== row.entry_hash) {
          return { ok: false, checked: checked + 1, firstBadId: String(row.id), problem: 'entry_hash mismatch (row content altered)' };
        }
        expectedPrev = row.entry_hash;
        checked++;
        cursor = Number(row.id);
      }
      if (res.rows.length < batchSize) break;
    }
    return { ok: true, checked, firstBadId: null, problem: null };
  }
}

// --- CSV -----------------------------------------------------------------------
const CSV_COLUMNS = [
  'id', 'occurred_at', 'actor_type', 'actor_id', 'actor_email', 'action',
  'entity_type', 'entity_id', 'tenant_id', 'reason', 'ip_address',
  'before_state', 'after_state', 'entry_hash'
];

function csvEscape(value) {
  if (value === null || value === undefined) return '';
  const s = typeof value === 'object' ? JSON.stringify(value) : String(value);
  return `"${s.replace(/"/g, '""')}"`;
}

function toCsv(rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    lines.push(CSV_COLUMNS.map((c) => csvEscape(r[c])).join(','));
  }
  return lines.join('\r\n');
}

module.exports = {
  PlatformAuditService,
  GENESIS_HASH, computeEntryHash, canonicalJson, redactSecrets, toCsv, CSV_COLUMNS
};
