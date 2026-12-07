import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Activity, RefreshCw, Search, Power, Users, ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { disconnectSession, listConnectedUsers, setCustomerAccess } from '@/lib/api';
import type { ConnectedUser } from '@/lib/types';

function formatBytes(value: number) {
  const bytes = Number(value || 0);
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / Math.pow(1024, index)).toFixed(1)} ${units[index]}`;
}

function elapsed(value: string) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}

export default function ConnectedUsers() {
  const [users, setUsers] = useState<ConnectedUser[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadUsers = useCallback(async () => {
    try {
      setError('');
      const response = await listConnectedUsers(search);
      setUsers(response.data);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not load connected users.');
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    void loadUsers();
    const interval = window.setInterval(() => void loadUsers(), 15000);
    return () => window.clearInterval(interval);
  }, [loadUsers]);

  const totals = useMemo(() => ({
    users: users.length,
    upload: users.reduce((sum, item) => sum + Number(item.input_octets || 0), 0),
    download: users.reduce((sum, item) => sum + Number(item.output_octets || 0), 0),
    blocked: users.filter((item) => item.customer_status === 'suspended').length
  }), [users]);

  async function handleToggleAccess(user: ConnectedUser) {
    if (!['active', 'suspended'].includes(user.customer_status)) {
      setError('This account must be renewed/reactivated through billing before access can be changed.');
      return;
    }
    const blocked = user.customer_status === 'active';
    if (!confirm(blocked
      ? `Block ${user.username} and disconnect all active sessions?`
      : `Unblock ${user.username}? They will be allowed to reconnect.`)) return;
    setBusy(user.id);
    setError('');
    setNotice('');
    try {
      const response = await setCustomerAccess(
        user.customer_id, blocked, blocked ? 'Blocked from connected users monitor' : 'Unblocked from connected users monitor'
      );
      setNotice(blocked
        ? `Account blocked. ${response.data.sessionsDisconnected} session(s) disconnected; ${response.data.sessionsFailed} not acknowledged.`
        : 'Account unblocked. Subscriber can reconnect.');
      await loadUsers();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not change subscriber access.');
    } finally {
      setBusy(null);
    }
  }

  async function handleDisconnect(user: ConnectedUser) {
    if (!confirm(`Disconnect the active session for ${user.username} on ${user.device_name}?`)) return;
    setBusy(user.id);
    setError('');
    setNotice('');
    try {
      const response = await disconnectSession(user.id);
      setNotice(response.data.success
        ? `Session for ${user.username} was disconnected.`
        : `Router did not acknowledge the disconnect for ${user.username}; the session remains listed.`);
      await loadUsers();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not disconnect this session.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Connected users</h1>
          <p className="text-sm text-gray-600">Live RADIUS sessions across your registered MikroTik routers. Refreshes every 15 seconds.</p>
        </div>
        <button onClick={() => void loadUsers()} disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh now
        </button>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">{notice}</div>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><Users className="h-4 w-4" /> Active sessions</div><div className="mt-2 text-2xl font-semibold">{totals.users}</div></div>
        <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><ArrowUpFromLine className="h-4 w-4" /> Upload traffic</div><div className="mt-2 text-2xl font-semibold">{formatBytes(totals.upload)}</div></div>
        <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><ArrowDownToLine className="h-4 w-4" /> Download traffic</div><div className="mt-2 text-2xl font-semibold">{formatBytes(totals.download)}</div></div>
        <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><Activity className="h-4 w-4" /> Blocked accounts still online</div><div className="mt-2 text-2xl font-semibold">{totals.blocked}</div></div>
      </div>

      <div className="rounded-xl border border-gray-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-gray-200 p-4 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
            <input value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="Search username, MAC, IP or router"
              className="w-full rounded-lg border border-gray-300 py-2 pl-9 pr-3 text-sm" />
          </div>
          <span className="text-xs text-gray-500">{users.length} session(s), maximum 500 displayed</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1050px] text-left">
            <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
              <tr><th className="px-4 py-3">Subscriber</th><th className="px-4 py-3">IP / MAC</th><th className="px-4 py-3">Router</th><th className="px-4 py-3">Connected</th><th className="px-4 py-3">Traffic up / down</th><th className="px-4 py-3">Account</th><th className="px-4 py-3">Action</th></tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? <tr><td colSpan={7} className="py-10 text-center text-sm text-gray-500">Loading connected users…</td></tr>
                : users.length === 0 ? <tr><td colSpan={7} className="py-10 text-center text-sm text-gray-500">No active RADIUS sessions found.</td></tr>
                : users.map((user) => (
                  <tr key={user.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3"><Link to={`/customers/${user.customer_id}/activity`} className="font-medium text-blue-700 hover:underline">{user.username}</Link><div className="text-xs text-gray-500">{user.session_id}</div></td>
                    <td className="px-4 py-3"><div className="text-sm text-gray-800">{user.ip_address || 'No IP reported'}</div><div className="font-mono text-xs text-gray-500">{user.mac_address || 'No MAC reported'}</div></td>
                    <td className="px-4 py-3 text-sm text-gray-700">{user.device_name}</td>
                    <td className="px-4 py-3"><div className="text-sm text-gray-800">{elapsed(user.start_time)}</div><div className="text-xs text-gray-500">Seen {new Date(user.last_seen).toLocaleTimeString()}</div></td>
                    <td className="px-4 py-3 text-sm text-gray-700"><div>{formatBytes(user.input_octets)} up</div><div>{formatBytes(user.output_octets)} down</div></td>
                    <td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-xs font-medium ${user.customer_status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>{user.customer_status}</span></td>
                    <td className="px-4 py-3"><div className="flex flex-wrap gap-2">
                      <button onClick={() => void handleToggleAccess(user)} disabled={busy === user.id || !['active', 'suspended'].includes(user.customer_status)}
                        className={`rounded-lg px-3 py-1.5 text-xs font-medium disabled:opacity-50 ${user.customer_status === 'active' ? 'bg-amber-50 text-amber-800 hover:bg-amber-100' : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'}`}>
                        {busy === user.id ? 'Updating…' : user.customer_status === 'active' ? 'Block account' : user.customer_status === 'suspended' ? 'Unblock' : 'Renew required'}
                      </button>
                      <button onClick={() => void handleDisconnect(user)} disabled={busy === user.id}
                        className="inline-flex items-center gap-1 rounded-lg bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 disabled:opacity-50">
                        <Power className="h-3.5 w-3.5" /> Disconnect
                      </button>
                    </div></td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </div>
      <p className="text-xs text-gray-500">Traffic values come from RADIUS accounting updates and may lag behind the router. Disconnect is confirmed only after the router returns a RADIUS Disconnect-ACK.</p>
    </div>
  );
}
