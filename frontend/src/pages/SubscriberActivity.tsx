import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, Activity, Clock3, Download, Upload, Wifi } from 'lucide-react';
import { getCustomerActivity } from '@/lib/api';
import type { SubscriberActivity as ActivityData } from '@/lib/types';

function formatBytes(value: number | string | null | undefined) {
  const bytes = Number(value || 0);
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, index)).toFixed(2)} ${units[index]}`;
}

function formatDuration(seconds: number | null | undefined) {
  const total = Number(seconds || 0);
  if (!total) return '—';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}

export default function SubscriberActivity() {
  const { id = '' } = useParams();
  const [data, setData] = useState<ActivityData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function load() {
    setError('');
    try {
      const result = await getCustomerActivity(id);
      setData(result.data);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not load subscriber activity.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, [id]);

  if (loading) return <div className="p-8 text-sm text-gray-500">Loading subscriber activity…</div>;
  if (error || !data) return <div className="space-y-4"><Link to="/customers" className="inline-flex items-center gap-2 text-sm text-blue-600"><ArrowLeft className="h-4 w-4" /> Customers</Link><div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error || 'Subscriber not found'}</div></div>;

  const { customer, summary, sessions, accounting } = data;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link to="/customers" className="rounded-lg border border-gray-300 bg-white p-2 text-gray-600 hover:bg-gray-50"><ArrowLeft className="h-4 w-4" /></Link>
        <div>
          <h1 className="text-2xl font-bold text-gray-900">{customer.username}</h1>
          <p className="text-sm text-gray-600">{customer.plan_name || 'No plan'} · Subscriber activity and RADIUS accounting</p>
        </div>
        <span className={`ml-auto rounded-full px-3 py-1 text-xs font-semibold ${customer.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{customer.status}</span>
      </div>

      {customer.block_reason && <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Block reason: {customer.block_reason}</div>}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
        {[
          { label: 'Total sessions', value: summary.total_sessions, icon: Activity },
          { label: 'Active now', value: summary.active_sessions, icon: Wifi },
          { label: 'Downloaded', value: formatBytes(summary.total_download_octets), icon: Download },
          { label: 'Uploaded', value: formatBytes(summary.total_upload_octets), icon: Upload },
          { label: 'Last connected', value: summary.last_connected_at ? new Date(summary.last_connected_at).toLocaleString() : '—', icon: Clock3 }
        ].map((item) => (
          <div key={item.label} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-xs text-gray-500">{item.label}<item.icon className="h-4 w-4" /></div>
            <div className="mt-2 break-words text-lg font-semibold text-gray-900">{item.value}</div>
          </div>
        ))}
      </div>

      <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-200 p-4">
          <h2 className="font-semibold text-gray-900">Connection history</h2>
          <p className="mt-1 text-xs text-gray-500">Latest 100 sessions reported by RADIUS accounting.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[850px] text-left">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr><th className="px-4 py-3">Started</th><th className="px-4 py-3">Router</th><th className="px-4 py-3">IP / MAC</th><th className="px-4 py-3">Download</th><th className="px-4 py-3">Upload</th><th className="px-4 py-3">State</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {sessions.length === 0 ? <tr><td colSpan={6} className="py-8 text-center text-sm text-gray-500">No session history.</td></tr> : sessions.map((session) => (
                <tr key={session.id}>
                  <td className="px-4 py-3 text-sm text-gray-700">{new Date(session.start_time).toLocaleString()}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{session.device_name || '—'}</td>
                  <td className="px-4 py-3 text-xs text-gray-600"><div>{session.framed_ip_address || '—'}</div><div className="font-mono">{session.calling_station_id || '—'}</div></td>
                  <td className="px-4 py-3 text-sm text-gray-700">{formatBytes(session.input_octets)}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{formatBytes(session.output_octets)}</td>
                  <td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-xs ${session.is_active ? 'bg-emerald-50 text-emerald-700' : 'bg-gray-100 text-gray-600'}`}>{session.is_active ? 'Active' : session.terminate_cause || 'Ended'}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-200 p-4">
          <h2 className="font-semibold text-gray-900">RADIUS accounting events</h2>
          <p className="mt-1 text-xs text-gray-500">Latest 200 authentication/accounting events. These counters show network usage, not exact pages or app content.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[800px] text-left">
            <thead className="bg-gray-50 text-xs uppercase text-gray-500">
              <tr><th className="px-4 py-3">Received</th><th className="px-4 py-3">Event</th><th className="px-4 py-3">Session</th><th className="px-4 py-3">Duration</th><th className="px-4 py-3">Download</th><th className="px-4 py-3">Upload</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {accounting.length === 0 ? <tr><td colSpan={6} className="py-8 text-center text-sm text-gray-500">No accounting events.</td></tr> : accounting.map((event, index) => (
                <tr key={`${event.session_id}-${event.received_at}-${index}`}>
                  <td className="px-4 py-3 text-sm text-gray-700">{new Date(event.received_at).toLocaleString()}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{event.acct_status_type}</td>
                  <td className="px-4 py-3 font-mono text-xs text-gray-600">{event.session_id}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{formatDuration(event.acct_session_time)}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{formatBytes(event.acct_input_octets)}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{formatBytes(event.acct_output_octets)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="rounded-lg border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-800">
        <strong>Visibility limitation:</strong> this activity view uses RADIUS sessions and accounting counters. It cannot identify exact HTTPS pages or inspect encrypted application content. Domain-level activity reporting requires a configured DNS logging/resolver integration and should be introduced separately with clear privacy controls.
      </div>
    </div>
  );
}
