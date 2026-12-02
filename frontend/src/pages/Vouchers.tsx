import { useState, useEffect } from 'react';
import { listVouchers, generateVouchers, redeemVoucher } from '@/lib/api';
import { type Voucher } from '@/lib/types';
import { Plus, RefreshCw, Phone, CheckCircle } from 'lucide-react';

export default function Vouchers() {
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({
    count: '10', planId: '', amountPaid: '', currency: 'USD', expiresInDays: '', batchId: '',
  });

  useEffect(() => {
    loadVouchers();
  }, []);

  const loadVouchers = async () => {
    try {
      const res = await listVouchers();
      setVouchers(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await generateVouchers({
        count: parseInt(formData.count) || 1,
        planId: formData.planId,
        amountPaid: formData.amountPaid ? parseFloat(formData.amountPaid) : undefined,
        currency: formData.currency,
        expiresInDays: formData.expiresInDays ? parseInt(formData.expiresInDays) : undefined,
        batchId: formData.batchId || undefined,
      });
      setShowForm(false);
      setFormData({ count: '10', planId: '', amountPaid: '', currency: 'USD', expiresInDays: '', batchId: '' });
      loadVouchers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to generate vouchers');
    }
  };

  const handleRedeem = async (code: string) => {
    try {
      await redeemVoucher(code);
      loadVouchers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to redeem');
    }
  };

  const statusColor = (status: string) => {
    switch (status) {
      case 'redeemed': return 'bg-green-100 text-green-700';
      case 'expired': return 'bg-red-100 text-red-700';
      default: return 'bg-gray-100 text-gray-600';
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Vouchers</h2>
          <p className="text-gray-600">Prepaid access codes for subscribers</p>
        </div>
        <button
          onClick={() => setShowForm(true)}
          className="bg-blue-600 text-white px-4 py-2 rounded-lg font-medium hover:bg-blue-700 flex items-center gap-2"
        >
          <Plus className="h-4 w-4" /> Generate Batch
        </button>
      </div>

      {showForm && (
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Generate Vouchers</h3>
          <form onSubmit={handleGenerate} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Count</label>
              <input
                type="number"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.count}
                onChange={(e) => setFormData({ ...formData, count: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Plan ID</label>
              <input
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.planId}
                onChange={(e) => setFormData({ ...formData, planId: e.target.value })}
                placeholder="Plan UUID"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Amount Paid</label>
              <input
                type="number"
                step="0.01"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.amountPaid}
                onChange={(e) => setFormData({ ...formData, amountPaid: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Currency</label>
              <input
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.currency}
                onChange={(e) => setFormData({ ...formData, currency: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Expires In (Days)</label>
              <input
                type="number"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.expiresInDays}
                onChange={(e) => setFormData({ ...formData, expiresInDays: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Batch ID</label>
              <input
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.batchId}
                onChange={(e) => setFormData({ ...formData, batchId: e.target.value })}
                placeholder="batch_january"
              />
            </div>
            <div className="col-span-2 flex gap-2">
              <button
                type="submit"
                className="bg-blue-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-blue-700"
              >
                Generate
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

      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Code</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Plan</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Amount</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Status</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Redeemed By</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-gray-500">Loading...</td>
              </tr>
            ) : vouchers.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-gray-500">No vouchers</td>
              </tr>
            ) : (
              vouchers.map((v) => (
                <tr key={v.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 font-medium text-gray-900 font-mono text-sm">{v.code}</td>
                  <td className="px-6 py-4 text-gray-600">{v.plan_name || '—'}</td>
                  <td className="px-6 py-4 text-gray-600">${v.amount_paid.toFixed(2)} {v.currency}</td>
                  <td className="px-6 py-4">
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${statusColor(v.status)}`}>
                      {v.status}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-gray-600">{v.redeemed_by_username || '—'}</td>
                  <td className="px-6 py-4">
                    {v.status === 'unused' ? (
                      <button
                        onClick={() => handleRedeem(v.code)}
                        className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-600 hover:bg-blue-100"
                      >
                        <CheckCircle className="h-3 w-3" /> Redeem
                      </button>
                    ) : (
                      <span className="text-xs text-gray-400">Used</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
        <h4 className="font-bold text-blue-800 mb-2">Customer Portal</h4>
        <p className="text-blue-700 text-sm">
          Customers can redeem vouchers in the self-service portal to activate their accounts instantly.
        </p>
      </div>
    </div>
  );
}
