import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, RefreshCw, Activity, ArrowDownToLine, ArrowUpFromLine, Power } from 'lucide-react';
import { getCustomerActivity, setCustomerAccess } from '@/lib/api';
import type { CustomerActivityResponse } from '@/lib/types';

function formatBytes(value: number) {
  const bytes = Number(value || 0);
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, index)).toFixed(2)} ${units[index]}`;
}

export default function CustomerActivity() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState<CustomerActivityResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const response = await getCustomerActivity(id, 100);
      setData(response.data);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not load customer activity.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [id]);

  async function toggleAccess() {
    if (!data) return;
    if (!['active', 'suspended'].includes(data.customer.status)) {
      setError('This account must be renewed/reactivated through billing before access can be changed.');
      return;
    }
    const blocked = data.customer.status === 'active';
    if (!confirm(blocked ? 'Block this subscriber and disconnect active sessions?' : 'Unblock this subscriber?')) return;
    try {
      const response = await setCustomerAccess(id, blocked, 'Changed from customer activity page');
      setNotice(blocked
        ? `Account blocked. ${response.data.sessionsDisconnected} session(s) disconnected; ${response.data.sessionsFailed} not acknowledged.`
        : 'Account unblocked. Subscriber can reconnect.');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not change subscriber access.');
    }
  }

  if (loading && !data) return <div className="p-8 text-sm text-gray-500">Loading customer activity…</div>;
  if (error && !data) return <div className="space-y-4"><button onClick={() => navigate('/customers')} className="text-sm text-blue-700">← Customers</button><div className="rounded-lg bg-red-50 p-4 text-sm text-red-700">{error}</div></div>;
  if (!data) return null;

  const { customer, sessions, totals } = data;
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <button onClick={() => navigate('/customers')} className="mb-2 inline-flex items-center gap-1 text-sm text-blue-700 hover:underline"><ArrowLeft className="h-4 w-4" /> Customers</button>
          <h1 className="text-2xl font-bold text-gray-900">{customer.username} activity</h1>
          <p className="text-sm text-gray-600">RADIUS session history and network usage. This page does not show websites or page URLs visited.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm"><RefreshCw className="h-4 w-4" /> Refresh</button>
          <button onClick={() => void toggleAccess()} disabled={!['active', 'suspended'].includes(customer.status)} className={`inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40 ${customer.status === 'active' ? 'bg-red-600 text-white' : 'bg-emerald-600 text-white'}`}><Power className="h-4 w-4" /> {customer.status === 'active' ? 'Block account' : customer.status === 'suspended' ? 'Unblock account' : 'Renew required'}</button>
        </div>
      </div>
      {error && <div className="rounded-lg bg-red-50 p-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg bg-blue-50 p-3 text-sm text-blue-700">{notice}</div>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border bg-white p-4"><div className="text-sm text-gray-500">Account status</div><div className="mt-2 text-xl font-semibold capitalize">{customer.status}</div></div>
        <div className="rounded-xl border bg-white p-4"><div className="text-sm text-gray-500">Total sessions</div><div className="mt-2 text-2xl font-semibold">{totals.total_sessions}</div></div>
        <div className="rounded-xl border bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><ArrowUpFromLine className="h-4 w-4" /> Upload</div><div className="mt-2 text-2xl font-semibold">{formatBytes(totals.total_upload_bytes)}</div></div>
        <div className="rounded-xl border bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><ArrowDownToLine className="h-4 w-4" /> Download</div><div className="mt-2 text-2xl font-semibold">{formatBytes(totals.total_download_bytes)}</div></div>
      </div>
      <section className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <div className="flex items-center justify-between border-b p-4"><h2 className="font-semibold text-gray-900">Recent connection history</h2><span className="text-xs text-gray-500">{sessions.length} records</span></div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[950px] text-left">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500"><tr><th className="px-4 py-3">Router</th><th className="px-4 py-3">IP / MAC</th><th className="px-4 py-3">Started</th><th className="px-4 py-3">Ended / Last seen</th><th className="px-4 py-3">Upload</th><th className="px-4 py-3">Download</th><th className="px-4 py-3">Status / cause</th><th className="px-4 py-3">Accounting updates</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {sessions.length === 0 ? <tr><td colSpan={8} className="py-10 text-center text-sm text-gray-500">No session history found.</td></tr> : sessions.map((session) => (
                <tr key={session.id}>
                  <td className="px-4 py-3 text-sm">{session.device_name || '—'}</td>
                  <td className="px-4 py-3"><div className="text-sm">{session.ip_address || '—'}</div><div className="font-mono text-xs text-gray-500">{session.calling_station_id || '—'}</div></td>
                  <td className="px-4 py-3 text-sm">{new Date(session.start_time).toLocaleString()}</td>
                  <td className="px-4 py-3 text-sm">{session.is_active ? (session.last_accounting_at ? new Date(session.last_accounting_at).toLocaleString() : 'Still active') : (session.stop_time ? new Date(session.stop_time).toLocaleString() : '—')}</td>
                  <td className="px-4 py-3 text-sm">{formatBytes(session.input_octets)}</td>
                  <td className="px-4 py-3 text-sm">{formatBytes(session.output_octets)}</td>
                  <td className="px-4 py-3"><div className={`text-xs font-medium ${session.is_active ? 'text-emerald-700' : 'text-gray-600'}`}>{session.is_active ? 'Active' : 'Ended'}</div><div className="text-xs text-gray-500">{session.terminate_cause || ''}</div></td>
                  <td className="px-4 py-3 text-sm">{session.accounting_updates}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <p className="text-xs text-gray-500">Usage is based on RADIUS accounting counters. It records connection times, client identifiers and data volume; it does not reveal HTTPS page contents or full browsing history.</p>
    </div>
  );
}
