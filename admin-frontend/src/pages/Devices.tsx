import { useEffect, useState, useCallback } from 'react';
import { api, type Device, type DeviceHealth } from '../lib/api';

export default function Devices() {
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [health, setHealth] = useState<Record<string, DeviceHealth>>({});
  const [pinging, setPinging] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const list = await api<Device[]>('/system/devices');
      setDevices(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load devices');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const loadHealth = async (id: string) => {
    try {
      const h = await api<DeviceHealth>(`/system/devices/${id}/health`);
      setHealth((prev) => ({ ...prev, [id]: h }));
    } catch (err) {
      // health is best-effort
    }
  };

  const ping = async (id: string) => {
    setPinging((prev) => new Set([...prev, id]));
    try {
      await api<{ reachable: boolean; status: string }>(`/system/devices/${id}/ping`, {
        method: 'POST'
      });
      setPinging((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      await loadHealth(id);
      await load();
    } catch (err) {
      setPinging((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
      alert(err instanceof Error ? err.message : 'Ping failed');
    }
  };

  if (loading) return <div className="container muted">Loading devices…</div>;
  if (error) return <div className="panel error">{error}</div>;

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Router Fleet</h2>
        <button className="primary" onClick={() => void load()}>Refresh</button>
      </div>

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Name</th><th>IP</th><th>Status</th><th>RADIUS</th>
              <th>Active Sessions</th><th>WireGuard</th><th>Last Seen</th><th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {devices.map((d) => {
              const h = health[d.id];
              const fresh = h?.diagnostics.radiusTrafficFresh;
              const statusColor = fresh ? 'ok' : h?.diagnostics.status === 'online' ? 'warn' : 'danger';
              return (
                <tr key={d.id}>
                  <td><strong>{d.name}</strong></td>
                  <td className="muted">{d.ip_address}</td>
                  <td><span className={`badge ${statusColor}`}>{h?.diagnostics.status || d.status || 'unknown'}</span></td>
                  <td><span className={`badge ${fresh ? 'ok' : 'danger'}`}>{fresh ? 'fresh' : 'stale'}</span></td>
                  <td className="muted">{h?.diagnostics.activeSessions ?? '—'}</td>
                  <td><span className={`badge ${h?.diagnostics.wireguard.onboarded ? 'ok' : 'muted'}`}>
                    {h?.diagnostics.wireguard.onboarded ? 'onboarded' : '—'}
                  </span></td>
                  <td className="muted">{d.last_seen ? new Date(d.last_seen).toLocaleString() : '—'}</td>
                  <td>
                    <button className="danger" onClick={() => void loadHealth(d.id)}>Health</button>
                    {pinging.has(d.id) ? (
                      <button disabled>Pinging…</button>
                    ) : (
                      <button className="primary" onClick={() => void ping(d.id)}>Ping</button>
                    )}
                  </td>
                </tr>
              );
            })}
            {devices.length === 0 && <tr><td colSpan={8} className="muted">No devices found.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
