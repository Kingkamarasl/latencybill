import { useEffect, useMemo, useState } from 'react';
import { Download, Plus, Save, ShieldCheck, Trash2, Users, Pencil, RotateCcw } from 'lucide-react';
import {
  assignCustomerNetworkPolicy, createNetworkPolicy, deleteNetworkPolicy,
  getNetworkPolicyRouterScript, listCustomers, listDevices, listNetworkPolicies, updateNetworkPolicy
} from '@/lib/api';
import type { Customer, Device, NetworkPolicy } from '@/lib/types';

const PRESETS: Record<string, { label: string; domains: string[] }> = {
  social: {
    label: 'Social media starter list',
    domains: ['facebook.com', 'fbcdn.net', 'fbsbx.com', 'instagram.com', 'cdninstagram.com', 'whatsapp.com', 'whatsapp.net', 'tiktok.com', 'tiktokcdn.com', 'tiktokv.com', 'x.com', 'twitter.com', 'twimg.com', 'snapchat.com', 'sc-cdn.net']
  },
  video: {
    label: 'Video streaming starter list',
    domains: ['youtube.com', 'youtubei.googleapis.com', 'youtu.be', 'ytimg.com', 'googlevideo.com', 'netflix.com', 'nflxvideo.net', 'nflximg.net', 'nflxso.net', 'nflxext.com']
  },
  gaming: {
    label: 'Gaming starter list',
    domains: ['roblox.com', 'rbxcdn.com', 'steampowered.com', 'steamcommunity.com', 'steamcontent.com', 'epicgames.com', 'playstation.com', 'xbox.com', 'xboxlive.com']
  }
};

function parseDomains(value: string) {
  return [...new Set(value.split(/[\n,;]+/).map((item) => item.trim().toLowerCase().replace(/\.$/, '')).filter(Boolean))];
}

export default function NetworkPolicies() {
  const [policies, setPolicies] = useState<NetworkPolicy[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [preset, setPreset] = useState('');
  const [form, setForm] = useState({ name: '', description: '', domains: '' });
  const [customerId, setCustomerId] = useState('');
  const [policyId, setPolicyId] = useState('');

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [policyResult, customerResult, deviceResult] = await Promise.all([listNetworkPolicies(), listCustomers(), listDevices()]);
      setPolicies(policyResult.data);
      setCustomers(customerResult.data);
      setDevices(deviceResult.data.filter((device) => device.is_active));
      setDeviceId((current) => current || deviceResult.data.find((device) => device.is_active)?.id || '');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not load network policies.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  const domainCount = useMemo(() => parseDomains(form.domains).length, [form.domains]);

  function startEdit(policy: NetworkPolicy) {
    setEditingId(policy.id);
    setForm({
      name: policy.name,
      description: policy.description || '',
      domains: (policy.blocked_domains || []).join('\n')
    });
    setPreset('');
  }

  function resetForm() {
    setEditingId(null);
    setForm({ name: '', description: '', domains: '' });
    setPreset('');
  }

  function addPreset() {
    if (!preset) return;
    const existing = parseDomains(form.domains);
    const merged = [...new Set([...existing, ...PRESETS[preset].domains])];
    setForm((current) => ({ ...current, domains: merged.join('\n') }));
    setPreset('');
  }

  async function savePolicy(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const payload = { name: form.name.trim(), description: form.description.trim(), blockedDomains: parseDomains(form.domains) };
      if (editingId) {
        await updateNetworkPolicy(editingId, payload);
        setNotice('Network policy updated. Download and re-apply the router script to synchronize the changes.');
      } else {
        await createNetworkPolicy(payload);
        setNotice('Network policy created. Download and apply the router script to enable enforcement.');
      }
      resetForm();
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not save network policy.');
    } finally {
      setSaving(false);
    }
  }

  async function removePolicy(policy: NetworkPolicy) {
    if (!confirm(`Delete policy "${policy.name}"? It must be unassigned from all customers first.`)) return;
    setError('');
    try {
      await deleteNetworkPolicy(policy.id);
      setNotice('Policy deleted. Re-apply the router script to remove its old firewall rules.');
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not delete policy.');
    }
  }

  async function assignPolicy(event: React.FormEvent) {
    event.preventDefault();
    if (!customerId) return;
    const selectedCustomer = customers.find((customer) => customer.id === customerId);
    if (!confirm(`Change network policy for ${selectedCustomer?.username || 'this customer'}? Any active sessions will be disconnected so the new RADIUS policy can take effect after reconnect.`)) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const result = await assignCustomerNetworkPolicy(customerId, policyId || null);
      setNotice(`Policy updated. ${result.data.sessionsDisconnected} session(s) disconnected; ${result.data.sessionsFailed} not acknowledged. Apply the router script before expecting domain restrictions to work.`);
      await load();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not assign customer policy.');
    } finally {
      setSaving(false);
    }
  }

  async function downloadRouterScript() {
    if (!deviceId) { setError('Select an active router first.'); return; }
    setError('');
    try {
      const response = await getNetworkPolicyRouterScript(deviceId);
      const blob = new Blob([response.data], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'latencybill-network-policy.rsc';
      anchor.click();
      URL.revokeObjectURL(url);
      setNotice('RouterOS policy script generated. Review and apply it to each tenant router.');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not generate RouterOS policy script.');
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Network policies</h1>
          <p className="text-sm text-gray-600">Create domain restrictions and assign them to individual subscribers through RADIUS.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select value={deviceId} onChange={(event) => setDeviceId(event.target.value)} disabled={loading || !devices.length}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
            <option value="">Select target router</option>
            {devices.map((device) => <option key={device.id} value={device.id}>{device.name}</option>)}
          </select>
          <button onClick={() => void downloadRouterScript()} disabled={loading || !deviceId}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
            <Download className="h-4 w-4" /> Generate RouterOS script
          </button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">{notice}</div>}

      <section className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <div className="font-semibold">Router requirements and limitations</div>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li>Designed for MikroTik RouterOS 7.x DNS static FWD address-list rules.</li>
          <li>Before applying, configure router DNS for LAN clients and protect UDP/TCP 53 on the WAN input chain. The generated script refuses to run if <code>allow-remote-requests</code> is disabled; it does not open DNS or alter DHCP settings.</li>
          <li>Clients must use the router DNS. This does not reliably block DoH, VPNs, direct-IP traffic or every application endpoint.</li>
          <li>Domain matching is approximate. Shared CDNs may cause unrelated services to be affected. Review the script and test on one router first.</li>
          <li>After assignment, active sessions are disconnected so the next RADIUS login receives the policy address-list attribute.</li>
        </ul>
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section className="rounded-xl border border-gray-200 bg-white p-5">
          <h2 className="mb-4 font-semibold text-gray-900">{editingId ? 'Edit network policy' : 'Create network policy'}</h2>
          <form onSubmit={savePolicy} className="space-y-4">
            <label className="block text-sm font-medium text-gray-700">Policy name
              <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })}
                maxLength={80} required placeholder="e.g. School hours restrictions"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <label className="block text-sm font-medium text-gray-700">Description
              <input value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })}
                maxLength={500} placeholder="Optional notes for administrators"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-sm font-medium text-gray-700">Blocked domains</label>
                <span className="text-xs text-gray-500">{domainCount}/100</span>
              </div>
              <textarea value={form.domains} onChange={(event) => setForm({ ...form, domains: event.target.value })}
                rows={8} placeholder={'facebook.com\ninstagram.com\ntiktok.com'}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 font-mono text-sm" />
              <p className="mt-1 text-xs text-gray-500">One domain per line. Subdomains are included by RouterOS match-subdomain. Do not enter URLs or wildcard patterns.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <select value={preset} onChange={(event) => setPreset(event.target.value)}
                className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm">
                <option value="">Add a starter domain list…</option>
                {Object.entries(PRESETS).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
              </select>
              <button type="button" onClick={addPreset} disabled={!preset}
                className="rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-700 disabled:opacity-40">Add list</button>
            </div>
            <div className="flex gap-2">
              <button type="submit" disabled={saving || !form.name.trim()}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                {editingId ? <Save className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                {saving ? 'Saving…' : editingId ? 'Save policy' : 'Create policy'}
              </button>
              {editingId && <button type="button" onClick={resetForm} className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700"><RotateCcw className="h-4 w-4" /> Cancel edit</button>}
            </div>
          </form>
        </section>

        <section className="rounded-xl border border-gray-200 bg-white p-5">
          <h2 className="mb-4 font-semibold text-gray-900">Assign policy to subscriber</h2>
          <form onSubmit={assignPolicy} className="space-y-4">
            <label className="block text-sm font-medium text-gray-700">Customer
              <select required value={customerId} onChange={(event) => {
                setCustomerId(event.target.value);
                const customer = customers.find((item) => item.id === event.target.value);
                setPolicyId(customer?.network_policy_id || '');
              }} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2">
                <option value="">Select customer</option>
                {customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.username} — {customer.status}</option>)}
              </select>
            </label>
            <label className="block text-sm font-medium text-gray-700">Network policy
              <select value={policyId} onChange={(event) => setPolicyId(event.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2">
                <option value="">No policy / unrestricted by this feature</option>
                {policies.map((policy) => <option key={policy.id} value={policy.id}>{policy.name} ({policy.blocked_domains.length} domains)</option>)}
              </select>
            </label>
            <button type="submit" disabled={saving || !customerId}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-900 disabled:opacity-50">
              <Users className="h-4 w-4" /> {saving ? 'Applying…' : 'Assign and reconnect'}
            </button>
          </form>
          <p className="mt-3 text-xs leading-5 text-gray-500">Changing a subscriber policy disconnects current sessions where the router acknowledges the request. If disconnect is not acknowledged, the old session may keep its previous policy until it reconnects.</p>
        </section>
      </div>

      <section className="rounded-xl border border-gray-200 bg-white">
        <div className="flex items-center justify-between border-b border-gray-200 p-4">
          <h2 className="font-semibold text-gray-900">Saved network policies</h2>
          <span className="text-xs text-gray-500">{policies.length} policies</span>
        </div>
        {loading ? <p className="p-8 text-center text-sm text-gray-500">Loading policies…</p>
          : !policies.length ? <p className="p-8 text-center text-sm text-gray-500">No policies created yet.</p>
          : <div className="divide-y divide-gray-100">
            {policies.map((policy) => (
              <div key={policy.id} className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><h3 className="font-medium text-gray-900">{policy.name}</h3><span className="rounded-full bg-blue-50 px-2 py-0.5 text-xs text-blue-700">Revision {policy.revision}</span></div>
                  {policy.description && <p className="mt-1 text-sm text-gray-600">{policy.description}</p>}
                  <p className="mt-1 text-xs text-gray-500">{policy.blocked_domains.length} blocked domains · {policy.assigned_customer_count || 0} assigned customers · RADIUS list <code>{policy.address_list_name}</code></p>
                  <p className="mt-1 truncate text-xs text-gray-500">{policy.blocked_domains.slice(0, 8).join(', ')}{policy.blocked_domains.length > 8 ? ', …' : ''}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <button onClick={() => startEdit(policy)} className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-3 py-2 text-xs text-gray-700 hover:bg-gray-50"><Pencil className="h-3.5 w-3.5" /> Edit</button>
                  <button onClick={() => void removePolicy(policy)} disabled={(policy.assigned_customer_count || 0) > 0}
                    className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-2 text-xs text-red-700 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40"><Trash2 className="h-3.5 w-3.5" /> Delete</button>
                </div>
              </div>
            ))}
          </div>}
      </section>

      <div className="flex items-start gap-2 text-xs leading-5 text-gray-500">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" />
        Domain policies use RouterOS DNS static FWD entries and firewall address lists. The RADIUS server sends the subscriber's policy list on the next authentication. The generated script is a manual, review-before-apply step; LatencyBill does not execute firewall commands on your routers.
      </div>
    </div>
  );
}
