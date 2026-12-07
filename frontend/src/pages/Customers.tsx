import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  listCustomers, createCustomer, setCustomerAccess, disconnectCustomer, coaCustomer,
} from '@/lib/api';
import { type Customer } from '@/lib/types';
import { Plus, Search, RefreshCw } from 'lucide-react';

export default function Customers() {
  const navigate = useNavigate();
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({
    username: '', password: '', email: '', phone: '', plan_id: '',
  });

  useEffect(() => {
    loadCustomers();
  }, []);

  async function loadCustomers() {
    try {
      const res = await listCustomers();
      setCustomers(res.data);
    } catch (err) {
      console.error(err);
    }
  }

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await createCustomer(formData);
      setShowForm(false);
      setFormData({ username: '', password: '', email: '', phone: '', plan_id: '' });
      loadCustomers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to create customer');
    }
  };

  const handleStatusChange = async (id: string, status: string) => {
    const blocked = status !== 'active';
    if (!confirm(blocked
      ? 'Block this customer and disconnect all currently active sessions?'
      : 'Unblock this customer? They will be able to reconnect.')) return;
    try {
      const result = await setCustomerAccess(id, blocked, blocked ? 'Blocked by staff from customer management' : 'Unblocked by staff');
      if (blocked && result.data.sessionsFailed > 0) {
        alert(`Customer blocked. ${result.data.sessionsDisconnected} session(s) disconnected; ${result.data.sessionsFailed} still need router acknowledgement.`);
      }
      await loadCustomers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to update customer access');
    }
  };

  const handleDisconnect = async (id: string) => {
    if (!confirm('Disconnect this customer?')) return;
    try {
      await disconnectCustomer(id);
      loadCustomers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to disconnect');
    }
  };

  const filtered = customers.filter((c) =>
    c.username.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Customers</h2>
          <p className="text-gray-600">Manage your subscriber accounts</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => setShowForm(true)}
            className="bg-blue-600 text-white px-4 py-2 rounded-lg font-medium hover:bg-blue-700 flex items-center gap-2"
          >
            <Plus className="h-4 w-4" /> Add Customer
          </button>
          <button
            onClick={loadCustomers}
            className="bg-white text-gray-700 px-4 py-2 rounded-lg font-medium border border-gray-300 hover:bg-gray-50 flex items-center gap-2"
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </div>

      {showForm && (
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Add Customer</h3>
          <form onSubmit={handleCreate} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Username</label>
              <input
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.username}
                onChange={(e) => setFormData({ ...formData, username: e.target.value })}
                placeholder="john_doe"
              />
            </div>
            <div className="col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Password</label>
              <input
                type="password"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.password}
                onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                placeholder="••••••••"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Email</label>
              <input
                type="email"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.email}
                onChange={(e) => setFormData({ ...formData, email: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Phone</label>
              <input
                type="tel"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.phone}
                onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
              />
            </div>
            <div className="col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Plan ID</label>
              <input
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.plan_id}
                onChange={(e) => setFormData({ ...formData, plan_id: e.target.value })}
                placeholder="Plan UUID"
              />
            </div>
            <div className="col-span-2 flex gap-2">
              <button
                type="submit"
                className="bg-blue-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-blue-700"
              >
                Create
              </button>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="bg-gray-200 text-gray-700 px-6 py-2 rounded-lg font-medium hover:bg-gray-300"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      <div className="relative">
        <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
          <Search className="h-4 w-4 text-gray-400" />
        </div>
        <input
          type="text"
          className="block w-full pl-9 pr-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none"
          placeholder="Search customers..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Username</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Status</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Plan</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Balance</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={5} className="py-8 text-center text-gray-500">
                  No customers found
                </td>
              </tr>
            ) : (
              filtered.map((c) => (
                <tr key={c.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 font-medium text-gray-900">{c.username}</td>
                  <td className="px-6 py-4">
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                      c.status === 'active' ? 'bg-green-100 text-green-700' :
                      c.status === 'suspended' ? 'bg-red-100 text-red-700' :
                      c.status === 'expired' ? 'bg-amber-100 text-amber-700' :
                      'bg-gray-100 text-gray-600'
                    }`}>
                      {c.status}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-gray-600">{c.plan_name || '—'}</td>
                  <td className="px-6 py-4 text-gray-600">${c.credit_balance.toFixed(2)}</td>
                  <td className="px-6 py-4 flex gap-2">
                    <button
                      onClick={() => handleStatusChange(c.id, c.status === 'active' ? 'suspended' : 'active')}
                      disabled={!['active', 'suspended'].includes(c.status)}
                      className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {c.status === 'active' ? 'Block' : c.status === 'suspended' ? 'Unblock' : 'Renew required'}
                    </button>
                    <button
                      onClick={() => navigate(`/customers/${c.id}/activity`)}
                      className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-700 hover:bg-blue-100"
                    >
                      Activity
                    </button>
                    <button
                      onClick={() => handleDisconnect(c.id)}
                      className="px-3 py-1 text-xs rounded bg-red-50 text-red-600 hover:bg-red-100"
                    >
                      Disconnect
                    </button>
                    <button
                      onClick={() => coaCustomer(c.id, '1024k/512k')}
                      className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-600 hover:bg-blue-100"
                    >
                      CoA
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
        <h4 className="font-bold text-amber-800 mb-2">Expiring Soon</h4>
        <p className="text-amber-700 text-sm">
          {customers.length} total customers. Check <a href="/expiring-soon" className="underline">expiring soon</a> list.
        </p>
      </div>
    </div>
  );
}
