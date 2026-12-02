import { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  listDevices, pingDevice, getSetupScript, getDeviceHealth,
  generateWireguard,
} from '@/lib/api';
import { type Device, type DeviceHealth, type WireguardOnboarding } from '@/lib/types';
import { RefreshCw, Terminal, Copy } from 'lucide-react';

function timeAgo(iso?: string | null): string {
  if (!iso) return 'never';
  const secs = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (secs < 60) return `${secs}s ago`;
  if (secs < 3600) return `${Math.floor(secs / 60)}m ago`;
  if (secs < 86400) return `${Math.floor(secs / 3600)}h ago`;
  return `${Math.floor(secs / 86400)}d ago`;
}

function CodeBlock({ text, label }: { text: string; label?: string }) {
  return (
    <div className="mb-3">
      {label && <div className="text-xs font-semibold text-gray-500 mb-1">{label}</div>}
      <div className="relative">
        <pre className="bg-gray-900 text-green-400 p-4 pr-20 rounded-lg font-mono text-xs overflow-auto max-h-56 whitespace-pre-wrap">
          {text}
        </pre>
        <button
          onClick={() => { navigator.clipboard.writeText(text); }}
          className="absolute top-2 right-2 px-2 py-1 text-xs rounded bg-gray-700 text-gray-200 hover:bg-gray-600 flex items-center gap-1"
        >
          <Copy className="h-3 w-3" /> Copy
        </button>
      </div>
    </div>
  );
}

export default function Devices() {
  const navigate = useNavigate();
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(true);
  const [scriptModal, setScriptModal] = useState<{ script: string; mode: string } | null>(null);
  const [healthModal, setHealthModal] = useState<DeviceHealth | null>(null);
  const [wgModal, setWgModal] = useState<WireguardOnboarding | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    loadDevices();
  }, []);

  const loadDevices = async () => {
    try {
      const res = await listDevices();
      setDevices(res.data);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handlePing = async (id: string) => {
    try {
      const res = await pingDevice(id);
      alert(`Device ${res.data.reachable ? 'ONLINE' : 'OFFLINE'}`);
      loadDevices();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Ping failed');
    }
  };

  const handleGetScript = async (id: string) => {
    try {
      const res = await getSetupScript(id);
      setScriptModal({ script: res.data.script, mode: res.data.mode });
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to get script');
    }
  };

  const handleHealth = async (id: string) => {
    try {
      const res = await getDeviceHealth(id);
      setHealthModal(res.data);
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to fetch diagnostics');
    }
  };

  const handleWireguard = async (id: string) => {
    if (!confirm('Generate a WireGuard keypair and tunnel IP for this router?\nRe-running replaces the previous keypair.')) return;
    setBusyId(id);
    try {
      const res = await generateWireguard(id);
      setWgModal(res.data);
      loadDevices();
    } catch (err: any) {
      alert(err.response?.data?.error || 'WireGuard onboarding failed');
    } finally {
      setBusyId(null);
    }
  };

  const closeModal = () => {
    setScriptModal(null);
    setHealthModal(null);
    setWgModal(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Routers / NAS</h2>
          <p className="text-gray-600">Manage your MikroTik devices</p>
        </div>
        <button
          onClick={loadDevices}
          className="bg-white text-gray-700 px-4 py-2 rounded-lg font-medium border border-gray-300 hover:bg-gray-50 flex items-center gap-2"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>

      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-x-auto">
        <table className="w-full text-left">
          <thead className="bg-gray-50">
            <tr>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Name</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">IP Address</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Status</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">RADIUS seen</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">CPU</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Active Users</th>
              <th className="px-6 py-3 font-medium text-gray-600 text-sm">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-gray-500">Loading...</td>
              </tr>
            ) : devices.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-8 text-center text-gray-500">No devices registered</td>
              </tr>
            ) : devices.map((d) => (
              <tr key={d.id} className="hover:bg-gray-50">
                <td className="px-6 py-4 font-medium text-gray-900">
                  <button
                    onClick={() => navigate(`/devices/${d.id}`)}
                    className="hover:text-blue-600 hover:underline text-left"
                    title="Open NAS detail page"
                  >
                    {d.name}
                  </button>
                  {d.wg_enabled && (
                    <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-100 text-indigo-700" title="WireGuard tunnel (NAT/CGNAT)">
                      WG {d.wg_tunnel_ip ? `· ${d.wg_tunnel_ip}` : ''}
                    </span>
                  )}
                </td>
                <td className="px-6 py-4 text-gray-600">{d.ip_address}</td>
                <td className="px-6 py-4">
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                    d.status === 'online' ? 'bg-green-100 text-green-700'
                    : d.status === 'offline' ? 'bg-red-100 text-red-700'
                    : 'bg-gray-100 text-gray-600'
                  }`}>
                    {d.status}
                  </span>
                </td>
                <td className="px-6 py-4 text-gray-600 text-sm" title="Last RADIUS packet from this router — the authoritative liveness signal (works through NAT)">
                  {timeAgo(d.last_seen)}
                </td>
                <td className="px-6 py-4 text-gray-600">{d.cpu_load || 'N/A'}</td>
                <td className="px-6 py-4 text-gray-600">{d.active_users}</td>
                <td className="px-6 py-4">
                  <div className="flex gap-2">
                    <button
                      onClick={() => handleHealth(d.id)}
                      className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
                      title="Diagnostics"
                    >
                      🩺
                    </button>
                    <button
                      onClick={() => handlePing(d.id)}
                      className="px-3 py-1 text-xs rounded bg-gray-100 text-gray-700 hover:bg-gray-200"
                      title="Ping"
                    >
                      🏓
                    </button>
                    <button
                      onClick={() => handleGetScript(d.id)}
                      className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-600 hover:bg-blue-100"
                      title="Setup Script"
                    >
                      <Terminal className="h-3.5 w-3.5" />
                    </button>
                    <button
                      onClick={() => handleWireguard(d.id)}
                      disabled={busyId === d.id}
                      className="px-3 py-1 text-xs rounded bg-indigo-50 text-indigo-600 hover:bg-indigo-100 disabled:opacity-50"
                      title="WireGuard onboarding (NAT/CGNAT)"
                    >
                      {busyId === d.id ? '…' : '🔒 WG'}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="bg-amber-50 border border-amber-200 rounded-lg p-4">
        <h4 className="font-bold text-amber-800 mb-2">Router onboarding</h4>
        <p className="text-amber-700 text-sm mb-2">
          <strong>🖥 Terminal</strong> — paste-ready RouterOS v7 script (RADIUS + CoA + hotspot/PPPoE; safe to re-paste).{' '}
          <strong>🔒 WG</strong> — for routers behind NAT/CGNAT: generates the WireGuard keypair + tunnel IP and returns
          both the router script and the server-side peer config.{' '}
          <strong>🩺</strong> — explains WHY a router is offline.
        </p>
        <p className="text-amber-700 text-xs">
          Server-side WireGuard must be configured once: run <code className="bg-amber-100 px-1 rounded">npm run wg-init</code> and set
          WG_SERVER_PUBLIC_KEY / WG_ENDPOINT_HOST in .env.
        </p>
      </div>

      {(scriptModal || healthModal || wgModal) && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl p-6 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-gray-900">
                {scriptModal && `RouterOS Setup Script (${scriptModal.mode})`}
                {healthModal && `Diagnostics — ${healthModal.device.name}`}
                {wgModal && `WireGuard Onboarding — ${wgModal.device.name}`}
              </h3>
              <button onClick={closeModal} className="text-gray-400 hover:text-gray-600">✕</button>
            </div>

            <div className="flex-1 overflow-y-auto">
              {scriptModal && (
                <div className="bg-gray-900 text-green-400 p-4 rounded-lg font-mono text-sm overflow-auto whitespace-pre-wrap">
                  {scriptModal.script}
                </div>
              )}

              {healthModal && (
                <div className="space-y-3 text-sm">
                  <div className="flex gap-4 flex-wrap">
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${
                      healthModal.diagnostics.status === 'online' ? 'bg-green-100 text-green-700' : 'bg-red-100 text-red-700'
                    }`}>
                      {healthModal.diagnostics.status}
                    </span>
                    <span className="text-gray-600">RADIUS traffic: {timeAgo(healthModal.diagnostics.lastSeen)}</span>
                    <span className="text-gray-600">Active sessions: {healthModal.diagnostics.activeSessions}</span>
                    {healthModal.diagnostics.wireguard.enabled && (
                      <span className="text-indigo-700">
                        WG tunnel {healthModal.diagnostics.wireguard.onboarded ? `(${healthModal.diagnostics.wireguard.tunnelIp})` : '(not onboarded)'}
                      </span>
                    )}
                  </div>
                  {healthModal.diagnostics.issues.length === 0 ? (
                    <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-green-800">
                      No issues detected. Router is sending RADIUS traffic normally.
                    </div>
                  ) : (
                    <div className="bg-red-50 border border-red-200 rounded-lg p-3 space-y-1">
                      {healthModal.diagnostics.issues.map((issue, i) => (
                        <div key={i} className="text-red-800 font-medium">• {issue}</div>
                      ))}
                    </div>
                  )}
                  {healthModal.diagnostics.recommendation && (
                    <div className="bg-blue-50 border border-blue-200 rounded-lg p-3 text-blue-800">
                      <strong>What to do:</strong> {healthModal.diagnostics.recommendation}
                    </div>
                  )}
                </div>
              )}

              {wgModal && (
                <div className="space-y-2">
                  <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-3 text-indigo-800 text-sm mb-3">
                    Router tunnel IP: <strong>{wgModal.tunnelIp}</strong> — paste the router script into the MikroTik
                    terminal, then add the server peer config to your WireGuard server (wg0).
                  </div>
                  <CodeBlock label="1. Server-side peer config (install on the billing server host)" text={wgModal.serverPeerConfig} />
                  <CodeBlock label="2. Router script (paste into RouterOS v7 terminal)" text={wgModal.setupScript} />
                </div>
              )}
            </div>

            <div className="flex gap-2 mt-4">
              {scriptModal && (
                <button
                  onClick={() => { navigator.clipboard.writeText(scriptModal.script); alert('Copied to clipboard!'); }}
                  className="flex-1 bg-blue-600 text-white py-2 rounded-lg font-medium hover:bg-blue-700 flex items-center justify-center gap-2"
                >
                  <Copy className="h-4 w-4" /> Copy Script
                </button>
              )}
              <button onClick={closeModal} className="px-6 py-2 rounded-lg font-medium bg-gray-200 text-gray-700 hover:bg-gray-300">
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
