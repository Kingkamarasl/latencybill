/**
 * BandwidthCharts.tsx
 * -------------------
 * Visualizes per-device and per-customer bandwidth usage over time
 * using Recharts. Data comes from /api/bandwidth/snapshots.
 */

import { useEffect, useState } from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
  BarChart,
  Bar,
} from 'recharts';
import { listBandwidthSnapshots } from '@/lib/api';
import { type BandwidthSnapshot } from '@/lib/types';

const formatBytes = (bytes: number) => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

interface BandwidthChartsProps {
  deviceId?: string;
  customerId?: string;
  startDate?: string;
  endDate?: string;
}

export default function BandwidthCharts({
  deviceId,
  customerId,
  startDate,
  endDate,
}: BandwidthChartsProps) {
  const [snapshots, setSnapshots] = useState<BandwidthSnapshot[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      try {
        setLoading(true);
        const params: Record<string, string> = {};
        if (deviceId) params.deviceId = deviceId;
        if (customerId) params.customerId = customerId;
        if (startDate) params.startDate = startDate;
        if (endDate) params.endDate = endDate;
        params.limit = '500';
        const res = await listBandwidthSnapshots(params);
        setSnapshots(res.data);
      } catch (err: any) {
        setError(err.response?.data?.error || 'Failed to load bandwidth data');
      } finally {
        setLoading(false);
      }
    };
    load();
  }, [deviceId, customerId, startDate, endDate]);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-700">
        {error}
      </div>
    );
  }

  if (snapshots.length === 0) {
    return (
      <div className="p-6 rounded-lg bg-gray-50 border border-gray-200 text-center text-gray-500">
        <p className="font-medium">No bandwidth data available</p>
        <p className="text-sm mt-1">
          Snapshots are recorded via <code className="font-mono text-xs">POST /api/bandwidth/snapshot</code>
          or by the health monitor cron.
        </p>
      </div>
    );
  }

  // Aggregate by date for display
  const byDate = snapshots.reduce((acc: Record<string, { input: number; output: number }>, s) => {
    const date = s.recorded_at.split('T')[0];
    if (!acc[date]) acc[date] = { input: 0, output: 0 };
    acc[date].input += s.input_bytes;
    acc[date].output += s.output_bytes;
    return acc;
  }, {});

  const dates = Object.keys(byDate).sort();
  const inputData = dates.map((d) => ({ name: d, input: byDate[d].input / 1048576 })); // MB
  const outputData = dates.map((d) => ({ name: d, output: byDate[d].output / 1048576 })); // MB

  const totalInput = snapshots.reduce((sum, s) => sum + s.input_bytes, 0);
  const totalOutput = snapshots.reduce((sum, s) => sum + s.output_bytes, 0);

  return (
    <div className="space-y-6">
      {/* Summary cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <p className="text-sm font-medium text-gray-600">Total Input</p>
          <p className="text-2xl font-bold text-gray-900">{formatBytes(totalInput)}</p>
        </div>
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <p className="text-sm font-medium text-gray-600">Total Output</p>
          <p className="text-2xl font-bold text-gray-900">{formatBytes(totalOutput)}</p>
        </div>
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <p className="text-sm font-medium text-gray-600">Total Transfer</p>
          <p className="text-2xl font-bold text-gray-900">
            {formatBytes(totalInput + totalOutput)}
          </p>
        </div>
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <p className="text-sm font-medium text-gray-600">Snapshots</p>
          <p className="text-2xl font-bold text-gray-900">{snapshots.length}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Line chart: Input vs Output over time */}
        <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Bandwidth Over Time</h3>
          <ResponsiveContainer width="100%" height={300}>
            <LineChart data={inputData}>
              <CartesianGrid strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="name" />
              <YAxis label={{ value: 'MB', angle: -90, position: 'insideLeft' }} />
              <Tooltip
                formatter={(value: any) => `${(Number(value ?? 0)).toFixed(2)} MB`}
                labelFormatter={(label: any) => String(label)}
              />
              <Legend />
              <Line
                type="monotone"
                dataKey="input"
                stroke="#3b82f6"
                strokeWidth={2}
                dot={false}
                name="Input"
              />
              <Line
                type="monotone"
                dataKey="output"
                stroke="#10b981"
                strokeWidth={2}
                dot={false}
                name="Output"
              />
            </LineChart>
          </ResponsiveContainer>
        </div>

        {/* Bar chart: Top devices/customers by usage */}
        <div className="bg-white rounded-xl shadow border border-gray-200 p-6">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Usage by Date</h3>
          <ResponsiveContainer width="100%" height={300}>
            <BarChart data={dates.slice(-14).map((d) => ({ name: d, ...byDate[d] }))}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis dataKey="name" />
              <YAxis />
              <Tooltip
                formatter={(value: any) => `${(Number(value ?? 0) / 1048576).toFixed(2)} MB`}
                labelFormatter={(label: any) => String(label)}
              />
              <Bar dataKey="input" fill="#3b82f6" radius={[4, 4, 0, 0]} />
              <Bar dataKey="output" fill="#10b981" radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Recent snapshots table */}
      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-hidden">
        <table className="w-full text-left">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Time</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Device</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Customer</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm right">Input</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm right">Output</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {snapshots.slice(0, 20).map((s) => (
              <tr key={s.id} className="hover:bg-gray-50">
                <td className="px-6 py-4 text-gray-600 text-sm font-mono">
                  {new Date(s.recorded_at).toLocaleString()}
                </td>
                <td className="px-6 py-4 text-gray-600">{s.device_id || '—'}</td>
                <td className="px-6 py-4 text-gray-600">{s.customer_id || '—'}</td>
                <td className="px-6 py-4 text-gray-900 text-sm font-mono right">
                  {formatBytes(s.input_bytes)}
                </td>
                <td className="px-6 py-4 text-gray-900 text-sm font-mono right">
                  {formatBytes(s.output_bytes)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {snapshots.length > 20 && (
          <div className="px-6 py-3 text-center text-gray-500 text-sm">
            Showing 20 of {snapshots.length} snapshots
          </div>
        )}
      </div>
    </div>
  );
}
