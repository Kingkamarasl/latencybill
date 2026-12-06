import { useState, useEffect, useCallback, useRef } from 'react';
import {
  listEnrollments, createEnrollment, getEnrollment,
  regenerateEnrollmentToken, revokeEnrollment, getFeatureFlags,
} from '@/lib/api';
import { type RouterEnrollment, type AdoptionChecklist } from '@/lib/types';
import { RefreshCw, Copy, Terminal, X } from 'lucide-react';

const STATUS_STYLE: Record<string, string> = {
  pending: 'bg-yellow-100 text-yellow-700',
  contacted: 'bg-blue-100 text-blue-700',
  completed: 'bg-green-100 text-green-700',
  expired: 'bg-gray-100 text-gray-500',
  revoked: 'bg-red-100 text-red-600',
};

const CHECKLIST_STEPS: { key: keyof AdoptionChecklist; label: string }[] = [
  { key: 'scriptGenerated', label: 'Script generated' },
  { key: 'routerContacted', label: 'Router contacted' },
  { key: 'tunnelUp', label: 'Tunnel up' },
  { key: 'radiusVerified', label: 'RADIUS verified' },
  { key: 'ready', label: 'Ready' },
];

function countdown(expiresAt: string): string {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return 'expired';
  const m = Math.floor(ms / 60000);
  const s = Math.floor((ms % 60000) / 1000);
  return `${m}m ${String(s).padStart(2, '0')}s`;
}

function Checklist({ enrollmentId }: { enrollmentId: string }) {
  const [checklist, setChecklist] = useState<AdoptionChecklist | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await getEnrollment(enrollmentId);
        if (alive) setChecklist(res.data.checklist);
      } catch { /* keep previous */ }
    };
    load();
    const t = setInterval(load, 5000); // live checklist polling
    return () => { alive = false; clearInterval(t); };
  }, [enrollmentId]);

  if (!checklist) return <div className="text-xs text-gray-400">loading…</div>;
  return (
    <div className="flex flex-wrap gap-2">
      {CHECKLIST_STEPS.map((step) => (
        <span
          key={step.key}
          className={`px-2 py-1 rounded-full text-[11px] font-medium ${
            checklist[step.key] ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-400'
          }`}
        >
          {checklist[step.key] ? '✓ ' : '○ '}{step.label}
        </span>
      ))}
    </div>
  );
}

export default function Adoption() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [enrollments, setEnrollments] = useState<RouterEnrollment[]>([]);
  const [loading, setLoading] = useState(true);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [form, setForm] = useState({
    name: '', location: '', serviceType: 'hotspot' as 'hotspot' | 'pppoe' | 'both',
    wanInterface: '', lanInterfaces: '', ttlMinutes: 45,
  });
  const [created, setCreated] = useState<{ script: string; token: string; expiresAt: string; warnings: string[] } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const tickRef = useRef<number | null>(null);

  // 1s re-render tick for countdowns
  useEffect(() => {
    tickRef.current = window.setInterval(() => setNow(Date.now()), 1000);
    return () => { if (tickRef.current) clearInterval(tickRef.current); };
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await listEnrollments();
      setEnrollments(res.data);
    } catch (err: any) {
      if (err.response?.status === 403) { setEnabled(false); return; }
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const flags = await getFeatureFlags();
        setEnabled(Boolean(flags.data.router_adoption));
      } catch { setEnabled(false); }
    })();
  }, []);

  useEffect(() => {
    // Refresh enrollments when the feature flag becomes available.
    // oxlint-disable-next-line react/set-state-in-effect
    if (enabled) load();
  }, [enabled, load]);

  const handleCreate = async () => {
    try {
      const res = await createEnrollment({
        name: form.name,
        location: form.location || undefined,
        serviceType: form.serviceType,
        wanInterface: form.wanInterface || undefined,
        lanInterfaces: form.lanInterfaces
          ? form.lanInterfaces.split(',').map((s) => s.trim()).filter(Boolean)
          : undefined,
        ttlMinutes: form.ttlMinutes,
      });
      setCreated({
        script: res.data.bootstrapScript,
        token: res.data.token,
        expiresAt: res.data.enrollment.expires_at,
        warnings: res.data.warnings || [],
      });
      setWizardOpen(false);
      load();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to create enrollment');
    }
  };

  const handleRegenerate = async (id: string) => {
    try {
      const res = await regenerateEnrollmentToken(id);
      setCreated({
        script: res.data.bootstrapScript,
        token: res.data.token,
        expiresAt: res.data.enrollment.expires_at,
        warnings: [],
      });
      load();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to regenerate token');
    }
  };

  const handleRevoke = async (id: string) => {
    if (!confirm('Revoke this enrollment? The token dies immediately.')) return;
    try {
      await revokeEnrollment(id);
      load();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to revoke');
    }
  };

  if (enabled === null) {
    return <div className="text-gray-500">Loading…</div>;
  }
  if (!enabled) {
    return (
      <div className="bg-amber-50 border border-amber-200 rounded-lg p-6 max-w-xl">
        <h2 className="text-lg font-bold text-amber-800 mb-2">Router adoption is not enabled</h2>
        <p className="text-amber-700 text-sm">
          Ask an administrator to enable the <code className="bg-amber-100 px-1 rounded">router_adoption</code>{' '}
          feature flag for this tenant (PATCH /api/feature-flags/router_adoption).
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Router Adoption</h2>
          <p className="text-gray-600">Two-stage onboarding: bootstrap paste → tunnel → auto-configuration</p>
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="bg-white text-gray-700 px-4 py-2 rounded-lg font-medium border border-gray-300 hover:bg-gray-50 flex items-center gap-2">
            <RefreshCw className="h-4 w-4" />
          </button>
          <button
            onClick={() => setWizardOpen(true)}
            className="bg-blue-600 text-white px-4 py-2 rounded-lg font-medium hover:bg-blue-700"
          >
            + Add Router
          </button>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-x-auto">
        <table className="w-full text-left">
          <thead className="bg-gray-50">
            <tr>
              {['Router', 'Service', 'Status', 'Token expires', 'Progress', 'Actions'].map((h) => (
                <th key={h} className="px-6 py-3 font-medium text-gray-600 text-sm">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? (
              <tr><td colSpan={6} className="py-8 text-center text-gray-500">Loading...</td></tr>
            ) : enrollments.length === 0 ? (
              <tr><td colSpan={6} className="py-8 text-center text-gray-500">No enrollments yet — click “Add Router”</td></tr>
            ) : enrollments.map((e) => (
              <tr key={e.id} className="hover:bg-gray-50 align-top">
                <td className="px-6 py-4">
                  <div className="font-medium text-gray-900">{e.name}</div>
                  <div className="text-xs text-gray-500">{e.location || '—'}{e.device_name ? ` · ${e.device_name}` : ''}</div>
                </td>
                <td className="px-6 py-4 text-gray-600 text-sm">{e.service_type}</td>
                <td className="px-6 py-4">
                  <span className={`px-2 py-1 rounded-full text-xs font-medium ${STATUS_STYLE[e.status] || 'bg-gray-100 text-gray-600'}`}>
                    {e.status}
                  </span>
                </td>
                <td className="px-6 py-4 text-sm text-gray-600">
                  {['pending', 'contacted'].includes(e.status)
                    ? <span className={new Date(e.expires_at).getTime() - now < 300000 ? 'text-red-600 font-medium' : ''}>{countdown(e.expires_at)}</span>
                    : '—'}
                </td>
                <td className="px-6 py-4"><Checklist enrollmentId={e.id} /></td>
                <td className="px-6 py-4">
                  <div className="flex gap-2">
                    {['pending', 'contacted', 'expired'].includes(e.status) && (
                      <button
                        onClick={() => handleRegenerate(e.id)}
                        className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-600 hover:bg-blue-100"
                        title="Regenerate token + bootstrap script"
                      >
                        ↻ Token
                      </button>
                    )}
                    {['pending', 'contacted'].includes(e.status) && (
                      <button
                        onClick={() => handleRevoke(e.id)}
                        className="px-3 py-1 text-xs rounded bg-red-50 text-red-600 hover:bg-red-100"
                      >
                        Revoke
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Wizard */}
      {wizardOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-lg p-6">
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-lg font-bold text-gray-900">Add Router</h3>
              <button onClick={() => setWizardOpen(false)} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
            </div>
            <div className="space-y-3 text-sm">
              <label className="block">
                <span className="text-gray-600">Name *</span>
                <input value={form.name} onChange={(ev) => setForm({ ...form, name: ev.target.value })}
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2" placeholder="Site-1 Router" />
              </label>
              <label className="block">
                <span className="text-gray-600">Location</span>
                <input value={form.location} onChange={(ev) => setForm({ ...form, location: ev.target.value })}
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2" placeholder="Rack 3, POP North" />
              </label>
              <label className="block">
                <span className="text-gray-600">Service type *</span>
                <select value={form.serviceType} onChange={(ev) => setForm({ ...form, serviceType: ev.target.value as any })}
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2">
                  <option value="hotspot">Hotspot</option>
                  <option value="pppoe">PPPoE</option>
                  <option value="both">Hotspot + PPPoE</option>
                </select>
              </label>
              <label className="block">
                <span className="text-gray-600">WAN interface</span>
                <input value={form.wanInterface} onChange={(ev) => setForm({ ...form, wanInterface: ev.target.value })}
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2" placeholder="ether1" />
              </label>
              <label className="block">
                <span className="text-gray-600">LAN interfaces / bridge (comma-separated)</span>
                <input value={form.lanInterfaces} onChange={(ev) => setForm({ ...form, lanInterfaces: ev.target.value })}
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2" placeholder="bridge-lan, ether2" />
              </label>
              <div className="flex gap-3">
                <label className="block flex-1">
                  <span className="text-gray-600">Token TTL (min, 5–120)</span>
                  <input type="number" min={5} max={120} value={form.ttlMinutes}
                    onChange={(ev) => setForm({ ...form, ttlMinutes: Number(ev.target.value) || 45 })}
                    className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2" />
                </label>
                <div className="flex-1 pt-6 text-xs text-gray-400">RouterOS v7 only (v6 deferred)</div>
              </div>
            </div>
            <div className="flex gap-2 mt-5">
              <button
                onClick={handleCreate}
                disabled={!form.name.trim()}
                className="flex-1 bg-blue-600 text-white py-2 rounded-lg font-medium hover:bg-blue-700 disabled:opacity-50"
              >
                Create enrollment
              </button>
              <button onClick={() => setWizardOpen(false)} className="px-6 py-2 rounded-lg font-medium bg-gray-200 text-gray-700 hover:bg-gray-300">
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bootstrap script + token */}
      {created && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-2xl w-full max-w-2xl p-6 max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-lg font-bold text-gray-900 flex items-center gap-2">
                <Terminal className="h-5 w-5 text-blue-600" /> Stage 1 — paste into the router terminal
              </h3>
              <button onClick={() => setCreated(null)} className="text-gray-400 hover:text-gray-600"><X className="h-5 w-5" /></button>
            </div>
            {created.warnings.length > 0 && (
              <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 mb-3 text-xs text-amber-800 space-y-1">
                {created.warnings.map((w, i) => <div key={i}>⚠️ {w}</div>)}
              </div>
            )}
            <div className="text-xs text-gray-500 mb-2">
              Token (shown once): <code className="bg-gray-100 px-1 rounded">{created.token}</code>
            </div>
            <div className="flex-1 bg-gray-900 text-green-400 p-4 rounded-lg font-mono text-xs overflow-auto whitespace-pre-wrap mb-4">
              {created.script}
            </div>
            <div className="flex gap-2">
              <button
                onClick={() => { navigator.clipboard.writeText(created.script); alert('Bootstrap script copied'); }}
                className="flex-1 bg-blue-600 text-white py-2 rounded-lg font-medium hover:bg-blue-700 flex items-center justify-center gap-2"
              >
                <Copy className="h-4 w-4" /> Copy script
              </button>
              <button onClick={() => setCreated(null)} className="px-6 py-2 rounded-lg font-medium bg-gray-200 text-gray-700 hover:bg-gray-300">
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
