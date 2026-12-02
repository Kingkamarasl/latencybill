import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMe } from '../components/Layout';
import { api, ApiError } from '../lib/api';

interface Grant {
  id: string; staff_email: string; reason: string;
  expires_at: string; created_at: string;
}
interface AuditRow {
  id: string; occurred_at: string; actor_email: string | null;
  action: string; reason: string | null;
}
interface Tenant360 {
  tenant: Record<string, unknown> & { name: string; subdomain: string | null; subscription_status: string; is_active: boolean; plan_tier: string; max_routers: number; max_customers: number; trial_ends_at: string | null };
  health: { score: number; notes: string[] };
  counts: { routers: number; routers_online: number; customers: number; customers_active: number; users: number; active_sessions: number };
  finance: { open_invoices: number; revenue_30d: number };
  openTickets: number;
  usage: { routers: { used: number; limit: number }; customers: { used: number; limit: number } };
  activeImpersonations: Grant[];
  recentAudit: AuditRow[];
}

function ActionBox({ title, perm, children }: { title: string; perm: string; children: ReactNode }) {
  const { me } = useMe();
  if (!me?.permissions.includes(perm)) return null;
  return (
    <div className="panel">
      <h4 style={{ margin: '0 0 8px' }}>{title}</h4>
      {children}
    </div>
  );
}

export default function TenantDetail() {
  const { id = '' } = useParams();
  const { me } = useMe();
  const [data, setData] = useState<Tenant360 | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [days, setDays] = useState('7');
  const [planTier, setPlanTier] = useState('');
  const [maxRouters, setMaxRouters] = useState('');
  const [maxCustomers, setMaxCustomers] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [ttl, setTtl] = useState('30');
  const [impToken, setImpToken] = useState<{ token: string; expiresAt: string } | null>(null);

  const load = async () => {
    try {
      setData(await api<Tenant360>(`/tenants/${id}`));
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load tenant');
    }
  };
  useEffect(() => { void load(); }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  const act = async (path: string, body: Record<string, unknown>, method = 'POST', okMsg = 'Done') => {
    try {
      await api(path, { method, body });
      setNotice(okMsg);
      setReason('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Action failed');
    }
  };

  const impersonate = async () => {
    try {
      const res = await api<{ token: string; expiresAt: string }>(`/tenants/${id}/impersonate`, {
        body: { reason, ttlMinutes: parseInt(ttl, 10) },
      });
      setImpToken({ token: res.token, expiresAt: res.expiresAt });
      setNotice('Impersonation token issued — read-only, expires ' + new Date(res.expiresAt).toLocaleTimeString());
      setReason('');
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impersonation failed');
    }
  };

  const exportData = async () => {
    try {
      const bundle = await api<unknown>(`/tenants/${id}/export`, { body: { reason } });
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = `tenant-${id}-export.json`; a.click();
      URL.revokeObjectURL(url);
      setNotice('Export downloaded (secrets redacted)');
      setReason('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Export failed');
    }
  };

  if (error && !data) return <div className="panel error">{error}</div>;
  if (!data) return <div className="container muted">Loading…</div>;

  const t = data.tenant;
  const healthColor = data.health.score >= 80 ? 'ok' : data.health.score >= 50 ? 'warn' : 'danger';

  return (
    <>
      <div className="panel spread">
        <div>
          <h2 style={{ margin: 0 }}>{t.name} {t.subdomain && <span className="muted">· {t.subdomain}</span>}</h2>
          <span className={`badge ${t.subscription_status === 'active' ? 'ok' : t.subscription_status === 'trialing' ? 'warn' : 'danger'}`}>{t.subscription_status}</span>{' '}
          <span className={`badge ${healthColor}`}>health {data.health.score}</span>{' '}
          {data.health.notes.map((n) => <span key={n} className="badge warn">{n}</span>)}
        </div>
        <Link to="/tenants">← All tenants</Link>
      </div>

      {error && <div className="panel error">{error}</div>}
      {notice && <div className="panel ok">{notice}</div>}

      <div className="panel">
        <div className="row" style={{ gap: 32 }}>
          <div><div className="muted">Routers</div><strong>{data.counts.routers_online}/{data.counts.routers} online</strong>
            <div className="muted">limit {data.usage.routers.limit}</div></div>
          <div><div className="muted">Customers</div><strong>{data.counts.customers_active}/{data.counts.customers} active</strong>
            <div className="muted">limit {data.usage.customers.limit}</div></div>
          <div><div className="muted">Users</div><strong>{data.counts.users}</strong></div>
          <div><div className="muted">Active sessions</div><strong>{data.counts.active_sessions}</strong></div>
          <div><div className="muted">Open invoices</div><strong>{data.finance.open_invoices}</strong></div>
          <div><div className="muted">Revenue (30d)</div><strong>{data.finance.revenue_30d.toFixed(2)}</strong></div>
          <div><div className="muted">Open tickets</div><strong>{data.openTickets}</strong></div>
          <div><div className="muted">Plan</div><strong>{t.plan_tier}</strong></div>
          <div><div className="muted">Trial ends</div><strong>{t.trial_ends_at ? new Date(t.trial_ends_at).toLocaleDateString() : '—'}</strong></div>
        </div>
      </div>

      {data.activeImpersonations.length > 0 && (
        <div className="panel">
          <h4 style={{ margin: '0 0 8px' }}>Active impersonations</h4>
          <table>
            <thead><tr><th>Staff</th><th>Reason</th><th>Expires</th><th /></tr></thead>
            <tbody>
              {data.activeImpersonations.map((g) => (
                <tr key={g.id}>
                  <td>{g.staff_email}</td><td>{g.reason}</td>
                  <td className="muted">{new Date(g.expires_at).toLocaleTimeString()}</td>
                  <td>{me?.permissions.includes('tenants.impersonate') && (
                    <button className="danger" onClick={() => void act(`/impersonation/grants/${g.id}/revoke`, { reason: reason || 'revoked from UI' }, 'POST', 'Grant revoked')}>Revoke</button>
                  )}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="row" style={{ alignItems: 'flex-start' }}>
        <ActionBox title="Suspend / reactivate" perm="tenants.suspend">
          <div className="field"><input placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="danger" onClick={() => void act(`/tenants/${id}/suspend`, { reason })}>Suspend</button>
            <button onClick={() => void act(`/tenants/${id}/reactivate`, { reason })}>Reactivate</button>
          </div>
        </ActionBox>

        <ActionBox title="Extend trial" perm="tenants.manage">
          <div className="row">
            <div className="field"><label htmlFor="d">Days</label><input id="d" style={{ width: 70 }} value={days} onChange={(e) => setDays(e.target.value)} /></div>
            <div className="field"><label htmlFor="r2">Reason</label><input id="r2" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          </div>
          <button style={{ marginTop: 8 }} onClick={() => void act(`/tenants/${id}/extend-trial`, { days: parseInt(days, 10), reason })}>Extend</button>
        </ActionBox>

        <ActionBox title="Override subscription / limits" perm="tenants.override_limits">
          <div className="row">
            <div className="field"><label htmlFor="pt">Plan</label>
              <select id="pt" value={planTier} onChange={(e) => setPlanTier(e.target.value)}>
                <option value="">unchanged</option><option value="starter">starter</option>
                <option value="pro">pro</option><option value="enterprise">enterprise</option>
              </select></div>
            <div className="field"><label htmlFor="mr">Max routers</label><input id="mr" style={{ width: 100 }} value={maxRouters} onChange={(e) => setMaxRouters(e.target.value)} /></div>
            <div className="field"><label htmlFor="mc">Max customers</label><input id="mc" style={{ width: 100 }} value={maxCustomers} onChange={(e) => setMaxCustomers(e.target.value)} /></div>
          </div>
          <div className="field" style={{ marginTop: 8 }}><input placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          <button style={{ marginTop: 8 }} onClick={() => void act(`/tenants/${id}/subscription`, {
            ...(planTier ? { planTier } : {}),
            ...(maxRouters ? { maxRouters: parseInt(maxRouters, 10) } : {}),
            ...(maxCustomers ? { maxCustomers: parseInt(maxCustomers, 10) } : {}),
            reason
          }, 'PATCH')}>Apply</button>
        </ActionBox>

        <ActionBox title="Impersonate (read-only)" perm="tenants.impersonate">
          <div className="row">
            <div className="field"><label htmlFor="ttl">Minutes (≤60)</label><input id="ttl" style={{ width: 80 }} value={ttl} onChange={(e) => setTtl(e.target.value)} /></div>
            <div className="field"><label htmlFor="r3">Reason</label><input id="r3" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          </div>
          <button style={{ marginTop: 8 }} onClick={() => void impersonate()}>Start session</button>
          {impToken && (
            <div style={{ marginTop: 8 }}>
              <p className="muted">Bearer token (readonly, tenant realm) — use against the tenant API:</p>
              <textarea readOnly value={impToken.token} style={{ width: '100%', height: 70 }} />
            </div>
          )}
        </ActionBox>

        <ActionBox title="Export tenant data" perm="tenants.export_data">
          <div className="field"><input placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          <button style={{ marginTop: 8 }} onClick={() => void exportData()}>Download JSON</button>
        </ActionBox>

        <ActionBox title="Delete tenant" perm="tenants.delete">
          <p className="muted">Soft-delete (cancel + deactivate). Type the tenant name or subdomain to confirm.</p>
          <div className="field"><input placeholder={`Type "${t.name}"`} value={confirmText} onChange={(e) => setConfirmText(e.target.value)} /></div>
          <div className="field" style={{ marginTop: 8 }}><input placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} /></div>
          <button className="danger" style={{ marginTop: 8 }}
            onClick={() => void act(`/tenants/${id}/delete`, { confirm: confirmText, reason })}>Delete</button>
        </ActionBox>
      </div>

      <div className="panel">
        <h4 style={{ margin: '0 0 8px' }}>Recent tenant activity (platform audit)</h4>
        <table>
          <thead><tr><th>Time</th><th>Actor</th><th>Action</th><th>Reason</th></tr></thead>
          <tbody>
            {data.recentAudit.map((a) => (
              <tr key={a.id}>
                <td className="muted">{new Date(a.occurred_at).toLocaleString()}</td>
                <td>{a.actor_email || '—'}</td>
                <td><code>{a.action}</code></td>
                <td className="muted">{a.reason || '—'}</td>
              </tr>
            ))}
            {data.recentAudit.length === 0 && <tr><td colSpan={4} className="muted">No recorded actions yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
