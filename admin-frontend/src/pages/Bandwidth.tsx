import { useEffect, useState } from 'react';
import { api, type BandwidthSnapshot } from '../lib/api';

export default function Bandwidth() {
  const [snapshots, setSnapshots] = useState<BandwidthSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deviceId, setDeviceId] = useState('');

  const load = async () => {
    try {
      setLoading(true);
      const p = new URLSearchParams();
      if (deviceId) p.set('deviceId', deviceId);
      const list = await api<BandwidthSnapshot[]>(`/system/bandwidth/snapshots?${p.toString()}`);
      setSnapshots(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load bandwidth snapshots');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [deviceId]);

  const totals = snapshots.reduce(
    (acc, s) => ({
      input: acc.input + s.input_bytes,
      output: acc.output + s.output_bytes
    }),
    { input: 0, output: 0 }
  );

  const fmtBytes = (b: number) => {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let size = b;
    let i = 0;
    while (size >= 1024 && i < units.length - 1) { size /= 1024; i++; }
    return `${size.toFixed(2)} ${units[i]}`;
  };

  if (loading) return <div className="container muted">Loading bandwidth snapshots…</div>;
  if (error) return <div className="panel error">{error}</div>;

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Bandwidth Snapshots</h2>
        <div className="row">
          <label>Device ID:</label>
          <input
            value={deviceId}
            onChange={(e) => setDeviceId(e.target.value)}
            placeholder="filter by device…"
          />
          <button className="primary" onClick={() => void load()}>Refresh</button>
        </div>
      </div>

      <div className="panel row">
        <div><div className="muted">Total input</div><strong>{fmtBytes(totals.input)}</strong></div>
        <div><div className="muted">Total output</div><strong>{fmtBytes(totals.output)}</strong></div>
        <div><div className="muted">Snapshots</div><strong>{snapshots.length}</strong></div>
      </div>

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>Recorded</th><th>Device</th><th>Customer</th>
              <th>Input</th><th>Output</th><th>In Packets</th><th>Out Packets</th>
            </tr>
          </thead>
          <tbody>
            {snapshots.map((s) => (
              <tr key={s.id}>
                <td className="muted">{new Date(s.recorded_at).toLocaleString()}</td>
                <td className="muted">{s.device_id || '—'}</td>
                <td className="muted">{s.customer_id || '—'}</td>
                <td>{fmtBytes(s.input_bytes)}</td>
                <td>{fmtBytes(s.output_bytes)}</td>
                <td className="muted">{s.input_packets}</td>
                <td className="muted">{s.output_packets}</td>
              </tr>
            ))}
            {snapshots.length === 0 && <tr><td colSpan={7} className="muted">No snapshots found.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
