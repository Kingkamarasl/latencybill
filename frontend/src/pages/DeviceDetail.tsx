import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  getDeviceDetail, getDeviceDiscovery, runDeviceAction,
  getConfigSection, mutateConfigSection,
  listBackups, takeBackup, getBackup, diffBackups, restoreBackup,
  listRevertJobs, confirmRevertJob, revertNow, listTerminalSessions,
  listRouterOperations,
} from '@/lib/api';
import {
  type DeviceDetail, type DeviceDiscovery, type RouterRecord, type DiscoverySource,
  type ConfigBackupMeta, type ConfigDiff, type RevertJob, type TerminalSession, type RouterOperation,
} from '@/lib/types';
import TerminalModal from '@/components/TerminalModal';
import { ArrowLeft, RefreshCw, Terminal as TerminalIcon } from 'lucide-react';

// Mirrors the backend CONFIG_SECTIONS whitelist in lib/routeros-service.js
const SECTIONS: Record<string, {
  label: string; columns: string[];
  addKeys?: string[]; setKeys?: string[]; canRemove?: boolean; risky?: boolean;
}> = {
  interfaces: { label: 'Interfaces', columns: ['.id', 'name', 'type', 'disabled', 'comment'], setKeys: ['disabled', 'comment', 'mtu'] },
  addresses: { label: 'IP Addresses', columns: ['.id', 'address', 'interface', 'comment', 'disabled'], addKeys: ['address', 'interface', 'comment'], setKeys: ['address', 'interface', 'comment', 'disabled'], canRemove: true, risky: true },
  firewall: { label: 'Firewall Filter', columns: ['.id', 'chain', 'action', 'src-address', 'dst-address', 'dst-port', 'protocol', 'comment'], addKeys: ['chain', 'action', 'src-address', 'dst-address', 'dst-port', 'protocol', 'in-interface', 'out-interface', 'connection-state', 'comment', 'place', 'disabled'], setKeys: ['action', 'src-address', 'dst-address', 'dst-port', 'protocol', 'comment', 'disabled', 'place'], canRemove: true, risky: true },
  queues: { label: 'Simple Queues', columns: ['.id', 'name', 'target', 'max-limit', 'disabled'], addKeys: ['name', 'target', 'max-limit', 'dst', 'comment'], setKeys: ['name', 'target', 'max-limit', 'dst', 'comment', 'disabled'], canRemove: true },
  dhcp: { label: 'DHCP Leases', columns: ['.id', 'address', 'mac-address', 'active-address', 'status', 'comment'], addKeys: ['address', 'mac-address', 'comment', 'server', 'disabled'], setKeys: ['address', 'comment', 'disabled'], canRemove: true },
  wireguard: { label: 'WireGuard', columns: ['.id', 'name', 'listen-port', 'public-key', 'comment'], setKeys: ['comment', 'disabled', 'listen-port'] },
  wireguardPeers: { label: 'WG Peers', columns: ['.id', 'public-key', 'allowed-address', 'endpoint-address', 'endpoint-port', 'persistent-keepalive', 'comment'], addKeys: ['interface', 'public-key', 'allowed-address', 'endpoint-address', 'endpoint-port', 'persistent-keepalive', 'comment'], setKeys: ['allowed-address', 'endpoint-address', 'endpoint-port', 'persistent-keepalive', 'comment', 'disabled'], canRemove: true, risky: true },
  capsmanConfigs: { label: 'CAPsMAN Configs', columns: ['.id', 'name', 'ssid', 'channel', 'country'], setKeys: ['ssid', 'channel', 'country', 'tx-power', 'comment'] },
  hotspotServers: { label: 'Hotspot Servers', columns: ['.id', 'name', 'interface', 'profile', 'address-pool', 'disabled'], setKeys: ['name', 'interface', 'profile', 'address-pool', 'idle-timeout', 'keepalive-timeout', 'login-timeout', 'disabled'], risky: true },
  hotspotProfiles: { label: 'Captive Portal Profiles', columns: ['.id', 'name', 'dns-name', 'hotspot-address', 'html-directory', 'login-by', 'use-radius', 'radius-accounting'], setKeys: ['name', 'dns-name', 'hotspot-address', 'html-directory', 'html-directory-override', 'login-by', 'http-cookie-lifetime', 'use-radius', 'radius-accounting', 'radius-interim-update', 'rate-limit', 'split-user-domain', 'trial-uptime-limit', 'trial-uptime-reset', 'trial-user-profile'], risky: true },
};

type RecoveryVerification = {
  status: 'checking' | 'online' | 'not_verified';
  attempts: number;
  version: string | null;
  uptime: string | null;
  message: string;
};


type Tab = 'overview' | 'discovered' | 'manage' | 'backups' | 'terminal';

function RecordTable({ records, columns, empty }: { records: RouterRecord[]; columns?: string[]; empty?: string }) {
  if (!records.length) return <div className="text-sm text-gray-400 py-3">{empty || 'No records'}</div>;
  // Show the requested columns plus any others that actually appear (max 8)
  const keys = columns
    ? [...columns.filter(c => records.some(r => r[c] !== undefined)), ...Object.keys(records[0]).filter(k => !columns.includes(k))].slice(0, 8)
    : Object.keys(records[0]).slice(0, 8);
  return (
    <div className="overflow-x-auto border border-gray-200 rounded-lg">
      <table className="w-full text-left text-xs">
        <thead className="bg-gray-50">
          <tr>{keys.map(k => <th key={k} className="px-3 py-2 font-medium text-gray-600 whitespace-nowrap">{k}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-gray-100">
          {records.slice(0, 200).map((r, i) => (
            <tr key={i} className="hover:bg-gray-50">
              {keys.map(k => <td key={k} className="px-3 py-1.5 text-gray-700 whitespace-nowrap max-w-[240px] truncate" title={r[k]}>{r[k] ?? ''}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      {records.length > 200 && <div className="text-xs text-gray-400 p-2">showing first 200 of {records.length}</div>}
    </div>
  );
}

function SourceCard({ title, src, onKick }: { title: string; src: DiscoverySource; onKick?: (mac: string) => void }) {
  return (
    <div className="bg-white rounded-xl shadow border border-gray-200 p-4">
      <div className="flex items-center justify-between mb-2">
        <h4 className="font-semibold text-gray-800 text-sm">{title}</h4>
        {!src.ok && <span className="text-xs text-red-500" title={src.error}>unavailable</span>}
      </div>
      {src.ok ? (
        <>
          <RecordTable records={src.records} />
          {onKick && src.records.map((r) => r['mac-address'] || r['caller-id']).some(Boolean) && (
            <div className="mt-2 flex flex-wrap gap-1">
              {src.records.filter(r => r['mac-address'] || r['caller-id']).slice(0, 20).map((r, i) => (
                <button key={i} onClick={() => onKick(String(r['mac-address'] || r['caller-id']))}
                  className="text-[10px] px-2 py-0.5 rounded bg-red-50 text-red-600 hover:bg-red-100">
                  kick {String(r['mac-address'] || r['caller-id'])}
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="text-xs text-gray-400">{src.error || 'not available on this router'}</div>
      )}
    </div>
  );
}

export default function DeviceDetailPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [tab, setTab] = useState<Tab>('overview');
  const [detail, setDetail] = useState<DeviceDetail | null>(null);
  const [discovery, setDiscovery] = useState<DeviceDiscovery | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [actionResult, setActionResult] = useState<{ action: string; data: Record<string, unknown>; verification?: RecoveryVerification } | null>(null);

  // Manage tab state
  const [section, setSection] = useState<string>('interfaces');
  const [sectionRecords, setSectionRecords] = useState<RouterRecord[]>([]);
  const [editing, setEditing] = useState<RouterRecord | null>(null);
  const [adding, setAdding] = useState(false);
  const [formAttrs, setFormAttrs] = useState<Record<string, string>>({});

  // Backups tab state
  const [backups, setBackups] = useState<ConfigBackupMeta[]>([]);
  const [diff, setDiff] = useState<ConfigDiff | null>(null);
  const [diffPair, setDiffPair] = useState<[string, string] | null>(null);
  const [viewing, setViewing] = useState<{ label?: string | null; contents: string } | null>(null);
  const [revertJobs, setRevertJobs] = useState<RevertJob[]>([]);
  const [sessions, setSessions] = useState<TerminalSession[]>([]);
  const [operations, setOperations] = useState<RouterOperation[]>([]);

  const loadOperations = useCallback(async () => {
    try {
      const res = await listRouterOperations(id);
      setOperations(res.data);
    } catch {
      // Operation history is additive; keep the rest of the router page usable if unavailable.
    }
  }, [id]);

  const loadDetail = useCallback(async () => {
    try {
      const res = await getDeviceDetail(id);
      setDetail(res.data);
      setError(null);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to load device (is the nas_detail flag enabled?)');
    }
  }, [id]);

  useEffect(() => {
    // Load the selected router from the API when its id changes.
    // oxlint-disable-next-line react/set-state-in-effect
    loadDetail();
    loadOperations();
  }, [loadDetail, loadOperations]);

  // Recovery checks are performed by the durable server-side worker, not by
  // this browser tab. Poll history only while an operation is awaiting proof.
  useEffect(() => {
    if (!operations.some(operation => operation.status === 'dispatched')) return;
    const timer = window.setInterval(() => { void loadOperations(); }, 15000);
    return () => window.clearInterval(timer);
  }, [operations, loadOperations]);

  useEffect(() => {
    const operationId = actionResult?.data.operationId;
    if (typeof operationId !== 'string' || !actionResult?.verification) return;
    const operation = operations.find(item => item.id === operationId);
    if (!operation) return;
    const targetStatus = operation.status === 'verified' ? 'online'
      : operation.status === 'verification_timeout' ? 'not_verified' : 'checking';
    if (targetStatus === actionResult.verification.status) return;
    if (targetStatus === 'checking') return;
    setActionResult(previous => previous ? ({
      ...previous,
      verification: {
        status: targetStatus,
        attempts: operation.verification_attempts || 0,
        version: operation.verified_version || null,
        uptime: operation.verified_uptime || null,
        message: operation.verification_message || (targetStatus === 'online'
          ? 'RouterOS API reconnected and returned live system data.'
          : 'The background worker could not verify recovery. Do not repeat the reboot or upgrade command.')
      }
    }) : previous);
    if (targetStatus === 'online') void loadDetail();
  }, [operations, actionResult, loadDetail]);

  useEffect(() => {
    if (tab === 'discovered' && !discovery) {
      getDeviceDiscovery(id).then(r => setDiscovery(r.data)).catch(e => setError(e.response?.data?.error || 'Discovery failed'));
    }
    if (tab === 'backups') {
      listBackups(id).then(r => setBackups(r.data)).catch(() => {});
      listRevertJobs(id).then(r => setRevertJobs(r.data)).catch(() => {});
    }
    if (tab === 'terminal') {
      listTerminalSessions(id).then(r => setSessions(r.data)).catch(() => {});
    }
    if (tab === 'manage') loadSection(section);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, section, id]);

  async function loadSection(sec: string) {
    try {
      const res = await getConfigSection(id, sec);
      setSectionRecords(res.data.records);
      setError(null);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to load config section');
    }
  }

  const act = async (fn: () => Promise<unknown>, msg?: string) => {
    setBusy(true);
    try {
      await fn();
      await loadDetail();
      if (msg) alert(msg);
    } catch (err: any) {
      alert(err.response?.data?.error || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const handleAction = async (action: string, params?: Record<string, unknown>, confirmMsg?: string) => {
    if (confirmMsg && !confirm(confirmMsg)) return;
    setBusy(true);
    setActionResult(null);
    try {
      const res = await runDeviceAction(id, action, params);
      if (action === 'reboot' || action === 'installUpgrade') {
        setActionResult({
          action,
          data: res.data,
          verification: {
            status: 'checking', attempts: 0, version: null, uptime: null,
            message: 'Command accepted. A durable background verification job has been queued. It continues after you close this page when the automation worker is running.'
          }
        });
        await loadOperations();
      } else {
        setActionResult({ action, data: res.data });
        await loadOperations();
        await loadDetail();
      }
    } catch (err: any) {
      alert(err.response?.data?.error || 'Action failed');
    } finally {
      setBusy(false);
    }
  };

  const handleKick = (mac: string) => {
    if (!confirm(`Kick client ${mac} from this router?`)) return;
    act(() => runDeviceAction(id, 'kickClient', { mac }), `Kick requested for ${mac}`);
  };

  const submitSection = async (op: 'add' | 'set' | 'remove', recId?: string) => {
    const attrs: Record<string, string | number | boolean> = {};
    if (op !== 'remove') {
      for (const [k, v] of Object.entries(formAttrs)) if (v !== '') attrs[k] = v;
    }
    setBusy(true);
    try {
      const res = await mutateConfigSection(id, section, { op, id: recId, attrs });
      if (res.data.revertJob) {
        alert(`Change applied. SAFE MODE: config auto-reverts at ${new Date(res.data.revertJob.deadline).toLocaleTimeString()} unless confirmed in the Backups tab.`);
      }
      setEditing(null); setAdding(false); setFormAttrs({});
      await loadSection(section);
      await loadDetail();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Change failed');
    } finally {
      setBusy(false);
    }
  };

  const handleDiff = async () => {
    if (backups.length < 2) { alert('Need at least two snapshots to diff'); return; }
    const [a, b] = [backups[1].id, backups[0].id]; // previous vs newest
    setDiffPair([b, a]);
    try {
      const res = await diffBackups(b, a);
      setDiff(res.data);
    } catch (err: any) {
      alert(err.response?.data?.error || 'Diff failed');
    }
  };

  const handleRestore = (bid: string) => {
    if (!confirm('Restore this snapshot to the router?\n\nA pre-restore snapshot is taken automatically and the config ROLLS BACK after 5 minutes unless you confirm the revert job.')) return;
    act(async () => {
      const res = await restoreBackup(bid, 5);
      alert(res.data.ok
        ? `Restore applied.${res.data.revertJob ? ' Auto-revert armed — confirm in Revert jobs when verified.' : ''}`
        : `Restore finished with import errors: ${res.data.importErrors}`);
      const [b, r] = await Promise.all([listBackups(id), listRevertJobs(id)]);
      setBackups(b.data); setRevertJobs(r.data);
    });
  };

  if (error && !detail) {
    return (
      <div className="space-y-4">
        <button onClick={() => navigate('/devices')} className="text-blue-600 text-sm flex items-center gap-1"><ArrowLeft className="h-4 w-4" /> Back to devices</button>
        <div className="bg-red-50 border border-red-200 rounded-lg p-4 text-red-700">{error}</div>
      </div>
    );
  }
  if (!detail) return <div className="text-gray-500">Loading…</div>;

  const { device, diagnostics } = detail;
  const healthResource = actionResult?.action === 'systemHealth' && actionResult.data.resource && typeof actionResult.data.resource === 'object'
    ? actionResult.data.resource as Record<string, unknown> : {};
  const boardHealth = actionResult?.action === 'systemHealth' && actionResult.data.boardHealth && typeof actionResult.data.boardHealth === 'object'
    ? actionResult.data.boardHealth as Record<string, unknown> : {};
  const systemClock = actionResult?.action === 'systemHealth' && actionResult.data.clock && typeof actionResult.data.clock === 'object'
    ? actionResult.data.clock as Record<string, unknown> : {};
  const memoryMb = (value: unknown) => Number.isFinite(Number(value)) ? `${(Number(value) / 1048576).toFixed(0)} MB` : 'Not reported';
  const tabs: { key: Tab; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'discovered', label: 'Discovered devices' },
    { key: 'manage', label: 'Manage' },
    { key: 'backups', label: 'Backups & safe mode' },
    { key: 'terminal', label: 'Terminal' },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <button onClick={() => navigate('/devices')} className="text-gray-400 hover:text-gray-600"><ArrowLeft className="h-5 w-5" /></button>
          <div>
            <h2 className="text-2xl font-bold text-gray-900">{device.name}</h2>
            <p className="text-gray-500 text-sm">
              {device.ip_address}{device.wg_tunnel_ip ? ` · tunnel ${device.wg_tunnel_ip}` : ''}
              {device.model ? ` · ${device.model}` : ''}{device.version ? ` · RouterOS ${device.version}` : ''}
            </p>
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={() => { setDiscovery(null); loadDetail(); if (tab === 'manage') loadSection(section); }}
            className="bg-white text-gray-700 px-3 py-2 rounded-lg border border-gray-300 hover:bg-gray-50 flex items-center gap-2 text-sm">
            <RefreshCw className="h-4 w-4" />
          </button>
          <button onClick={() => setTerminalOpen(true)}
            className="bg-gray-900 text-white px-3 py-2 rounded-lg hover:bg-gray-700 flex items-center gap-2 text-sm">
            <TerminalIcon className="h-4 w-4" /> Web terminal
          </button>
        </div>
      </div>

      {/* Pending revert banner */}
      {detail.pendingRevertJobs.length > 0 && (
        <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-sm text-amber-800 space-y-1">
          {detail.pendingRevertJobs.map(j => (
            <div key={j.id} className="flex items-center justify-between gap-3">
              <span>⏳ Safe-mode revert pending: {j.reason} — auto-rolls back at {new Date(j.deadline).toLocaleTimeString()}</span>
              <span className="flex gap-2">
                <button onClick={() => act(() => confirmRevertJob(j.id), 'Change confirmed — revert disarmed')}
                  className="px-2 py-1 rounded bg-green-600 text-white text-xs hover:bg-green-700">Keep change</button>
                <button onClick={() => act(() => revertNow(j.id), 'Reverted now')}
                  className="px-2 py-1 rounded bg-red-600 text-white text-xs hover:bg-red-700">Revert now</button>
              </span>
            </div>
          ))}
        </div>
      )}

      {error && <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-red-700 text-sm">{error}</div>}

      <div className="flex gap-1 border-b border-gray-200 overflow-x-auto">
        {tabs.map(t => (
          <button key={t.key} onClick={() => setTab(t.key)}
            className={`px-4 py-2 text-sm font-medium whitespace-nowrap border-b-2 -mb-px ${tab === t.key ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* ---------------- Overview ---------------- */}
      {tab === 'overview' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl shadow border border-gray-200 p-4 space-y-2 text-sm">
            <h4 className="font-semibold text-gray-800">Health</h4>
            <div className="flex items-center gap-2">
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${diagnostics.status === 'online' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'}`}>{diagnostics.status}</span>
              <span className="text-gray-500">RADIUS seen: {diagnostics.secondsSinceSeen != null ? `${Math.round(diagnostics.secondsSinceSeen / 60)}m ago` : 'never'}</span>
              <span className="text-gray-500">Active sessions: {diagnostics.activeSessions}</span>
            </div>
            {device.cpu_load && <div className="text-gray-600">CPU {device.cpu_load}% · uptime {device.uptime || '?'} · users {device.active_users}</div>}
            {diagnostics.issues.map((iss, i) => <div key={i} className="text-red-600 text-xs">• {iss}</div>)}
            {diagnostics.recommendation && <div className="text-blue-700 text-xs bg-blue-50 rounded p-2">{diagnostics.recommendation}</div>}
          </div>

          <div className="bg-white rounded-xl shadow border border-gray-200 p-4 space-y-3 text-sm">
            <h4 className="font-semibold text-gray-800">Router actions</h4>
            <div className="flex flex-wrap gap-2">
              <button disabled={busy} onClick={() => handleAction('checkUpgrade')} className="px-3 py-1.5 rounded bg-gray-100 hover:bg-gray-200 text-xs">Check firmware</button>
              <button disabled={busy} onClick={() => handleAction('systemHealth')} className="px-3 py-1.5 rounded bg-gray-100 hover:bg-gray-200 text-xs">Live system health</button>
              <button disabled={busy} onClick={() => handleAction('installUpgrade', { confirm: true }, 'Install firmware upgrade? The router WILL reboot. A pre-upgrade snapshot is taken first.')} className="px-3 py-1.5 rounded bg-orange-50 text-orange-700 hover:bg-orange-100 text-xs">Upgrade firmware</button>
              <button disabled={busy} onClick={() => {
                const name = prompt('New router identity name:');
                if (name) handleAction('rename', { name });
              }} className="px-3 py-1.5 rounded bg-gray-100 hover:bg-gray-200 text-xs">Rename</button>
              <button disabled={busy} onClick={() => handleAction('reboot', { confirm: true }, 'Reboot this router now? Expect 1-3 min downtime.')} className="px-3 py-1.5 rounded bg-red-50 text-red-600 hover:bg-red-100 text-xs">Reboot</button>
              <button disabled={busy} onClick={() => {
                const port = prompt('Ethernet port name for PoE status (e.g. ether5):');
                if (port) act(async () => { const r = await runDeviceAction(id, 'poeStatus', { port }); alert(JSON.stringify(r.data, null, 2)); });
              }} className="px-3 py-1.5 rounded bg-gray-100 hover:bg-gray-200 text-xs">PoE status</button>
            </div>
            <p className="text-xs text-gray-400">Firmware upgrade is irreversible on the router — a config snapshot is stored before it runs.</p>
            {actionResult && (
              <div className="mt-3 rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs text-blue-900 space-y-2">
                <div className="font-semibold">
                  {actionResult.action === 'checkUpgrade' ? 'RouterOS update check result' :
                    actionResult.action === 'systemHealth' ? 'Live RouterOS system health' :
                    actionResult.action === 'installUpgrade' ? 'RouterOS upgrade operation' :
                    actionResult.action === 'reboot' ? 'Router reboot operation' :
                    `Action result: ${actionResult.action}`}
                </div>
                {actionResult.action === 'systemHealth' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>Router identity: <strong>{String(actionResult.data.identity && typeof actionResult.data.identity === 'object' ? (actionResult.data.identity as Record<string, unknown>).name || device.name : device.name)}</strong></div>
                    <div>RouterOS: <strong>{String(healthResource.version || device.version || 'Not reported')}</strong></div>
                    <div>Board: <strong>{String(healthResource['board-name'] || device.model || 'Not reported')}</strong></div>
                    <div>Uptime: <strong>{String(healthResource.uptime || 'Not reported')}</strong></div>
                    <div>CPU load: <strong>{String(healthResource['cpu-load'] ?? 'Not reported')}{healthResource['cpu-load'] !== undefined ? '%' : ''}</strong></div>
                    <div>Free memory: <strong>{memoryMb(healthResource['free-memory'])}</strong></div>
                    <div>Total memory: <strong>{memoryMb(healthResource['total-memory'])}</strong></div>
                    <div>Temperature: <strong>{String(boardHealth.temperature || healthResource.temperature || 'Not supported')}</strong></div>
                    <div>Voltage: <strong>{String(boardHealth.voltage || 'Not supported')}</strong></div>
                    <div>Router clock: <strong>{String(systemClock.time || 'Not reported')} {String(systemClock.date || '')}</strong></div>
                    {actionResult.data.partial === true && <div className="sm:col-span-2 text-amber-700">Some health fields are not supported or unavailable on this router.</div>}
                  </div>
                ) : actionResult.action === 'checkUpgrade' ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div>Installed version: <strong>{String(actionResult.data.installedVersion || device.version || 'Not reported')}</strong></div>
                    <div>Latest version: <strong>{String(actionResult.data.latestVersion || 'Not reported')}</strong></div>
                    <div>Status: <strong>{String(actionResult.data.status || 'Unknown')}</strong></div>
                    <div>Update channel: <strong>{String(actionResult.data.channel || 'Not reported')}</strong></div>
                    <div>Update available: <strong>{actionResult.data.updateAvailable === true ? 'Yes' : actionResult.data.updateAvailable === false ? 'No' : 'Unknown'}</strong></div>
                    {Boolean(actionResult.data.message) && <div className="sm:col-span-2">{String(actionResult.data.message)}</div>}
                    {actionResult.data.partial === true && <div className="sm:col-span-2 text-amber-700">Some firmware inventory fields could not be read.</div>}
                  </div>
                ) : (
                  <>
                    <p>{String(actionResult.data.note || (actionResult.data.ok ? 'Router action completed.' : 'Router action returned.'))}</p>
                    {(actionResult.action === 'installUpgrade' || actionResult.action === 'reboot') && !actionResult.verification && (
                      <p className="font-medium">The API accepted the command; router recovery has not been checked.</p>
                    )}
                    {actionResult.verification && (
                      <div className="rounded border border-blue-200 bg-white p-2 space-y-1">
                        <div className="font-semibold">
                          {actionResult.verification.status === 'checking' ? 'Checking router recovery…' :
                            actionResult.verification.status === 'online' ? 'Router is back online' :
                            'Router recovery not verified'}
                        </div>
                        <p>{actionResult.verification.message}</p>
                        {actionResult.verification.status !== 'checking' && (
                          <p>Checks: {actionResult.verification.attempts}
                            {actionResult.verification.version ? ' · RouterOS ' + actionResult.verification.version : ''}
                            {actionResult.verification.uptime ? ' · Uptime ' + actionResult.verification.uptime : ''}
                          </p>
                        )}
                        {actionResult.verification.status === 'not_verified' && (
                          <p className="font-medium">Use Live system health to check again once the router is reachable. Do not repeat the reboot or upgrade command just because verification timed out.</p>
                        )}
                      </div>
                    )}
                  </>
                )}
                <button onClick={() => setActionResult(null)} className="text-blue-700 underline">Dismiss</button>
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl shadow border border-gray-200 p-4 text-sm lg:col-span-2">
            <div className="flex items-center justify-between mb-2">
              <h4 className="font-semibold text-gray-800">Router operation history</h4>
              <button onClick={loadOperations} className="text-xs text-blue-700 hover:underline">Refresh history</button>
            </div>
            {operations.length === 0 ? (
              <p className="text-sm text-gray-400 py-2">No recorded router operations yet.</p>
            ) : (
              <div className="divide-y divide-gray-100">
                {operations.slice(0, 20).map(operation => (
                  <div key={operation.id} className="py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                    <div>
                      <div className="font-medium text-gray-800">
                        {operation.action === 'configMutation'
                          ? `${operation.parameters.section || 'Router'} · ${operation.parameters.op || 'configuration change'}`
                          : operation.action}
                        <span className="text-gray-400 font-normal"> · {operation.actor_name || 'Unknown operator'}</span>
                      </div>
                      <div className="text-xs text-gray-500">{new Date(operation.requested_at).toLocaleString()}</div>
                      {operation.action === 'configMutation' && operation.parameters.itemId && (
                        <div className="text-xs text-gray-500">RouterOS item: {operation.parameters.itemId}</div>
                      )}
                      {operation.action === 'configMutation' && Object.entries(operation.parameters)
                        .filter(([key]) => key.startsWith('attr_')).length > 0 && (
                        <div className="text-xs text-gray-500">
                          Changed: {Object.entries(operation.parameters).filter(([key]) => key.startsWith('attr_'))
                            .slice(0, 6).map(([key, value]) => `${key.slice(5)}=${value}`).join(' · ')}
                        </div>
                      )}
                      {operation.action === 'configMutation' && Boolean(operation.result_summary?.preChangeBackupId) && (
                        <div className="text-xs text-blue-700">Pre-change backup: {String(operation.result_summary?.preChangeBackupId)}</div>
                      )}
                      {operation.action === 'configMutation' && Boolean(operation.result_summary?.revertJobId) && (
                        <div className="text-xs text-blue-700">Automatic rollback job: {String(operation.result_summary?.revertJobId)}</div>
                      )}
                      {operation.error_message && <div className="text-xs text-red-600">{operation.error_message}</div>}
                      {operation.verification_message && <div className="text-xs text-gray-500">{operation.verification_message}</div>}
                      {operation.verified_version && <div className="text-xs text-gray-500">RouterOS {operation.verified_version}{operation.verified_uptime ? ' · Uptime ' + operation.verified_uptime : ''}</div>}
                    </div>
                    <span className={`text-xs rounded-full px-2 py-1 w-fit ${
                      ['verified', 'succeeded'].includes(operation.status) ? 'bg-green-100 text-green-700' :
                      ['failed', 'verification_timeout'].includes(operation.status) ? 'bg-red-100 text-red-700' :
                      'bg-amber-100 text-amber-700'
                    }`}>{operation.status.replaceAll('_', ' ')}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="bg-white rounded-xl shadow border border-gray-200 p-4 text-sm lg:col-span-2">
            <h4 className="font-semibold text-gray-800 mb-2">Recent terminal sessions</h4>
            <RecordTable
              records={detail.recentTerminalSessions.map(s => ({
                id: s.id.slice(0, 8), by: s.started_by_name || '?',
                started: new Date(s.started_at).toLocaleString(),
                ended: s.ended_at ? new Date(s.ended_at).toLocaleString() : 'active',
                reason: s.end_reason || '', kb: String(Math.round(((s.bytes_to_router || 0) + (s.bytes_from_router || 0)) / 1024)) + 'KB',
              }))}
              empty="No terminal sessions yet"
            />
          </div>
        </div>
      )}

      {/* ---------------- Discovered ---------------- */}
      {tab === 'discovered' && (
        <div className="space-y-4">
          {!discovery ? (
            <div className="text-gray-500 text-sm">Querying the router (neighbor discovery, CAPsMAN, bridge hosts, DHCP/ARP)…</div>
          ) : (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <SourceCard title="Neighbors (MNDP/LLDP/CDP) — APs & switches" src={discovery.neighbors} />
                <SourceCard title="CAPsMAN registrations" src={discovery.capsman} onKick={handleKick} />
                <SourceCard title="Wireless registrations" src={discovery.wireless} onKick={handleKick} />
                <SourceCard title="Bridge hosts" src={discovery.bridgeHosts} />
                <SourceCard title="DHCP leases" src={discovery.leases} />
                <SourceCard title="ARP table" src={discovery.arp} />
                <SourceCard title="Hotspot active (authenticated)" src={discovery.hotspotActive} onKick={handleKick} />
                <SourceCard title="PPPoE active" src={discovery.pppActive} onKick={handleKick} />
              </div>
              <p className="text-xs text-gray-400">
                Non-MikroTik gear appears read-only in Neighbors (MNDP/LLDP/CDP). “Kick” removes the active session on the router;
                to suspend or block a customer permanently use the Customers page (RADIUS disconnect + account actions).
              </p>
            </>
          )}
        </div>
      )}

      {/* ---------------- Manage ---------------- */}
      {tab === 'manage' && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1">
            {Object.entries(SECTIONS).map(([key, def]) => (
              <button key={key} onClick={() => { setSection(key); setEditing(null); setAdding(false); }}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium ${section === key ? 'bg-blue-600 text-white' : 'bg-white border border-gray-300 text-gray-600 hover:bg-gray-50'}`}>
                {def.label}{def.risky ? ' ⚠' : ''}
              </button>
            ))}
          </div>
          {SECTIONS[section].risky && (
            <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded p-2">
              ⚠ Risky section: every change takes a pre-change snapshot and arms a 5-minute auto-revert (safe mode). Confirm the revert job in the Backups tab once verified.
            </div>
          )}
          {(section === 'hotspotProfiles' || section === 'hotspotServers') && (
            <div className="text-xs text-blue-800 bg-blue-50 border border-blue-200 rounded p-3">
              <strong>Captive portal configuration:</strong> edit existing RouterOS Hotspot servers and login profiles, including DNS name, login methods, RADIUS authentication/accounting and session settings. Changes affect the selected router and are protected by a pre-change backup with a 5-minute auto-revert. Portal HTML assets remain in the router's configured HTML directory; this panel does not upload or replace those files.
            </div>
          )}
          <div className="bg-white rounded-xl shadow border border-gray-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-gray-800 text-sm">{SECTIONS[section].label}</h4>
              <div className="flex gap-2">
                <button onClick={() => loadSection(section)} className="text-xs px-2 py-1 rounded bg-gray-100 hover:bg-gray-200">Refresh</button>
                {SECTIONS[section].addKeys && (
                  <button onClick={() => { setAdding(true); setEditing(null); setFormAttrs({}); }}
                    className="text-xs px-2 py-1 rounded bg-blue-600 text-white hover:bg-blue-700">+ Add</button>
                )}
              </div>
            </div>

            {adding && (
              <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 space-y-2">
                <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                  {SECTIONS[section].addKeys!.map(k => (
                    <label key={k} className="text-xs text-gray-600">{k}
                      <input value={formAttrs[k] || ''} onChange={e => setFormAttrs({ ...formAttrs, [k]: e.target.value })}
                        className="mt-0.5 w-full border border-gray-300 rounded px-2 py-1 text-sm" />
                    </label>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button disabled={busy} onClick={() => submitSection('add')} className="text-xs px-3 py-1 rounded bg-blue-600 text-white">Create</button>
                  <button onClick={() => setAdding(false)} className="text-xs px-3 py-1 rounded bg-gray-200">Cancel</button>
                </div>
              </div>
            )}

            <RecordTable records={sectionRecords} columns={SECTIONS[section].columns} />

            <div className="flex flex-wrap gap-1">
              {sectionRecords.filter(r => r['.id']).slice(0, 50).map((r, i) => (
                <span key={i} className="inline-flex items-center gap-1 bg-gray-50 border border-gray-200 rounded px-2 py-0.5 text-[11px]">
                  {String(r['name'] || r['address'] || r['chain'] || r['ssid'] || r['public-key'] || r['.id']).slice(0, 24)}
                  {SECTIONS[section].setKeys && (
                    <button className="text-blue-600 hover:underline" onClick={() => {
                      setEditing(r); setAdding(false);
                      const init: Record<string, string> = {};
                      for (const k of SECTIONS[section].setKeys!) init[k] = String(r[k] ?? '');
                      setFormAttrs(init);
                    }}>edit</button>
                  )}
                  {SECTIONS[section].canRemove && (
                    <button className="text-red-500 hover:underline" onClick={() => {
                      if (confirm(`Remove ${r['name'] || r['.id']}?`)) submitSection('remove', String(r['.id']));
                    }}>del</button>
                  )}
                  {section === 'interfaces' && String(r['type'] || '').includes('ether') && (
                    <button className="text-orange-600 hover:underline" onClick={() =>
                      act(() => runDeviceAction(id, 'portSet', { port: r['name'], disabled: r['disabled'] !== 'true' }),
                        `Port ${r['name']} ${r['disabled'] === 'true' ? 'enabled' : 'disabled'}`)}>
                      {r['disabled'] === 'true' ? 'enable' : 'disable'}
                    </button>
                  )}
                </span>
              ))}
            </div>

            {editing && (
              <div className="border border-blue-200 bg-blue-50 rounded-lg p-3 space-y-2">
                <div className="text-xs font-semibold text-gray-700">Editing {String(editing['name'] || editing['.id'])}</div>
                <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                  {SECTIONS[section].setKeys!.map(k => (
                    <label key={k} className="text-xs text-gray-600">{k}
                      <input value={formAttrs[k] || ''} onChange={e => setFormAttrs({ ...formAttrs, [k]: e.target.value })}
                        className="mt-0.5 w-full border border-gray-300 rounded px-2 py-1 text-sm" />
                    </label>
                  ))}
                </div>
                <div className="flex gap-2">
                  <button disabled={busy} onClick={() => submitSection('set', String(editing['.id']))} className="text-xs px-3 py-1 rounded bg-blue-600 text-white">Save</button>
                  <button onClick={() => setEditing(null)} className="text-xs px-3 py-1 rounded bg-gray-200">Cancel</button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ---------------- Backups ---------------- */}
      {tab === 'backups' && (
        <div className="space-y-4">
          <div className="bg-white rounded-xl shadow border border-gray-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="font-semibold text-gray-800 text-sm">Config snapshots (/export text)</h4>
              <div className="flex gap-2">
                <button disabled={busy} onClick={() => act(async () => {
                  const label = prompt('Snapshot label (optional):') || undefined;
                  await takeBackup(id, label);
                  const r = await listBackups(id); setBackups(r.data);
                }, 'Snapshot saved')} className="text-xs px-3 py-1.5 rounded bg-blue-600 text-white hover:bg-blue-700">Take snapshot</button>
                <button onClick={handleDiff} className="text-xs px-3 py-1.5 rounded bg-gray-100 hover:bg-gray-200">Diff newest vs previous</button>
              </div>
            </div>
            <RecordTable
              records={backups.map(b => ({
                id: b.id.slice(0, 8), label: b.label || '', source: b.source,
                size: `${Math.round(b.size_bytes / 1024)}KB`,
                created: new Date(b.created_at).toLocaleString(),
              }))}
              empty="No snapshots yet"
            />
            <div className="flex flex-wrap gap-1">
              {backups.slice(0, 20).map(b => (
                <span key={b.id} className="inline-flex items-center gap-1 bg-gray-50 border border-gray-200 rounded px-2 py-0.5 text-[11px]">
                  {(b.label || b.source)} · {new Date(b.created_at).toLocaleTimeString()}
                  <button className="text-blue-600 hover:underline" onClick={() => act(async () => {
                    const r = await getBackup(b.id); setViewing({ label: r.data.label, contents: r.data.contents });
                  })}>view</button>
                  <button className="text-red-600 hover:underline" onClick={() => handleRestore(b.id)}>restore</button>
                </span>
              ))}
            </div>
          </div>

          {diff && diffPair && (
            <div className="bg-white rounded-xl shadow border border-gray-200 p-4">
              <h4 className="font-semibold text-gray-800 text-sm mb-2">
                Diff ({diff.method}, {diff.oldLines}→{diff.newLines} lines): {diff.removed.length} removed, {diff.added.length} added
              </h4>
              <div className="font-mono text-xs bg-gray-900 text-gray-100 rounded-lg p-3 max-h-96 overflow-auto whitespace-pre-wrap">
                {diff.removed.slice(0, 300).map((l, i) => <div key={`r${i}`} className="text-red-400">- {l.text}</div>)}
                {diff.added.slice(0, 300).map((l, i) => <div key={`a${i}`} className="text-green-400">+ {l.text}</div>)}
              </div>
            </div>
          )}

          {viewing && (
            <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={() => setViewing(null)}>
              <div className="bg-white rounded-xl w-full max-w-3xl max-h-[80vh] flex flex-col p-4" onClick={e => e.stopPropagation()}>
                <h4 className="font-semibold mb-2">{viewing.label || 'Snapshot'}</h4>
                <pre className="flex-1 overflow-auto bg-gray-900 text-green-300 text-xs rounded p-3 whitespace-pre-wrap">{viewing.contents}</pre>
                <button onClick={() => setViewing(null)} className="mt-3 self-end px-4 py-1.5 rounded bg-gray-200 text-sm">Close</button>
              </div>
            </div>
          )}

          <div className="bg-white rounded-xl shadow border border-gray-200 p-4">
            <h4 className="font-semibold text-gray-800 text-sm mb-2">Safe-mode revert jobs</h4>
            <RecordTable
              records={revertJobs.map(j => ({
                id: j.id.slice(0, 8), reason: j.reason || '', status: j.status,
                deadline: new Date(j.deadline).toLocaleTimeString(),
                executed: j.executed_at ? new Date(j.executed_at).toLocaleTimeString() : '',
                error: j.error_message || '',
              }))}
              empty="No revert jobs"
            />
            {revertJobs.filter(j => j.status === 'pending').map(j => (
              <div key={j.id} className="flex gap-2 mt-2">
                <button onClick={() => act(() => confirmRevertJob(j.id), 'Confirmed — revert disarmed')} className="text-xs px-3 py-1 rounded bg-green-600 text-white">Keep change ({j.id.slice(0, 8)})</button>
                <button onClick={() => act(() => revertNow(j.id), 'Reverted now')} className="text-xs px-3 py-1 rounded bg-red-600 text-white">Revert now</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ---------------- Terminal sessions ---------------- */}
      {tab === 'terminal' && (
        <div className="bg-white rounded-xl shadow border border-gray-200 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="font-semibold text-gray-800 text-sm">Terminal session audit</h4>
            <button onClick={() => setTerminalOpen(true)} className="text-xs px-3 py-1.5 rounded bg-gray-900 text-white hover:bg-gray-700 flex items-center gap-1">
              <TerminalIcon className="h-3.5 w-3.5" /> Open terminal
            </button>
          </div>
          <RecordTable
            records={sessions.map(s => ({
              id: s.id.slice(0, 8), by: s.started_by_name || '?',
              started: new Date(s.started_at).toLocaleString(),
              ended: s.ended_at ? new Date(s.ended_at).toLocaleString() : 'ACTIVE',
              reason: s.end_reason || '',
              traffic: `${Math.round((s.bytes_to_router || 0) / 1024)}KB↑ ${Math.round((s.bytes_from_router || 0) / 1024)}KB↓`,
              recording: s.recording_path || '',
            }))}
            empty="No sessions yet"
          />
          <p className="text-xs text-gray-400">Recordings are stored server-side (data/terminal-recordings) and every session is written to the audit log.</p>
        </div>
      )}

      {terminalOpen && (
        <TerminalModal deviceId={id} deviceName={device.name} onClose={() => { setTerminalOpen(false); listTerminalSessions(id).then(r => setSessions(r.data)).catch(() => {}); }} />
      )}
    </div>
  );
}
