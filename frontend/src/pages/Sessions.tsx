import { useState, useEffect, useCallback } from 'react';
import { getAuth, listSessions, disconnectCustomer, coaCustomer, updateCustomer } from '@/lib/api';
import { type Session } from '@/lib/types';
import { RefreshCw, Power, BarChart2 } from 'lucide-react';

export default function Sessions() {
  const role = getAuth()?.user.role || '';
  const canManage = role === 'admin' || role === 'operator';
  const canApplyCoA = role === 'admin';
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeOnly, setActiveOnly] = useState(true);

  const loadSessions = useCallback(async () => {
    try {
      const res = await listSessions({ active: activeOnly ? 'true' : undefined });
      setSessions(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [activeOnly]);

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

  const handleCoA = async (id: string, rateLimit: string) => {
    try {
      await coaCustomer(id, rateLimit);
      loadSessions();
    } catch (err: any) {
      alert(err.response?.data?.error || 'CoA failed');
    }
  };

  const handleBlock = async (session: Session) => {
    if (!confirm('Block ' + session.customer_name + ' and disconnect their current session?')) return;
    try {
      await updateCustomer(session.customer_id, { status: 'suspended' });
      if (session.is_active) {
        try {
          const response = await disconnectCustomer(session.customer_id);
          if (!response.data?.success) {
            alert('Customer blocked, but the router did not confirm the disconnect. The account is suspended and future authentication will be denied.');
          }
        } catch {
          alert('Customer blocked, but the current session could not be disconnected. The account is suspended and future authentication will be denied.');
        }
      }
      await loadSessions();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to block customer');
    }
  };

  const handleUnblock = async (session: Session) => {
    if (!confirm('Restore access for ' + session.customer_name + '?')) return;
    try {
      await updateCustomer(session.customer_id, { status: 'active' });
      await loadSessions();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to restore customer access');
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
        <div className="flex items-center gap-2">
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
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Access</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Device</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">IP Address</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Upload</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Download</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Started</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-gray-500">Loading...</td>
              </tr>
            ) : sessions.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-gray-500">No active sessions</td>
              </tr>
            ) : (
              sessions.map((s) => (
                <tr key={s.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 font-medium text-gray-900">{s.customer_name}</td>
                  <td className="px-6 py-4"><span className={s.customer_status === 'active' ? 'px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-700' : 'px-2 py-1 rounded-full text-xs font-medium bg-red-100 text-red-700'}>{s.customer_status}</span></td>
                  <td className="px-6 py-4 text-gray-600">{s.device_name}</td>
                  <td className="px-6 py-4 text-gray-600 font-mono">{s.framed_ip_address || '—'}</td>
                  <td className="px-6 py-4 text-gray-600">{formatBytes(s.output_octets)}</td>
                  <td className="px-6 py-4 text-gray-600">{formatBytes(s.input_octets)}</td>
                  <td className="px-6 py-4 text-gray-600 text-sm">
                    {new Date(s.start_time).toLocaleString()}
                  </td>
                  <td className="px-6 py-4 flex gap-2">
                    {canManage && (
                      <button
                        onClick={() => handleDisconnect(s.customer_id)}
                        className="px-3 py-1 text-xs rounded bg-red-50 text-red-600 hover:bg-red-100"
                      >
                        <Power className="h-3 w-3" /> Kick
                      </button>
                    )}
                    {canApplyCoA && (
                      <button
                        onClick={() => handleCoA(s.customer_id, '1024k/512k')}
                        className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-600 hover:bg-blue-100"
                      >
                        <BarChart2 className="h-3 w-3" /> CoA
                      </button>
                    )}
                    {canManage && (s.customer_status === 'suspended' ? (
                      <button onClick={() => handleUnblock(s)} className="px-3 py-1 text-xs rounded bg-green-50 text-green-700 hover:bg-green-100">Unblock</button>
                    ) : (
                      <button onClick={() => handleBlock(s)} className="px-3 py-1 text-xs rounded bg-amber-50 text-amber-800 hover:bg-amber-100">Block</button>
                    ))}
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
