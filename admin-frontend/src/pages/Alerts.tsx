import { useEffect, useState } from 'react';
import { api, type NetworkAlert } from '../lib/api';

export default function Alerts() {
  const [alerts, setAlerts] = useState<NetworkAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [acknowledgedFilter, setAcknowledgedFilter] = useState<string>('');

  const load = async () => {
    try {
      setLoading(true);
      const p = new URLSearchParams();
      if (acknowledgedFilter) p.set('acknowledged', acknowledgedFilter);
      const filtered = await api<NetworkAlert[]>(`/system/alerts?${p.toString()}`);
      setAlerts(filtered);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load alerts');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [acknowledgedFilter]);

  const acknowledge = async (id: string) => {
    try {
      await api<NetworkAlert>(`/system/alerts/${id}/acknowledge`, { method: 'PATCH' });
      await load();
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Acknowledge failed');
    }
  };

  const severityColor = (s: string) => {
    switch (s) {
      case 'critical': return 'danger';
      case 'high': return 'danger';
      case 'medium': return 'warn';
      default: return 'ok';
    }
  };

  if (loading) return <div className="container muted">Loading alerts…</div>;
  if (error) return <div className="panel error">{error}</div>;

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Network Alerts</h2>
        <div className="row">
          <label>Acknowledge filter:</label>
          <select
            value={acknowledgedFilter}
            onChange={(e) => setAcknowledgedFilter(e.target.value)}
          >
            <option value="">all</option>
            <option value="false">unacknowledged</option>
            <option value="true">acknowledged</option>
          </select>
          <button className="primary" onClick={() => void load()}>Refresh</button>
        </div>
      </div>

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Time</th><th>Device</th><th>Type</th><th>Severity</th>
              <th>Acknowledged</th><th>Message</th><th>Action</th>
            </tr>
          </thead>
          <tbody>
            {alerts.map((a) => (
              <tr key={a.id}>
                <td className="muted">{new Date(a.created_at).toLocaleString()}</td>
                <td className="muted">{a.device_name || '—'}</td>
                <td className="muted">{a.alert_type}</td>
                <td><span className={`badge ${severityColor(a.severity)}`}>{a.severity}</span></td>
                <td>
                  {a.is_acknowledged ? (
                    <span className="badge ok">yes · {new Date(a.acknowledged_at!).toLocaleTimeString()}</span>
                  ) : (
                    <span className="badge warn">no</span>
                  )}
                </td>
                <td className="muted" style={{ maxWidth: '40ch', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {a.message}
                </td>
                <td>
                  {!a.is_acknowledged && (
                    <button className="primary" onClick={() => void acknowledge(a.id)}>Acknowledge</button>
                  )}
                </td>
              </tr>
            ))}
            {alerts.length === 0 && <tr><td colSpan={7} className="muted">No alerts found.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
