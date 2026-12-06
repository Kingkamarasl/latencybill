import { useEffect, useState } from 'react';
import { api, type SupportTicket } from '../lib/api';

export default function Support() {
  const [tickets, setTickets] = useState<SupportTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState('');

  const load = async () => {
    try {
      setLoading(true);
      const p = new URLSearchParams();
      if (statusFilter) p.set('status', statusFilter);
      const list = await api<SupportTicket[]>(`/system/support/tickets?${p.toString()}`);
      setTickets(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load support tickets');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, [statusFilter]);

  const statusColor = (s: string) => {
    switch (s) {
      case 'open': return 'warn';
      case 'in_progress': return 'ok';
      case 'resolved': return 'ok';
      case 'closed': return 'muted';
      default: return 'muted';
    }
  };

  if (loading) return <div className="container muted">Loading support tickets…</div>;
  if (error) return <div className="panel error">{error}</div>;

  return (
    <>
      <div className="panel spread">
        <h2 style={{ margin: 0 }}>Support Tickets</h2>
        <div className="row">
          <label>Status:</label>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">all</option>
            <option value="open">open</option>
            <option value="in_progress">in progress</option>
            <option value="resolved">resolved</option>
            <option value="closed">closed</option>
          </select>
          <button className="primary" onClick={() => void load()}>Refresh</button>
        </div>
      </div>

      <div className="panel">
        <table>
          <thead>
            <tr>
              <th>ID</th><th>Subject</th><th>Customer</th><th>Priority</th>
              <th>Status</th><th>Assigned</th><th>Created</th>
            </tr>
          </thead>
          <tbody>
            {tickets.map((t) => (
              <tr key={t.id}>
                <td className="muted">{t.id.slice(0, 8)}</td>
                <td><strong>{t.subject}</strong></td>
                <td className="muted">{t.customer_name || t.customer_email || '—'}</td>
                <td className="muted">{t.priority}</td>
                <td><span className={`badge ${statusColor(t.status)}`}>{t.status}</span></td>
                <td className="muted">{t.assigned_to || '—'}</td>
                <td className="muted">{new Date(t.created_at).toLocaleString()}</td>
              </tr>
            ))}
            {tickets.length === 0 && <tr><td colSpan={7} className="muted">No tickets found.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}
