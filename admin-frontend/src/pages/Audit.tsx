import { Fragment, useCallback, useEffect, useState } from 'react';
import { useMe } from '../components/Layout';
import { api, ApiError } from '../lib/api';

interface AuditEntry {
  id: string;
  occurred_at: string;
  actor_type: string;
  actor_id: string | null;
  actor_email: string | null;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  tenant_id: string | null;
  reason: string | null;
  ip_address: string | null;
  before_state: Record<string, unknown> | null;
  after_state: Record<string, unknown> | null;
  entry_hash: string;
}

interface VerifyResult {
  ok: boolean;
  checked: number;
  firstBadId: string | null;
  problem: string | null;
}

export default function AuditPage() {
  const { me } = useMe();
  const canExport = Boolean(me?.permissions.includes('audit.export'));

  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verify, setVerify] = useState<VerifyResult | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const query = useCallback(() => {
    const p = new URLSearchParams();
    if (action) p.set('action', action);
    if (entityType) p.set('entityType', entityType);
    if (from) p.set('from', new Date(from).toISOString());
    if (to) p.set('to', new Date(to).toISOString());
    return p;
  }, [action, entityType, from, to]);

  const load = async (append = false, beforeCursor?: string | null) => {
    try {
      const p = query();
      if (beforeCursor) p.set('cursor', beforeCursor);
      const res = await api<{ entries: AuditEntry[]; nextCursor: string | null }>(`/audit?${p.toString()}`);
      setEntries((prev) => (append ? [...prev, ...res.entries] : res.entries));
      setCursor(res.nextCursor);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load audit log');
    }
  };

  const runVerify = async () => {
    try {
      setVerify(await api<VerifyResult>('/audit/verify'));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Verify failed');
    }
  };

  useEffect(() => { void load(); void runVerify(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const exportUrl = `/api/platform/audit/export?${query().toString()}`;

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Audit trail</h2>
        <div className="row">
          {verify && (
            verify.ok
              ? <span className="badge ok">chain intact · {verify.checked} rows verified</span>
              : <span className="badge danger">CHAIN BROKEN at #{verify.firstBadId}: {verify.problem}</span>
          )}
          <button onClick={() => void runVerify()}>Re-verify</button>
          {canExport && <a href={exportUrl}><button>Export CSV</button></a>}
        </div>
      </div>

      <div className="panel">
        <div className="row">
          <div className="field">
            <label htmlFor="f-action">Action contains</label>
            <input id="f-action" value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. platform_staff" />
          </div>
          <div className="field">
            <label htmlFor="f-entity">Entity type</label>
            <input id="f-entity" value={entityType} onChange={(e) => setEntityType(e.target.value)} placeholder="e.g. staff_session" />
          </div>
          <div className="field">
            <label htmlFor="f-from">From</label>
            <input id="f-from" type="datetime-local" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="f-to">To</label>
            <input id="f-to" type="datetime-local" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <button className="primary" style={{ alignSelf: 'flex-end' }} onClick={() => void load(false)}>
            Search
          </button>
        </div>
      </div>

      {error && <div className="panel error">{error}</div>}

      <div className="panel">
        <table>
          <thead>
            <tr><th>Time</th><th>Actor</th><th>Action</th><th>Target</th><th>Reason</th><th>IP</th><th>#</th></tr>
          </thead>
          <tbody>
            {entries.map((e) => (
              <Fragment key={e.id}>
                <tr style={{ cursor: 'pointer' }} onClick={() => setExpanded(expanded === e.id ? null : e.id)}>
                  <td className="muted">{new Date(e.occurred_at).toLocaleString()}</td>
                  <td>{e.actor_email || <span className="muted">{e.actor_id ? e.actor_id.slice(0, 8) : 'system'}</span>}</td>
                  <td><code>{e.action}</code></td>
                  <td className="muted">{e.entity_type ? `${e.entity_type}${e.entity_id ? ` · ${String(e.entity_id).slice(0, 8)}` : ''}` : '—'}</td>
                  <td>{e.reason || <span className="muted">—</span>}</td>
                  <td className="muted">{e.ip_address || '—'}</td>
                  <td className="muted">{e.id}</td>
                </tr>
                {expanded === e.id && (
                  <tr>
                    <td colSpan={7}>
                      <pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
                        {JSON.stringify({ before: e.before_state, after: e.after_state, entry_hash: e.entry_hash }, null, 2)}
                      </pre>
                    </td>
                  </tr>
                )}
              </Fragment>
            ))}
            {entries.length === 0 && (
              <tr><td colSpan={7} className="muted">No entries match.</td></tr>
            )}
          </tbody>
        </table>
        {cursor && (
          <p><button onClick={() => void load(true, cursor)}>Load more</button></p>
        )}
      </div>
    </>
  );
}
