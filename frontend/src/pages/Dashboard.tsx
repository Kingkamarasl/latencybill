import { useState, useEffect } from 'react';
import { getStats, listDevices, listCustomers, listInvoices, listSessions } from '@/lib/api';
import { type Stats, type Device } from '@/lib/types';
import {
  TrendingUp,
  Users,
  CreditCard,
  Activity,
  Wifi,
  AlertCircle,
  Plus,
  Router,
} from 'lucide-react';

const formatCurrency = (amount: number, currency = 'USD') => {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
  }).format(amount);
};

const statCards = [
  {
    label: 'Total Customers',
    value: '0',
    icon: Users,
    color: 'text-blue-600',
    bg: 'bg-blue-50',
    href: '/customers',
  },
  {
    label: 'Active Sessions',
    value: '0',
    icon: Activity,
    color: 'text-green-600',
    bg: 'bg-green-50',
    href: '/sessions',
  },
  {
    label: 'Total Revenue',
    value: '$0',
    icon: CreditCard,
    color: 'text-emerald-600',
    bg: 'bg-emerald-50',
    href: '/invoices',
  },
  {
    label: 'Unpaid Invoices',
    value: '0',
    icon: AlertCircle,
    color: 'text-amber-600',
    bg: 'bg-amber-50',
    href: '/invoices',
  },
];

export default function Dashboard() {
  const [stats, setStats] = useState<Stats>({
    totalCustomers: 0,
    activeSessions: 0,
    totalRevenue: 0,
    unpaidInvoices: 0,
  });
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const [sRes, dRes, cRes, iRes, sRes2] = await Promise.all([
          getStats(),
          listDevices(),
          listCustomers(),
          listInvoices(),
          listSessions({ active: 'true' }),
        ]);
        setStats(sRes.data);
        setDevices(dRes.data);
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  if (loading) {
    return (
      <div className="p-8 flex flex-col items-center justify-center min-h-[400px]">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600" />
        <p className="mt-4 text-gray-600">Loading...</p>
      </div>
    );
  }

  const onlineDevices = devices.filter((d) => d.status === 'online').length;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Dashboard</h1>
        <p className="text-gray-600">Overview of your network billing system</p>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {statCards.map((card) => (
          <a
            key={card.label}
            href={card.href}
            className="group block bg-white p-6 rounded-xl shadow border border-gray-200 hover:border-blue-300 transition-colors"
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-gray-600">{card.label}</p>
                <p className="text-2xl font-bold text-gray-900">{card.value}</p>
              </div>
              <div className={`w-10 h-10 rounded-lg flex items-center justify-center bg-gray-100 ${card.bg}`}>
                <card.icon className="h-5 w-5 {card.color}" />
              </div>
            </div>
          </a>
        ))}
      </div>

      {/* Router Health */}
      <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-gray-900">Router Health</h3>
          <span className={`px-2 py-1 rounded-full text-xs font-medium ${onlineDevices === devices.length ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'}`}>
            {onlineDevices}/{devices.length} Online
          </span>
        </div>

        {devices.length === 0 ? (
          <div className="bg-blue-50 rounded-lg border border-blue-200 p-6">
            <div className="flex items-center gap-3 mb-4">
              <Router className="h-5 w-5 text-blue-600" />
              <span className="text-sm font-medium text-gray-900">No routers registered yet</span>
            </div>
            <p className="text-sm text-gray-600 mb-4">
              Get started by adding your first MikroTik router. Once onboarded, you'll see
              real-time health, bandwidth, and session data here.
            </p>
            <a href="/devices" className="inline-flex items-center gap-2 text-sm font-medium text-blue-600 hover:text-blue-700">
              <Plus className="h-4 w-4" /> Add your first router
            </a>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-200">
                <tr>
                  <th className="px-4 py-3 font-medium text-gray-600">Device</th>
                  <th className="px-4 py-3 font-medium text-gray-600">IP Address</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Status</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Active Users</th>
                  <th className="px-4 py-3 font-medium text-gray-600">CPU Load</th>
                  <th className="px-4 py-3 font-medium text-gray-600 text-right">Last Seen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {devices.map((d) => (
                  <tr key={d.id} className="hover:bg-gray-50">
                    <td className="px-4 py-3 font-medium text-gray-900">{d.name}</td>
                    <td className="px-4 py-3 text-gray-600 font-mono text-sm">{d.ip_address}</td>
                    <td className="px-4 py-3">
                      <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                        d.status === 'online' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'
                      }`}>
                        {d.status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-gray-600">{d.active_users}</td>
                    <td className="px-4 py-3 text-gray-600">{d.cpu_load || '—'}</td>
                    <td className="px-4 py-3 text-gray-600 text-sm font-mono">
                      {d.last_seen ? new Date(d.last_seen).toLocaleString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Quick actions */}
      <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
        <h3 className="text-lg font-bold text-gray-900 mb-4">Quick Actions</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <a
            href="/customers"
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 transition-colors"
          >
            <Plus className="h-4 w-4" /> Add Customer
          </a>
          <a
            href="/plans"
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 transition-colors"
          >
            <Plus className="h-4 w-4" /> Add Plan
          </a>
          <a
            href="/devices"
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 transition-colors"
          >
            <Router className="h-4 w-4" /> Add Router
          </a>
        </div>
        <div className="mt-4">
          <a href="/vouchers" className="inline-flex items-center gap-2 text-sm font-medium text-blue-600 hover:text-blue-700">
            <CreditCard className="h-4 w-4" /> Create Vouchers
          </a>
        </div>
      </div>
    </div>
  );
}