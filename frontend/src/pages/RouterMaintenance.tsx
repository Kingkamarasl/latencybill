import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, RefreshCw, Search, Wifi, WifiOff } from 'lucide-react';
import { getRouterFirmwareInventory } from '@/lib/api';
import type { RouterFirmwareInventory, RouterFirmwareInventoryItem } from '@/lib/types';

function csvCell(value: unknown): string {
  const text = value == null ? '' : String(value);
  return '"' + text.replace(/"/g, '""') + '"';
}

function exportInventory(inventory: RouterFirmwareInventory) {
  const headers = ['Router', 'IP address', 'Model', 'Reachable', 'Installed version', 'Latest version', 'Channel', 'Architecture', 'Board', 'RouterBOOT current', 'RouterBOOT upgrade', 'RouterBOOT update available', 'Update available', 'Status', 'Error', 'Checked at'];
  const rows = inventory.devices.map((item) => [
    item.name, item.ipAddress, item.model, item.reachable ? 'yes' : 'no',
    item.installedVersion, item.latestVersion, item.channel, item.architecture, item.boardName,
    item.routerboardCurrentFirmware, item.routerboardUpgradeFirmware,
    item.routerboardFirmwareUpdateAvailable == null ? 'unknown' : item.routerboardFirmwareUpdateAvailable ? 'yes' : 'no',
    item.updateAvailable === null || item.updateAvailable === undefined ? 'unknown' : item.updateAvailable ? 'yes' : 'no',
    item.status, item.error || item.message, item.checkedAt
  ]);
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `router-firmware-inventory-${new Date(inventory.checkedAt).toISOString().slice(0, 10)}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

function updateLabel(item: RouterFirmwareInventoryItem): string {
  if (!item.reachable) return 'Unreachable';
  if (item.updateAvailable === true) return 'Update available';
  if (item.updateAvailable === false) return 'Up to date';
  return 'Needs review';
}

export default function RouterMaintenance() {
  const [inventory, setInventory] = useState<RouterFirmwareInventory | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'updates' | 'current' | 'unreachable' | 'review'>('all');

  async function refreshInventory() {
    setLoading(true);
    setError('');
    try {
      const response = await getRouterFirmwareInventory();
      setInventory(response.data);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not load router firmware inventory.');
    } finally {
      setLoading(false);
    }
  }

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (inventory?.devices || []).filter((item) => {
      const matchesQuery = !needle || [item.name, item.ipAddress, item.model, item.installedVersion, item.latestVersion]
        .some((value) => String(value || '').toLowerCase().includes(needle));
      const matchesFilter = filter === 'all' ||
        (filter === 'updates' && item.reachable && item.updateAvailable === true) ||
        (filter === 'current' && item.reachable && item.updateAvailable === false) ||
        (filter === 'unreachable' && !item.reachable) ||
        (filter === 'review' && item.reachable && item.updateAvailable == null);
      return matchesQuery && matchesFilter;
    });
  }, [inventory, query, filter]);

  const devices = inventory?.devices || [];
  const updates = devices.filter((item) => item.reachable && item.updateAvailable === true).length;
  const current = devices.filter((item) => item.reachable && item.updateAvailable === false).length;
  const unreachable = devices.filter((item) => !item.reachable).length;
  const review = devices.filter((item) => item.reachable && item.updateAvailable == null).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Router maintenance</h1>
          <p className="text-sm text-gray-600">Firmware inventory and update readiness across your MikroTik fleet.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={refreshInventory} disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            {loading ? 'Checking routers…' : 'Refresh inventory'}
          </button>
          <button onClick={() => inventory && exportInventory(inventory)} disabled={!inventory || devices.length === 0}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            <Download className="h-4 w-4" /> Export CSV
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">
        This page only reads router firmware information. It does not install updates, change update channels or reboot devices.
        Each refresh checks up to three routers at a time to avoid overwhelming the fleet.
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</div>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Summary label="Routers scanned" value={inventory ? inventory.scanned : '—'} />
        <Summary label="Updates available" value={inventory ? updates : '—'} tone="amber" />
        <Summary label="Up to date" value={inventory ? current : '—'} tone="green" />
        <Summary label="Unreachable" value={inventory ? unreachable : '—'} tone="red" />
        <Summary label="Needs review" value={inventory ? review : '—'} />
      </div>

      <div className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex flex-col gap-3 border-b border-gray-200 p-4 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="font-semibold text-gray-900">Firmware inventory</h2>
            <p className="text-xs text-gray-500">
              {inventory ? `Last checked ${new Date(inventory.checkedAt).toLocaleString()}` : 'Refresh to check registered routers'}
            </p>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row">
            <div className="relative">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
              <input value={query} onChange={(event) => setQuery(event.target.value)}
                placeholder="Search router or version"
                className="w-full rounded-lg border border-gray-300 py-2 pl-9 pr-3 text-sm sm:w-56" />
            </div>
            <select value={filter} onChange={(event) => setFilter(event.target.value as typeof filter)}
              className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
              <option value="all">All routers</option>
              <option value="updates">Updates available</option>
              <option value="current">Up to date</option>
              <option value="unreachable">Unreachable</option>
              <option value="review">Needs review</option>
            </select>
          </div>
        </div>

        {!inventory && !loading ? (
          <div className="p-10 text-center">
            <Wifi className="mx-auto mb-3 h-8 w-8 text-gray-400" />
            <p className="font-medium text-gray-700">No inventory report yet</p>
            <p className="mt-1 text-sm text-gray-500">Select “Refresh inventory” to check firmware status across your routers.</p>
          </div>
        ) : loading && !inventory ? (
          <div className="p-10 text-center text-sm text-gray-500">Connecting to routers and collecting firmware information…</div>
        ) : filtered.length === 0 ? (
          <div className="p-8 text-center text-sm text-gray-500">No routers match this search or filter.</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[850px] text-left text-sm">
              <thead className="bg-gray-50 text-xs uppercase text-gray-500">
                <tr>
                  <th className="px-4 py-3">Router</th>
                  <th className="px-4 py-3">Installed</th>
                  <th className="px-4 py-3">Latest</th>
                  <th className="px-4 py-3">Channel</th>
                  <th className="px-4 py-3">RouterBOOT</th>
                  <th className="px-4 py-3">Update status</th>
                  <th className="px-4 py-3">Checked</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {filtered.map((item) => (
                  <tr key={item.deviceId} className="hover:bg-gray-50">
                    <td className="px-4 py-3">
                      <div className="font-medium text-gray-900">{item.name}</div>
                      <div className="text-xs text-gray-500">{item.ipAddress}{item.boardName || item.model ? ` · ${item.boardName || item.model}` : ''}{item.architecture ? ` · ${item.architecture}` : ''}{item.wireguard ? ' · WireGuard' : ''}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-gray-700">{item.installedVersion || '—'}</td>
                    <td className="px-4 py-3 font-mono text-xs text-gray-700">{item.latestVersion || '—'}</td>
                    <td className="px-4 py-3 text-gray-600">{item.channel || 'Unknown'}</td>
                    <td className="px-4 py-3 text-xs text-gray-600">
                      {item.routerboardCurrentFirmware || '—'}
                      {item.routerboardUpgradeFirmware && <div className={item.routerboardFirmwareUpdateAvailable ? 'text-amber-700' : 'text-gray-400'}>Target {item.routerboardUpgradeFirmware}{item.routerboardFirmwareUpdateAvailable ? ' · update available' : ''}</div>}
                    </td>
                    <td className="px-4 py-3">
                      <Status item={item} />
                      {item.error && <div className="mt-1 max-w-xs text-xs text-red-600">{item.error}</div>}
                      {item.partial && <div className="mt-1 text-xs text-amber-700">Some firmware fields unavailable</div>}
                    </td>
                    <td className="px-4 py-3 text-xs text-gray-500">{new Date(item.checkedAt).toLocaleTimeString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {inventory?.truncated && (
          <div className="border-t border-amber-200 bg-amber-50 p-3 text-xs text-amber-800">
            Showing the first {inventory.scanned} of {inventory.total} routers. Contact support before attempting a fleet-wide maintenance run.
          </div>
        )}
      </div>
    </div>
  );
}

function Summary({ label, value, tone = 'gray' }: { label: string; value: string | number; tone?: 'gray' | 'amber' | 'green' | 'red' }) {
  const tones = {
    gray: 'text-gray-900',
    amber: 'text-amber-700',
    green: 'text-green-700',
    red: 'text-red-700'
  };
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <div className="text-xs text-gray-500">{label}</div>
      <div className={`mt-1 text-2xl font-bold ${tones[tone]}`}>{value}</div>
    </div>
  );
}

function Status({ item }: { item: RouterFirmwareInventoryItem }) {
  if (!item.reachable) return <span className="inline-flex items-center gap-1 rounded-full bg-red-50 px-2 py-1 text-xs font-medium text-red-700"><WifiOff className="h-3 w-3" /> Unreachable</span>;
  if (item.updateAvailable === true) return <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-1 text-xs font-medium text-amber-800"><AlertTriangle className="h-3 w-3" /> Update available</span>;
  if (item.updateAvailable === false) return <span className="inline-flex items-center gap-1 rounded-full bg-green-50 px-2 py-1 text-xs font-medium text-green-700"><CheckCircle2 className="h-3 w-3" /> Up to date</span>;
  return <span className="inline-flex items-center gap-1 rounded-full bg-gray-100 px-2 py-1 text-xs font-medium text-gray-700">Needs review</span>;
}
