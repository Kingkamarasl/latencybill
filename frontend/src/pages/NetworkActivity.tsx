import { useEffect, useMemo, useState } from 'react';
import {
  getNetworkTelemetryStatus, listNetworkFlows, listDevices, listCustomers, getTrafficFlowSetup, getAuth,
} from '@/lib/api';
import type {
  Device, Customer, NetworkFlowRecord, NetworkTelemetryStatus,
} from '@/lib/types';

function localDateTimeValue(date: Date) {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 16);
}

function formatBytes(value: number | string) {
  const bytes = Number(value) || 0;
  if (bytes < 1024) return bytes + ' B';
  const units = ['KB', 'MB', 'GB', 'TB'];
  let amount = bytes / 1024;
  let unit = 0;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit++;
  }
  return amount.toFixed(2) + ' ' + units[unit];
}

function protocolName(protocol: number) {
  if (protocol === 6) return 'TCP';
  if (protocol === 17) return 'UDP';
  if (protocol === 1) return 'ICMP';
  if (protocol === 58) return 'ICMPv6';
  return 'IP ' + protocol;
}

export default function NetworkActivity() {
  const [status, setStatus] = useState<NetworkTelemetryStatus | null>(null);
  const [devices, setDevices] = useState<Device[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [flows, setFlows] = useState<NetworkFlowRecord[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [customerId, setCustomerId] = useState('');
  const [from, setFrom] = useState(() => localDateTimeValue(new Date(Date.now() - 24 * 60 * 60 * 1000)));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [statusError, setStatusError] = useState('');
  const canAdmin = getAuth()?.user.role === 'admin';
  const [setupBusy, setSetupBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    Promise.all([listDevices(), listCustomers()])
      .then(([routerList, customerList]) => {
        if (!active) return;
        setDevices(routerList.data);
        setCustomers(customerList.data);
        setStatusError('');
      })
      .catch((err) => {
        if (active) setStatusError(err.response?.data?.error || 'Could not load network filter options');
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    getNetworkTelemetryStatus()
      .then((response) => { if (active) { setStatus(response.data); setStatusError(''); } })
      .catch((err) => {
        if (active) setStatusError(err.response?.data?.error || 'Could not load network telemetry settings');
      });
    return () => { active = false; };
  }, [refreshKey]);

  useEffect(() => {
    const timer = window.setInterval(() => setRefreshKey((value) => value + 1), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const parsedFrom = new Date(from);
    if (Number.isNaN(parsedFrom.getTime())) {
      setFlows([]);
      setError('Choose a valid start date and time.');
      setLoading(false);
      return () => { active = false; };
    }
    const fromIso = parsedFrom.toISOString();
    listNetworkFlows({
      from: fromIso,
      deviceId: deviceId || undefined,
      customerId: customerId || undefined,
      limit: 500,
    })
      .then((response) => { if (active) setFlows(response.data.flows || []); })
      .catch((err) => {
        if (active) {
          setFlows([]);
          setError(err.response?.data?.error || 'Could not load network flows');
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [from, deviceId, customerId, refreshKey]);

  const totals = useMemo(() => ({
    bytes: flows.reduce((sum, flow) => sum + (Number(flow.bytes) || 0), 0),
    packets: flows.reduce((sum, flow) => sum + (Number(flow.packets) || 0), 0),
    attributed: flows.filter((flow) => !!flow.customer_id).length,
  }), [flows]);

  const copyRouterSetup = async () => {
    if (!deviceId) {
      setNotice('Select a router first.');
      return;
    }
    setSetupBusy(true);
    setNotice('');
    try {
      const response = await getTrafficFlowSetup(deviceId);
      await navigator.clipboard.writeText(response.data.script);
      setNotice('RouterOS setup commands copied. Review them before applying on the router.');
    } catch (err: any) {
      setNotice(err.response?.data?.error || 'Could not generate setup commands.');
    } finally {
      setSetupBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Network Activity</h1>
          <p className="mt-1 text-sm text-gray-600">
            Flow-level traffic metadata from registered MikroTik routers. This is not a browsing-history or packet-inspection tool.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-500">Auto-refresh: 30 seconds</span>
          <button type="button" onClick={() => setRefreshKey((value) => value + 1)} className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50">Refresh now</button>
          <span className={status?.listening ? 'rounded-full bg-green-100 px-3 py-1 text-xs font-semibold text-green-700' : 'rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold text-gray-600'}>
            {status?.listening ? 'Collector listening' : status?.enabled ? 'Collector unavailable' : 'Collector disabled'}
          </span>
        </div>
      </div>

      {statusError && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{statusError}</div>}
      {status && !status.enabled && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <strong>Telemetry collection is disabled.</strong> Set NETFLOW_ENABLED=true, NETFLOW_PORT=2055 and NETFLOW_ADVERTISED_HOST to a reachable collector IPv4 address, then restart the API service.
        </div>
      )}
      {status?.enabled && !status.advertisedHostConfigured && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          Set NETFLOW_ADVERTISED_HOST to the collector's reachable IPv4 address to generate router setup commands.
        </div>
      )}

      {status?.stats && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <div className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="text-xs text-gray-500">Datagrams received</div>
            <div className="mt-1 text-xl font-semibold text-gray-900">{status.stats.receivedDatagrams.toLocaleString()}</div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="text-xs text-gray-500">Flows stored</div>
            <div className="mt-1 text-xl font-semibold text-gray-900">{status.stats.storedFlows.toLocaleString()}</div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="text-xs text-gray-500">Unknown exporters</div>
            <div className="mt-1 text-xl font-semibold text-gray-900">{status.stats.unknownExporters.toLocaleString()}</div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="text-xs text-gray-500">Malformed packets</div>
            <div className="mt-1 text-xl font-semibold text-gray-900">{status.stats.malformedDatagrams.toLocaleString()}</div>
          </div>
          <div className="rounded-xl border border-gray-200 bg-white p-4">
            <div className="text-xs text-gray-500">Queue drops</div>
            <div className="mt-1 text-xl font-semibold text-gray-900">{status.stats.queueDrops.toLocaleString()}</div>
          </div>
        </div>
      )}

      <div className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-semibold text-gray-900">Traffic filters</h2>
          {canAdmin && (
            <button
              type="button"
              onClick={copyRouterSetup}
              disabled={!deviceId || setupBusy || !status?.enabled || !status?.advertisedHostConfigured}
              className="rounded-md bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {setupBusy ? 'Preparing…' : 'Copy selected router setup'}
            </button>
          )}
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="block text-sm font-medium text-gray-700">
            Router
            <select value={deviceId} onChange={(event) => setDeviceId(event.target.value)} className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2">
              <option value="">All routers</option>
              {devices.map((device) => <option key={device.id} value={device.id}>{device.name} ({device.ip_address})</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium text-gray-700">
            Subscriber
            <select value={customerId} onChange={(event) => setCustomerId(event.target.value)} className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2">
              <option value="">All subscribers</option>
              {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.username}</option>)}
            </select>
          </label>
          <label className="block text-sm font-medium text-gray-700">
            From
            <input type="datetime-local" value={from} onChange={(event) => setFrom(event.target.value)} className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2" />
          </label>
        </div>
        {notice && <p className="mt-3 text-sm text-blue-700">{notice}</p>}
        <p className="mt-3 text-xs text-gray-500">Queries are limited to the most recent 30 days and return up to 500 flow records.</p>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-gray-200 bg-white p-4">
          <div className="text-xs text-gray-500">Bytes in returned flows</div>
          <div className="mt-1 text-xl font-semibold text-gray-900">{formatBytes(totals.bytes)}</div>
        </div>
        <div className="rounded-xl border border-gray-200 bg-white p-4">
          <div className="text-xs text-gray-500">Packets in returned flows</div>
          <div className="mt-1 text-xl font-semibold text-gray-900">{totals.packets.toLocaleString()}</div>
        </div>
        <div className="rounded-xl border border-gray-200 bg-white p-4">
          <div className="text-xs text-gray-500">Flows attributed to subscribers</div>
          <div className="mt-1 text-xl font-semibold text-gray-900">{totals.attributed.toLocaleString()} / {flows.length.toLocaleString()}</div>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <div className="flex items-center justify-between border-b border-gray-200 px-5 py-4">
          <h2 className="font-semibold text-gray-900">Recent flow records</h2>
          <span className="text-xs text-gray-500">{loading ? 'Loading…' : flows.length + ' records'}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-sm">
            <thead className="bg-gray-50 text-left text-xs font-semibold uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-3">Subscriber</th>
                <th className="px-4 py-3">Router</th>
                <th className="px-4 py-3">Flow</th>
                <th className="px-4 py-3">Protocol</th>
                <th className="px-4 py-3 text-right">Bytes</th>
                <th className="px-4 py-3 text-right">Packets</th>
                <th className="px-4 py-3">Received</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {flows.map((flow) => (
                <tr key={flow.id} className="hover:bg-gray-50">
                  <td className="whitespace-nowrap px-4 py-3">
                    {flow.customer_name || <span className="text-gray-400">Unattributed</span>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-gray-600">{flow.device_name}</td>
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-gray-700">
                    {flow.src_ip}:{flow.src_port} <span className="text-gray-400">→</span> {flow.dst_ip}:{flow.dst_port}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">{protocolName(flow.protocol)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{formatBytes(flow.bytes)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right tabular-nums">{Number(flow.packets).toLocaleString()}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-gray-500">{new Date(flow.received_at).toLocaleString()}</td>
                </tr>
              ))}
              {!loading && flows.length === 0 && (
                <tr><td colSpan={7} className="px-4 py-10 text-center text-gray-500">No flow records found for these filters. Confirm the collector is enabled and the router is exporting to it.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="rounded-lg border border-blue-100 bg-blue-50 p-4 text-sm text-blue-900">
        <strong>Visibility limits:</strong> Flow records show IP addresses, ports, protocols, byte/packet counts and timing. They do not contain packet payloads or prove which website or application a subscriber used. Hardware-offloaded traffic may not be exported by RouterOS. Domain-level monitoring requires a separate DNS telemetry integration.
      </div>
    </div>
  );
}
