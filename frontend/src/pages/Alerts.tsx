import { useState, useEffect } from 'react';
import { listNetworkAlerts, acknowledgeAlert } from '@/lib/api';
import { type NetworkAlert } from '@/lib/types';
import { RefreshCw, Bell, Check, AlertTriangle } from 'lucide-react';

const severityColor = (severity: string) => {
  switch (severity) {
    case 'critical': return 'bg-red-100 text-red-700';
    case 'high': return 'bg-orange-100 text-orange-700';
    case 'medium': return 'bg-amber-100 text-amber-700';
    default: return 'bg-blue-100 text-blue-700';
  }
};

export default function Alerts() {
  const [alerts, setAlerts] = useState<NetworkAlert[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    loadAlerts();
  }, []);

  const loadAlerts = async () => {
    try {
      const res = await listNetworkAlerts({ acknowledged: 'false' });
      setAlerts(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleAcknowledge = async (id: string) => {
    try {
      await acknowledgeAlert(id);
      loadAlerts();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to acknowledge');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Network Alerts</h2>
          <p className="text-gray-600">Router and network monitoring alerts</p>
        </div>
        <button
          onClick={loadAlerts}
          className="bg-white text-gray-700 px-4 py-2 rounded-lg font-medium border border-gray-300 hover:bg-gray-50 flex items-center gap-2"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Alert Type</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Severity</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Message</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Device</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Created</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-gray-500">Loading...</td>
              </tr>
            ) : alerts.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-8 text-center text-gray-500">No active alerts</td>
              </tr>
            ) : (
              alerts.map((a) => (
                <tr key={a.id} className="hover:bg-gray-50">
                  <td className="px-6 py-4 font-medium text-gray-900">
                    <AlertTriangle className="h-4 w-4 mr-2 text-amber-500" />
                    {a.alert_type.replace(/_/g, ' ')}
                  </td>
                  <td className="px-6 py-4">
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${severityColor(a.severity)}`}>
                      {a.severity}
                    </span>
                  </td>
                  <td className="px-6 py-4 text-gray-600">{a.message}</td>
                  <td className="px-6 py-4 text-gray-600">{a.device_name || '—'}</td>
                  <td className="px-6 py-4 text-gray-600 text-sm">{new Date(a.created_at).toLocaleDateString()}</td>
                  <td className="px-6 py-4">
                    {!a.is_acknowledged ? (
                      <button
                        onClick={() => handleAcknowledge(a.id)}
                        className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-600 hover:bg-blue-100"
                      >
                        <Check className="h-3 w-3" /> Ack
                      </button>
                    ) : (
                      <span className="text-xs text-gray-400">Acknowledged</span>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
        <h4 className="font-bold text-blue-800 mb-2">Auto-Monitoring</h4>
        <p className="text-blue-700 text-sm">
          The health monitor script (<code className="font-mono text-xs">npm run health</code>) runs every minute
          and automatically creates alerts for offline routers, high CPU, and failed login spikes.
        </p>
      </div>
    </div>
  );
}
