import { useCallback, useEffect, useState } from 'react';
import { v2Me, v2ListInvites, v2CreateInvite, v2RevokeInvite, type V2Invite, type V2User } from '@/lib/api-v2';
import { Users, UserPlus, XCircle } from 'lucide-react';

const INVITE_ROLES = [
  { value: 'technician', label: 'Technician', desc: 'Devices, health, sessions, router config' },
  { value: 'accountant', label: 'Accountant', desc: 'Invoices, payments, reports, audit log' },
  { value: 'support', label: 'Support', desc: 'Customers, sessions, notifications, tickets' },
];

export default function AccountTeam() {
  const [user, setUser] = useState<V2User | null>(null);
  const [invites, setInvites] = useState<V2Invite[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('technician');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    try {
      const me = await v2Me();
      setUser(me.data.user);
      if (me.data.user.role === 'owner') {
        const res = await v2ListInvites();
        setInvites(res.data.invites);
      }
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    // Load data from the server; setters run after the asynchronous request resolves.
    // oxlint-disable-next-line react/set-state-in-effect
    load();
  }, [load]);

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(''); setMessage(''); setSending(true);
    try {
      await v2CreateInvite(email, role);
      setMessage(`Invitation sent to ${email}`);
      setEmail('');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not send the invite');
    } finally {
      setSending(false);
    }
  };

  if (!user) return <div className="text-gray-500 text-sm">Loading...</div>;

  if (user.role !== 'owner') {
    return (
      <div className="max-w-xl mx-auto bg-white rounded-xl border border-gray-200 p-8 text-center">
        <Users className="h-10 w-10 text-gray-300 mx-auto mb-3" />
        <h2 className="text-lg font-semibold text-gray-900 mb-2">Owner only</h2>
        <p className="text-sm text-gray-600">Team invites are managed by the workspace owner.</p>
      </div>
    );
  }

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <h1 className="text-2xl font-bold text-gray-900">Team</h1>
      <p className="text-sm text-gray-600 -mt-4">
        Invite staff to your workspace. Invites expire after 7 days and each account gets its own login.
      </p>

      {message && <div className="p-3 rounded-md bg-green-50 text-green-700 text-sm border border-green-100">{message}</div>}
      {error && <div className="p-3 rounded-md bg-red-50 text-red-600 text-sm border border-red-100">{error}</div>}

      <form onSubmit={handleInvite} className="bg-white rounded-xl border border-gray-200 p-6 space-y-4">
        <h2 className="font-semibold text-gray-900 flex items-center gap-2">
          <UserPlus className="h-4 w-4 text-gray-400" /> Send an invite
        </h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <input required type="email" value={email} onChange={(e) => setEmail(e.target.value)}
            placeholder="teammate@yourisp.com"
            className="px-3 py-2 border border-gray-300 rounded-md text-sm outline-none focus:ring-2 focus:ring-blue-500" />
          <select value={role} onChange={(e) => setRole(e.target.value)}
            className="px-3 py-2 border border-gray-300 rounded-md text-sm outline-none focus:ring-2 focus:ring-blue-500 bg-white">
            {INVITE_ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
        </div>
        <p className="text-xs text-gray-500">{INVITE_ROLES.find((r) => r.value === role)?.desc}</p>
        <button type="submit" disabled={sending}
          className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 disabled:opacity-60">
          {sending ? 'Sending...' : 'Send invite'}
        </button>
      </form>

      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <h2 className="font-semibold text-gray-900 mb-3">Invitations</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-500 border-b border-gray-100">
                <th className="pb-2 font-medium">Email</th>
                <th className="pb-2 font-medium">Role</th>
                <th className="pb-2 font-medium">Status</th>
                <th className="pb-2 font-medium">Expires</th>
                <th className="pb-2 font-medium"></th>
              </tr>
            </thead>
            <tbody>
              {invites.map((inv) => (
                <tr key={inv.id} className="border-b border-gray-50">
                  <td className="py-2 text-gray-900">{inv.email}</td>
                  <td className="py-2 text-gray-600 capitalize">{inv.role}</td>
                  <td className="py-2">
                    <span className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium ${
                      inv.status === 'pending' ? 'bg-yellow-50 text-yellow-700'
                        : inv.status === 'accepted' ? 'bg-green-50 text-green-700'
                        : 'bg-gray-100 text-gray-500'
                    }`}>{inv.status}</span>
                  </td>
                  <td className="py-2 text-gray-500">{new Date(inv.expires_at).toLocaleDateString()}</td>
                  <td className="py-2 text-right">
                    {inv.status === 'pending' && (
                      <button
                        onClick={async () => {
                          try { await v2RevokeInvite(inv.id); await load(); }
                          catch (err: any) { setError(err.response?.data?.error || 'Could not revoke'); }
                        }}
                        className="text-xs text-red-600 hover:underline inline-flex items-center gap-1">
                        <XCircle className="h-3 w-3" /> Revoke
                      </button>
                    )}
                  </td>
                </tr>
              ))}
              {invites.length === 0 && (
                <tr><td colSpan={5} className="py-4 text-gray-500">No invitations yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
