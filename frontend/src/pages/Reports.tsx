import { useState, useEffect } from 'react';
import { reportRevenue, reportByPlan, reportChurn, getStats } from '@/lib/api';
import { type Stats } from '@/lib/types';
import { BarChart2, PieChart, TrendingUp, FileText } from 'lucide-react';

export default function Reports() {
  const [stats, setStats] = useState<Stats>({
    totalCustomers: 0, activeSessions: 0, totalRevenue: 0, unpaidInvoices: 0,
  });
  const [revenue, setRevenue] = useState<any[]>([]);
  const [byPlan, setByPlan] = useState<any[]>([]);
  const [churn, setChurn] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const load = async () => {
      try {
        const [sRes, rRes, pRes, cRes] = await Promise.all([
          getStats(),
          reportRevenue({ startDate: '2026-01-01', endDate: '2026-12-31' }),
          reportByPlan(),
          reportChurn(),
        ]);
        setStats(sRes.data);
        setRevenue(rRes.data);
        setByPlan(pRes.data);
        setChurn(cRes.data);
      } catch (err) {
        console.error(err);
      } finally {
        setLoading(false);
      }
    };
    load();
  }, []);

  if (loading) {
    return <div className="p-8 flex items-center justify-center min-h-[400px]">Loading...</div>;
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-gray-900">Reports</h2>
        <p className="text-gray-600">Revenue, plan performance, and customer analytics</p>
      </div>

      {/* Key metrics */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600">Total Revenue</p>
              <p className="text-2xl font-bold text-gray-900">${stats.totalRevenue.toFixed(2)}</p>
            </div>
            <div className="w-10 h-10 rounded-lg bg-emerald-100 flex items-center justify-center">
              <FileText className="h-5 w-5 text-emerald-600" />
            </div>
          </div>
        </div>
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600">Unpaid Invoices</p>
              <p className="text-2xl font-bold text-gray-900">{stats.unpaidInvoices}</p>
            </div>
            <div className="w-10 h-10 rounded-lg bg-amber-100 flex items-center justify-center">
              <TrendingUp className="h-5 w-5 text-amber-600" />
            </div>
          </div>
        </div>
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600">Total Customers</p>
              <p className="text-2xl font-bold text-gray-900">{stats.totalCustomers}</p>
            </div>
            <div className="w-10 h-10 rounded-lg bg-blue-100 flex items-center justify-center">
              <BarChart2 className="h-5 w-5 text-blue-600" />
            </div>
          </div>
        </div>
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-sm font-medium text-gray-600">Active Sessions</p>
              <p className="text-2xl font-bold text-gray-900">{stats.activeSessions}</p>
            </div>
            <div className="w-10 h-10 rounded-lg bg-green-100 flex items-center justify-center">
              <PieChart className="h-5 w-5 text-green-600" />
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Revenue by day */}
        <div className="lg:col-span-2 bg-white rounded-xl shadow border border-gray-200 p-6">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Revenue Over Time</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-6 py-3 font-medium text-gray-600">Date</th>
                  <th className="px-6 py-3 font-medium text-gray-600">Invoices</th>
                  <th className="px-6 py-3 font-medium text-gray-600 text-right">Paid</th>
                  <th className="px-6 py-3 font-medium text-gray-600 text-right">Unpaid</th>
                  <th className="px-6 py-3 font-medium text-gray-600 text-right">Overdue</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {revenue.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-gray-500">No data</td>
                  </tr>
                ) : (
                  revenue.map((r) => (
                    <tr key={r.day} className="hover:bg-gray-50">
                      <td className="px-6 py-3 text-gray-600">{r.day}</td>
                      <td className="px-6 py-3 text-gray-600">{r.invoice_count}</td>
                      <td className="px-6 py-3 text-gray-600 text-right">${r.paid_revenue}</td>
                      <td className="px-6 py-3 text-gray-600 text-right">${r.unpaid_revenue}</td>
                      <td className="px-6 py-3 text-gray-600 text-right">${r.overdue_revenue}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* By plan */}
        <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Revenue by Plan</h3>
          <div className="space-y-3">
            {byPlan.length === 0 ? (
              <p className="text-gray-500 text-center py-4">No data</p>
            ) : (
              byPlan.map((p) => (
                <div key={p.id} className="flex items-center justify-between py-2 border-b border-gray-100">
                  <div>
                    <p className="text-sm font-medium text-gray-900">{p.plan_name}</p>
                    <p className="text-xs text-gray-500">{p.customer_count} customers</p>
                  </div>
                  <div className="text-right">
                    <p className="text-sm font-bold text-gray-900">${p.revenue}</p>
                    <p className="text-xs text-gray-500">{p.invoice_count} invoices</p>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Churn */}
        <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Customer Status</h3>
          <div className="space-y-3">
            {churn.length === 0 ? (
              <p className="text-gray-500 text-center py-4">No data</p>
            ) : (
              churn.map((c) => {
                const color = c.status === 'active' ? 'text-green-600' : c.status === 'suspended' ? 'text-red-600' : 'text-gray-600';
                return (
                  <div key={c.status} className="flex items-center justify-between py-2 border-b border-gray-100">
                    <span className="text-sm text-gray-600 capitalize">{c.status}</span>
                    <div className="text-right">
                      <p className="text-sm font-bold text-gray-900">{c.customer_count}</p>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
