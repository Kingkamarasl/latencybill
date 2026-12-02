import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, ApiError } from '../lib/api';

interface TenantRow {
  id: string;
  name: string;
  subdomain: string | null;
  plan_tier: string;
  subscription_status: string;
  subscription_ends_at: string | null;
  trial_ends_at: string | null;
  is_active: boolean;
  max_routers: number;
  max_customers: number;
  created_at: string;
  routers: number;
  customers: number;
  users: number;
}

function statusBadge(t: TenantRow) {
  if (!t.is_active || t.subscription_status === 'suspended') return <span className="badge danger">suspended</span>;
  if (t.subscription_status === 'cancelled') return <span className="badge danger">cancelled</span>;
  if (t.subscription_status === 'trialing') return <span className="badge warn">trialing</span>;
  return <span className="badge ok">{t.subscription_status}</span>;
}

export default function TenantsPage() {
  const [tenants, setTenants] = useState<TenantRow[]>([]);
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      const p = new URLSearchParams();
      if (search) p.set('search', search);
      if (status) p.set('status', status);
      const res = await api<{ tenants: TenantRow[]; total: number }>(`/tenants?${p.toString()}`);
      setTenants(res.tenants);
      setTotal(res.total);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to load tenants');
    }
  };

  useEffect(() => { void load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Tenants <span className="muted">({total})</span></h2>
      </div>

      <div className="panel">
        <div className="row">
          <div className="field">
            <label htmlFor="t-search">Search name / subdomain</label>
            <input id="t-search" value={search} onChange={(e) => setSearch(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void load(); }} />
          </div>
          <div className="field">
            <label htmlFor="t-status">Subscription status</label>
            <select id="t-status" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">all</option>
              <option value="active">active</option>
              <option value="trialing">trialing</option>
              <option value="suspended">suspended</option>
              <option value="cancelled">cancelled</option>
            </select>
          </div>
          <button className="primary" style={{ alignSelf: 'flex-end' }} onClick={() => void load()}>Search</button>
        </div>
      </div>

      {error && <div className="panel error">{error}</div>}

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Tenant</th><th>Status</th><th>Plan</th>
              <th>Routers</th><th>Customers</th><th>Trial ends</th><th>Created</th>
            </tr>
          </thead>
          <tbody>
            {tenants.map((t) => (
              <tr key={t.id}>
                <td>
                  <Link to={`/tenants/${t.id}`}><strong>{t.name}</strong></Link>
                  {t.subdomain && <div className="muted">{t.subdomain}</div>}
                </td>
                <td>{statusBadge(t)}</td>
                <td>{t.plan_tier}</td>
                <td>{t.routers}/{t.max_routers}</td>
                <td>{t.customers}/{t.max_customers}</td>
                <td className="muted">{t.trial_ends_at ? new Date(t.trial_ends_at).toLocaleDateString() : '—'}</td>
                <td className="muted">{new Date(t.created_at).toLocaleDateString()}</td>
              </tr>
            ))}
            {tenants.length === 0 && <tr><td colSpan={7} className="muted">No tenants match.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
