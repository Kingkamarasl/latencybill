import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, RefreshCw, Search, Wifi, WifiOff } from 'lucide-react';
import {
  getRouterFirmwareInventory, listDevices, listRouterMaintenanceWindows,
  createRouterMaintenanceWindow, cancelRouterMaintenanceWindow, approveRouterMaintenanceWindow
} from '@/lib/api';
import type {
  Device, RouterFirmwareInventory, RouterFirmwareInventoryItem,
  RouterMaintenanceWindow, RouterMaintenanceTaskType
} from '@/lib/types';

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
  const [routerChoices, setRouterChoices] = useState<Device[]>([]);
  const [windows, setWindows] = useState<RouterMaintenanceWindow[]>([]);
  const [windowTitle, setWindowTitle] = useState('');
  const [windowStart, setWindowStart] = useState('');
  const [windowEnd, setWindowEnd] = useState('');
  const [windowNotes, setWindowNotes] = useState('');
  const [selectedRouterIds, setSelectedRouterIds] = useState<string[]>([]);
  const [plannedTaskType, setPlannedTaskType] = useState<RouterMaintenanceTaskType>('firmware_review');
  const [savingWindow, setSavingWindow] = useState(false);
  const [windowBusyId, setWindowBusyId] = useState<string | null>(null);
  const [windowError, setWindowError] = useState('');
  const [windowSuccess, setWindowSuccess] = useState('');

  useEffect(() => {
    listDevices().then((response) => setRouterChoices(response.data)).catch(() => setRouterChoices([]));
    loadMaintenanceWindows();
  }, []);

  async function loadMaintenanceWindows() {
    try {
      const response = await listRouterMaintenanceWindows();
      setWindows(response.data);
    } catch (err: any) {
      setWindowError(err.response?.data?.error || 'Could not load maintenance plans.');
    }
  }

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

  async function saveMaintenanceWindow(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setWindowError('');
    setWindowSuccess('');
    if (!windowTitle.trim() || !windowStart || !windowEnd || selectedRouterIds.length === 0) {
      setWindowError('Enter a title, maintenance window and at least one router.');
      return;
    }
    setSavingWindow(true);
    try {
      await createRouterMaintenanceWindow({
        title: windowTitle.trim(),
        notes: windowNotes.trim() || undefined,
        startsAt: new Date(windowStart).toISOString(),
        endsAt: new Date(windowEnd).toISOString(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
        tasks: selectedRouterIds.map((deviceId) => ({ deviceId, taskType: plannedTaskType }))
      });
      setWindowTitle('');
      setWindowNotes('');
      setSelectedRouterIds([]);
      setWindowStart('');
      setWindowEnd('');
      await loadMaintenanceWindows();
      setWindowSuccess('Maintenance window plan created. No router commands were executed.');
    } catch (err: any) {
      setWindowError(err.response?.data?.error || 'Could not create maintenance plan.');
    } finally {
      setSavingWindow(false);
    }
  }

  async function approveWindow(id: string) {
    if (!confirm('Approve this maintenance window? Approved tasks may execute automatically when the window starts.')) return;
    setWindowBusyId(id);
    setWindowError('');
    setWindowSuccess('');
    try {
      await approveRouterMaintenanceWindow(id);
      await loadMaintenanceWindows();
      setWindowSuccess('Administrator approval recorded. Tasks are eligible for scheduled execution when the maintenance scheduler and automation worker are running.');
    } catch (err: any) {
      setWindowError(err.response?.data?.error || 'Could not approve maintenance plan.');
    } finally {
      setWindowBusyId(null);
    }
  }

  async function cancelWindow(id: string) {
    if (!confirm('Cancel this maintenance plan? This will not change any router configuration.')) return;
    setWindowBusyId(id);
    setWindowError('');
    try {
      await cancelRouterMaintenanceWindow(id);
      await loadMaintenanceWindows();
    } catch (err: any) {
      setWindowError(err.response?.data?.error || 'Could not cancel maintenance plan.');
    } finally {
      setWindowBusyId(null);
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

      <section className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm space-y-4">
        <div>
          <h2 className="font-semibold text-gray-900">Maintenance window planner</h2>
          <p className="text-xs text-gray-500">Plan-only scheduling. Plans do not automatically run upgrades, backups or reboots.</p>
        </div>
        {windowError && <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{windowError}</div>}
        {windowSuccess && <div className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">{windowSuccess}</div>}
        <form onSubmit={saveMaintenanceWindow} className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <label className="text-sm text-gray-700">
            Window title
            <input value={windowTitle} onChange={(event) => setWindowTitle(event.target.value)} maxLength={120}
              placeholder="e.g. Core router firmware review" required
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>
          <label className="text-sm text-gray-700">
            Planned task for selected routers
            <select value={plannedTaskType} onChange={(event) => setPlannedTaskType(event.target.value as RouterMaintenanceTaskType)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2">
              <option value="firmware_review">Firmware review</option>
              <option value="routeros_upgrade">RouterOS upgrade</option>
              <option value="routerboard_upgrade">RouterBOOT firmware upgrade</option>
              <option value="reboot">Router reboot</option>
              <option value="config_backup">Configuration backup</option>
            </select>
          </label>
          <label className="text-sm text-gray-700">
            Starts (your local time)
            <input type="datetime-local" value={windowStart} onChange={(event) => setWindowStart(event.target.value)} required
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>
          <label className="text-sm text-gray-700">
            Ends (your local time)
            <input type="datetime-local" value={windowEnd} onChange={(event) => setWindowEnd(event.target.value)} required
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>
          <label className="text-sm text-gray-700 lg:col-span-2">
            Notes (optional)
            <textarea value={windowNotes} onChange={(event) => setWindowNotes(event.target.value)} maxLength={1000} rows={2}
              placeholder="Customer notice, maintenance purpose, rollback notes…" 
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>
          <div className="lg:col-span-2">
            <div className="mb-2 text-sm font-medium text-gray-700">Routers ({selectedRouterIds.length} selected)</div>
            {routerChoices.length === 0 ? (
              <p className="text-xs text-gray-500">No registered routers found.</p>
            ) : (
              <div className="grid max-h-44 grid-cols-1 gap-2 overflow-y-auto rounded-lg border border-gray-200 p-3 sm:grid-cols-2">
                {routerChoices.map((device) => (
                  <label key={device.id} className="flex items-center gap-2 text-sm text-gray-700">
                    <input type="checkbox" checked={selectedRouterIds.includes(device.id)}
                      onChange={(event) => setSelectedRouterIds((current) => event.target.checked
                        ? [...current, device.id] : current.filter((id) => id !== device.id))} />
                    <span>{device.name} <span className="text-xs text-gray-400">({device.ip_address})</span></span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <div className="lg:col-span-2 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-gray-500">Windows must be at least 5 minutes in the future and no longer than 24 hours.</p>
            <button type="submit" disabled={savingWindow || routerChoices.length === 0}
              className="rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-900 disabled:opacity-50">
              {savingWindow ? 'Saving plan…' : 'Create maintenance plan'}
            </button>
          </div>
        </form>

        <div className="border-t border-gray-200 pt-4">
          <h3 className="mb-3 text-sm font-semibold text-gray-900">Scheduled plans</h3>
          {windows.length === 0 ? <p className="text-sm text-gray-500">No maintenance windows planned yet.</p> : (
            <div className="space-y-2">
              {windows.map((window) => (
                <div key={window.id} className="rounded-lg border border-gray-200 p-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div>
                      <div className="font-medium text-gray-900">{window.title}</div>
                      <div className="text-xs text-gray-500">
                        {new Date(window.starts_at).toLocaleString()} – {new Date(window.ends_at).toLocaleString()} · {window.timezone}
                      </div>
                      <div className="mt-1 text-xs text-gray-600">
                        {window.tasks.map((task) => `${task.deviceName || task.deviceId}: ${task.taskType.replaceAll('_', ' ')}${task.executionStatus && task.executionStatus !== 'not_scheduled' ? ' [' + task.executionStatus.replaceAll('_', ' ') + ']' : ''}`).join(' · ')}
                      </div>
                      {window.notes && <div className="mt-1 text-xs text-gray-500">{window.notes}</div>}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`rounded-full px-2 py-1 text-xs ${window.status === 'planned' ? 'bg-blue-50 text-blue-700' : 'bg-gray-100 text-gray-600'}`}>{window.status}</span>
                      <span className={`rounded-full px-2 py-1 text-xs ${window.approval_status === 'approved' ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'}`}>{window.approval_status || 'pending approval'}</span>
                      {window.status === 'planned' && window.approval_status !== 'approved' && (
                        <button type="button" onClick={() => approveWindow(window.id)} disabled={windowBusyId === window.id}
                          className="text-xs text-blue-700 hover:underline disabled:opacity-50">Approve</button>
                      )}
                      {window.status === 'planned' && (
                        <button type="button" onClick={() => cancelWindow(window.id)} disabled={windowBusyId === window.id}
                          className="text-xs text-red-600 hover:underline disabled:opacity-50">Cancel</button>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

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
