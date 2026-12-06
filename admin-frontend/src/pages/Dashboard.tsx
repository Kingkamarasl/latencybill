import { useEffect, useState } from 'react';
import { api, type SystemStats } from '../lib/api';
import { useMe } from '../components/Layout';

export default function Dashboard() {
  const { me } = useMe();
  const [stats, setStats] = useState<SystemStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    try {
      setLoading(true);
      const data = await api<SystemStats>('/system/stats');
      setStats(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load system stats');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  if (loading) return <div className="container muted">Loading dashboard…</div>;
  if (error) return <div className="panel error">{error}</div>;

  const kpis = [
    { label: 'Tenants', value: stats?.tenants ?? 0 },
    { label: 'Staff', value: stats?.staff ?? 0 },
    { label: 'Devices', value: stats?.devices ?? 0 },
    { label: 'Customers', value: stats?.customers ?? 0 },
    { label: 'Active Sessions', value: stats?.activeSessions ?? 0 },
    { label: 'Unacknowledged Alerts', value: stats?.unacknowledgedAlerts ?? 0 },
    { label: 'Open Tickets', value: stats?.openTickets ?? 0 }
  ];

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Platform Admin — System Overview</h2>
        <button className="primary" onClick={() => void load()}>Refresh</button>
      </div>

      <div className="row">
        {kpis.map((k) => (
          <div key={k.label} className="panel" style={{ flex: 1, minWidth: 150, textAlign: 'center' }}>
            <div className="muted" style={{ fontSize: '12px', textTransform: 'uppercase', letterSpacing: '0.05em' }}>{k.label}</div>
            <div style={{ fontSize: '28px', fontWeight: '700', marginTop: 4 }}>{k.value}</div>
          </div>
        ))}
      </div>

      <div className="panel">
        <h3 style={{ marginTop: 0 }}>Signed in as</h3>
        <p>
          <strong>{me?.staff.full_name}</strong> ({me?.staff.email}){' '}
          {me?.roles.map((r) => <span key={r.id} className="badge">{r.name}</span>)}
        </p>
        <p className="muted">{me?.permissions.length} permissions granted.</p>
        <p className="muted">
          System management modules: fleet, alerts, bandwidth, support,
          feature flags. Use the navigation to manage each area.
        </p>
      </div>
    </>
  );
}
