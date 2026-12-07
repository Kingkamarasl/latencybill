import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { listSessions, disconnectCustomer, coaCustomer, blockCustomer, unblockCustomer } from '@/lib/api';
import { type Session } from '@/lib/types';
import { RefreshCw, Power, BarChart2 } from 'lucide-react';

export default function Sessions() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeOnly, setActiveOnly] = useState(true);
  const [search, setSearch] = useState('');

  const loadSessions = useCallback(async () => {
    try {
      const res = await listSessions({ active: activeOnly ? 'true' : undefined, search: search.trim() || undefined });
      setSessions(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [activeOnly, search]);

  useEffect(() => {
    // This starts an asynchronous API request; state updates happen after the response.
    // oxlint-disable-next-line react/set-state-in-effect
    loadSessions();
  }, [loadSessions]);

  const handleDisconnect = async (id: string) => {
    if (!confirm('Disconnect this session?')) return;
    try {
      await disconnectCustomer(id);
      loadSessions();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to disconnect');
    }
  };

  const handleBlock = async (id: string) => {
    if (!confirm('Block this subscriber and disconnect all active sessions?')) return;
    try {
      await blockCustomer(id, 'Blocked from connected users');
      loadSessions();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to block subscriber');
    }
  };

  const handleUnblock = async (id: string) => {
    if (!confirm('Unblock this subscriber? Expiry and overdue invoice checks still apply.')) return;
    try {
      await unblockCustomer(id);
      loadSessions();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to unblock subscriber');
    }
  };

  const handleCoA = async (id: string, rateLimit: string) => {
    try {
      await coaCustomer(id, rateLimit);
      loadSessions();
    } catch (err: any) {
      alert(err.response?.data?.error || 'CoA failed');
    }
  };

  const totalInput = sessions.reduce((sum, s) => sum + s.input_octets, 0);
  const totalOutput = sessions.reduce((sum, s) => sum + s.output_octets, 0);

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Active Sessions</h2>
          <p className="text-gray-600">Monitor connected subscribers</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <input value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="Search user, IP, MAC or router"
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm" />
          <label className="text-sm font-medium text-gray-600 flex items-center gap-2">
            <input
              type="checkbox"
              checked={activeOnly}
              onChange={(e) => setActiveOnly(e.target.checked)}
              className="rounded bg-gray-100 border-gray-300 text-blue-600 focus:ring-0"
            />
            Active sessions only
          </label>
          <button
            onClick={loadSessions}
            className="bg-white text-gray-700 px-4 py-2 rounded-lg font-medium border border-gray-300 hover:bg-gray-50 flex items-center gap-2"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <p className="text-sm font-medium text-gray-600">Total Sessions</p>
          <p className="text-2xl font-bold text-gray-900">{sessions.length}</p>
        </div>
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <p className="text-sm font-medium text-gray-600">Upload</p>
          <p className="text-2xl font-bold text-gray-900">{formatBytes(totalOutput)}</p>
        </div>
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <p className="text-sm font-medium text-gray-600">Download</p>
          <p className="text-2xl font-bold text-gray-900">{formatBytes(totalInput)}</p>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Customer</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Router</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">IP / MAC</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Upload</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Download</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Started</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-gray-500">Loading...</td>
              </tr>
            ) : sessions.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-gray-500">No active sessions</td>
              </tr>
            ) : (
              sessions.map((s) => (
                <tr key={s.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 font-medium text-gray-900"><div>{s.customer_name}</div><span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-medium ${s.customer_status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'}`}>{s.customer_status}</span></td>
                  <td className="px-6 py-4 text-gray-600"><div>{s.device_name}</div><div className="text-xs text-gray-400">{s.router_ip || ''}</div></td>
                  <td className="px-6 py-4 text-gray-600 font-mono"><div>{s.framed_ip_address || '—'}</div><div className="text-xs text-gray-400">{s.calling_station_id || 'MAC unknown'}</div></td>
                  <td className="px-6 py-4 text-gray-600">{formatBytes(s.output_octets)}</td>
                  <td className="px-6 py-4 text-gray-600">{formatBytes(s.input_octets)}</td>
                  <td className="px-6 py-4 text-gray-600 text-sm">
                    {new Date(s.start_time).toLocaleString()}
                  </td>
                  <td className="px-6 py-4 flex gap-2">
                    <button
                      onClick={() => handleDisconnect(s.customer_id)}
                      className="px-3 py-1 text-xs rounded bg-red-50 text-red-600 hover:bg-red-100"
                    >
                      <Power className="h-3 w-3" /> Kick
                    </button>
                    {s.customer_status === 'active' ? (
                      <button onClick={() => handleBlock(s.customer_id)}
                        className="px-3 py-1 text-xs rounded bg-amber-50 text-amber-700 hover:bg-amber-100">Block</button>
                    ) : s.customer_status === 'suspended' ? (
                      <button onClick={() => handleUnblock(s.customer_id)}
                        className="px-3 py-1 text-xs rounded bg-emerald-50 text-emerald-700 hover:bg-emerald-100">Unblock</button>
                    ) : null}
                    <Link to={`/customers/${s.customer_id}/activity`} className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-700 hover:bg-blue-100">Activity</Link>
                    <button
                      onClick={() => handleCoA(s.customer_id, '1024k/512k')}
                      className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-600 hover:bg-blue-100"
                    >
                      <BarChart2 className="h-3 w-3" /> CoA
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
