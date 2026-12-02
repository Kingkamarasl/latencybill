import { useState, useEffect } from 'react';
import { getStats, listDevices, listCustomers, listInvoices, listSessions } from '@/lib/api';
import { type Stats, type Device } from '@/lib/types';
import { TrendingUp, Users, CreditCard, Activity, Wifi, AlertCircle } from 'lucide-react';

const statCards = [
  { label: 'Total Customers', value: '0', icon: Users, color: 'text-blue-600', bg: 'bg-blue-50' },
  { label: 'Active Sessions', value: '0', icon: Activity, color: 'text-green-600', bg: 'bg-green-50' },
  { label: 'Total Revenue', value: '$0', icon: CreditCard, color: 'text-emerald-600', bg: 'bg-emerald-50' },
  { label: 'Unpaid Invoices', value: '0', icon: AlertCircle, color: 'text-amber-600', bg: 'bg-amber-50' },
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
        <h2 className="text-2xl font-bold text-gray-900">Dashboard</h2>
        <p className="text-gray-600">Overview of your network billing system</p>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {statCards.map((card) => (
          <div
            key={card.label}
            className={`bg-white p-6 rounded-xl shadow border border-gray-200 ${card.bg}`}
          >
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-gray-600">{card.label}</p>
                <p className="text-2xl font-bold text-gray-900">{card.value}</p>
              </div>
              <div className="w-10 h-10 rounded-lg flex items-center justify-center bg-gray-100">
                <card.icon className="h-5 w-5 {card.color}" />
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Devices health */}
      <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-lg font-bold text-gray-900">Router Health</h3>
          <span className={`px-2 py-1 rounded-full text-xs font-medium ${
            onlineDevices === devices.length ? 'bg-green-100 text-green-700' : 'bg-amber-100 text-amber-700'
          }`}>
            {onlineDevices}/{devices.length} Online
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-gray-200">
                <th className="pb-3 font-medium text-gray-600">Device</th>
                <th className="pb-3 font-medium text-gray-600">IP Address</th>
                <th className="pb-3 font-medium text-gray-600">Status</th>
                <th className="pb-3 font-medium text-gray-600">Active Users</th>
                <th className="pb-3 font-medium text-gray-600">Uptime</th>
              </tr>
            </thead>
            <tbody>
              {devices.map((d) => (
                <tr key={d.id} className="border-b border-gray-100 hover:bg-gray-50">
                  <td className="py-3 font-medium text-gray-900">{d.name}</td>
                  <td className="py-3 text-gray-600">{d.ip_address}</td>
                  <td className="py-3">
                    <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                      d.status === 'online' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'
                    }`}>
                      {d.status}
                    </span>
                  </td>
                  <td className="py-3 text-gray-600">{d.active_users}</td>
                  <td className="py-3 text-gray-600">{d.uptime || 'N/A'}</td>
                </tr>
              ))}
              {devices.length === 0 && (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-gray-500">
                    No devices registered
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Quick actions */}
      <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
        <h3 className="text-lg font-bold text-gray-900 mb-4">Quick Actions</h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <button className="bg-blue-600 text-white px-4 py-2 rounded-lg font-medium hover:bg-blue-700 transition-colors">
            Add Customer
          </button>
          <button className="bg-blue-600 text-white px-4 py-2 rounded-lg font-medium hover:bg-blue-700 transition-colors">
            Add Plan
          </button>
          <button className="bg-blue-600 text-white px-4 py-2 rounded-lg font-medium hover:bg-blue-700 transition-colors">
            Add Device
          </button>
        </div>
      </div>
    </div>
  );
}
