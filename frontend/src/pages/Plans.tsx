import { useState, useEffect } from 'react';
import { listPlans, createPlan } from '@/lib/api';
import { type Plan } from '@/lib/types';
import { Plus, RefreshCw } from 'lucide-react';

export default function Plans() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [formData, setFormData] = useState({
    name: '', description: '', price: '0', currency: 'USD',
    billing_cycle: 'monthly', speed_download_kbps: '', speed_upload_kbps: '',
    data_limit_mb: '',
  });

  useEffect(() => {
    loadPlans();
  }, []);

  const loadPlans = async () => {
    try {
      const res = await listPlans();
      setPlans(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await createPlan({
        ...formData,
        price: parseFloat(formData.price) || 0,
        speed_download_kbps: formData.speed_download_kbps ? parseInt(formData.speed_download_kbps) : undefined,
        speed_upload_kbps: formData.speed_upload_kbps ? parseInt(formData.speed_upload_kbps) : undefined,
        data_limit_mb: formData.data_limit_mb ? parseInt(formData.data_limit_mb) : undefined,
      });
      setShowForm(false);
      setFormData({ name: '', description: '', price: '0', currency: 'USD', billing_cycle: 'monthly', speed_download_kbps: '', speed_upload_kbps: '', data_limit_mb: '' });
      loadPlans();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to create plan');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Plans & Packages</h2>
          <p className="text-gray-600">Tariff plans for your subscribers</p>
        </div>
        <button
          onClick={() => setShowForm(true)}
          className="bg-blue-600 text-white px-4 py-2 rounded-lg font-medium hover:bg-blue-700 flex items-center gap-2"
        >
          <Plus className="h-4 w-4" /> Add Plan
        </button>
      </div>

      {showForm && (
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Add Plan</h3>
          <form onSubmit={handleCreate} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="col-span-2">
              <label className="block text-sm font-medium text-gray-700 mb-1">Plan Name</label>
              <input
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                placeholder="Basic 5Mbps"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Description</label>
              <input
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Price</label>
              <div className="flex items-center">
                <span className="pl-3 text-gray-600">$</span>
                <input
                  type="number"
                  step="0.01"
                  className="w-full pl-1 pr-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                  value={formData.price}
                  onChange={(e) => setFormData({ ...formData, price: e.target.value })}
                />
              </div>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Currency</label>
              <select
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.currency}
                onChange={(e) => setFormData({ ...formData, currency: e.target.value })}
              >
                <option value="USD">USD</option>
                <option value="EUR">EUR</option>
                <option value="KES">KES</option>
                <option value="NGN">NGN</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Billing Cycle</label>
              <select
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.billing_cycle}
                onChange={(e) => setFormData({ ...formData, billing_cycle: e.target.value })}
              >
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Download Speed (kbps)</label>
              <input
                type="number"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.speed_download_kbps}
                onChange={(e) => setFormData({ ...formData, speed_download_kbps: e.target.value })}
                placeholder="5120"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Upload Speed (kbps)</label>
              <input
                type="number"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.speed_upload_kbps}
                onChange={(e) => setFormData({ ...formData, speed_upload_kbps: e.target.value })}
                placeholder="1024"
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Data Limit (MB)</label>
              <input
                type="number"
                className="w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500"
                value={formData.data_limit_mb}
                onChange={(e) => setFormData({ ...formData, data_limit_mb: e.target.value })}
                placeholder="Leave blank for unlimited"
              />
            </div>
            <div className="col-span-2 flex gap-2">
              <button
                type="submit"
                className="bg-blue-600 text-white px-6 py-2 rounded-lg font-medium hover:bg-blue-700"
              >
                Create Plan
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
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Plan Name</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Price</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Speed (Down/Up)</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Data Cap</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Cycle</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-gray-500">Loading...</td>
              </tr>
            ) : plans.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-gray-500">No plans defined</td>
              </tr>
            ) : (
              plans.map((p) => (
                <tr key={p.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 font-medium text-gray-900">{p.name}</td>
                  <td className="px-6 py-4 text-gray-600">${p.price} {p.currency}</td>
                  <td className="px-6 py-4 text-gray-600">
                    {(p.speed_download_kbps || 0) / 1000} Mbps / {(p.speed_upload_kbps || 0) / 1000} Mbps
                  </td>
                  <td className="px-6 py-4 text-gray-600">{p.data_limit_mb ? p.data_limit_mb + ' MB' : 'Unlimited'}</td>
                  <td className="px-6 py-4 text-gray-600">{p.billing_cycle}</td>
                  <td className="px-6 py-4">
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                      p.is_active ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'
                    }`}>
                      {p.is_active ? 'Active' : 'Inactive'}
                    </span>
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
