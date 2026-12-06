import { useEffect, useState, Fragment } from 'react';
import { api, type FeatureFlagRow } from '../lib/api';

export default function FeatureFlags() {
  const [flags, setFlags] = useState<FeatureFlagRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<Set<string>>(new Set());

  const load = async () => {
    try {
      setLoading(true);
      const list = await api<FeatureFlagRow[]>('/system/feature-flags');
      setFlags(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load feature flags');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const toggle = async (flag: string, current: boolean, tenantId: string | null) => {
    setSaving((prev) => new Set([...prev, flag]));
    try {
      await api<FeatureFlagRow>(`/system/feature-flags/${flag}`, {
        method: 'PATCH',
        body: { enabled: !current, tenantId }
      });
      await load();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSaving((prev) => {
        const next = new Set(prev);
        next.delete(flag);
        return next;
      });
    }
  };

  if (loading) return <div className="container muted">Loading feature flags…</div>;
  if (error) return <div className="panel error">{error}</div>;

  // Group by flag name, showing global + per-tenant overrides
  const byFlag = new Map<string, FeatureFlagRow[]>();
  for (const f of flags) {
    const list = byFlag.get(f.flag) || [];
    list.push(f);
    byFlag.set(f.flag, list);
  }

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Feature Flags</h2>
        <button className="primary" onClick={() => void load()}>Refresh</button>
      </div>

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Flag</th><th>Scope</th><th>Enabled</th><th>Updated</th><th>Action</th>
            </tr>
          </thead>
          <tbody>
            {[...byFlag.entries()].map(([flag, rows]) => (
              <Fragment key={flag}>
                {rows.map((row, i) => (
                  <tr key={`${flag}-${i}`}>
                    <td>{i === 0 ? <strong>{flag}</strong> : <span className="muted">(override)</span>}</td>
                    <td className="muted">{row.tenant_id || 'global'}</td>
                    <td>
                      <span className={`badge ${row.enabled ? 'ok' : 'muted'}`}>
                        {row.enabled ? 'on' : 'off'}
                      </span>
                    </td>
                    <td className="muted">{new Date(row.updated_at).toLocaleString()}</td>
                    <td>
                      {saving.has(flag) ? (
                        <button disabled>Saving…</button>
                      ) : (
                        <button className="primary" onClick={() => void toggle(flag, row.enabled, row.tenant_id)}>
                          {row.enabled ? 'Disable' : 'Enable'}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </Fragment>
            ))}
            {flags.length === 0 && <tr><td colSpan={5} className="muted">No feature flags found.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
