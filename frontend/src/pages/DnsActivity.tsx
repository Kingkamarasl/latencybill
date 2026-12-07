import { useCallback, useEffect, useMemo, useState } from 'react';
import { Activity, Copy, Globe, RefreshCw, Save, ShieldAlert, Users } from 'lucide-react';
import { getDnsActivity, getDnsActivitySettings, updateDnsActivitySettings } from '@/lib/api';
import type { DnsActivityResponse, DnsActivitySettings } from '@/lib/types';

const DEFAULT_SETTINGS: DnsActivitySettings = {
  enabled: false, retentionDays: 7, syslogPort: 5514, syslogAdvertiseHost: null
};

function buildRouterScript(host: string, port: number) {
  return `:if ([:len [/system logging action find where name="latencybill-dns"]] = 0) do={\n  /system logging action add name=latencybill-dns target=remote remote=${host} remote-port=${port} remote-log-format=syslog\n} else={\n  /system logging action set [find where name="latencybill-dns"] target=remote remote=${host} remote-port=${port} remote-log-format=syslog\n}\n:if ([:len [/system logging find where action="latencybill-dns" and topics="dns,!packet"]] = 0) do={\n  /system logging add topics=dns,!packet action=latencybill-dns\n}`;
}

export default function DnsActivity() {
  const [settings, setSettings] = useState<DnsActivitySettings>(DEFAULT_SETTINGS);
  const [data, setData] = useState<DnsActivityResponse | null>(null);
  const [hours, setHours] = useState(24);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const loadSettings = useCallback(async () => {
    const result = await getDnsActivitySettings();
    setSettings({ ...DEFAULT_SETTINGS, ...result.data });
  }, []);

  const loadActivity = useCallback(async () => {
    try {
      setError('');
      const result = await getDnsActivity({ hours, search: search.trim() || undefined });
      setData(result.data);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not load DNS activity.');
    } finally {
      setLoading(false);
    }
  }, [hours, search]);

  useEffect(() => {
    void Promise.all([loadSettings(), loadActivity()]).catch((err: any) => {
      setError(err.response?.data?.error || 'Could not load DNS monitoring settings.');
      setLoading(false);
    });
  }, [loadSettings, loadActivity]);

  async function saveSettings() {
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const result = await updateDnsActivitySettings({
        enabled: settings.enabled, retentionDays: settings.retentionDays
      });
      setSettings({ ...settings, ...result.data });
      setNotice(settings.enabled
        ? 'DNS collection enabled. Configure each router to send DNS logs to the collector.'
        : 'DNS collection disabled. New events will no longer be stored.');
      await loadActivity();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not save DNS monitoring settings.');
    } finally {
      setSaving(false);
    }
  }

  async function copyScript() {
    const host = settings.syslogAdvertiseHost;
    if (!host) {
      setError('Set DNS_SYSLOG_ADVERTISE_HOST on the server to the private IP reachable by your MikroTik routers.');
      return;
    }
    try {
      await navigator.clipboard.writeText(buildRouterScript(host, settings.syslogPort));
      setNotice('RouterOS DNS logging script copied.');
    } catch {
      setError('Clipboard access failed. Copy the displayed RouterOS script manually.');
    }
  }

  const script = useMemo(() => settings.syslogAdvertiseHost
    ? buildRouterScript(settings.syslogAdvertiseHost, settings.syslogPort)
    : '', [settings.syslogAdvertiseHost, settings.syslogPort]);

  const summary = data?.summary || { total_queries: 0, unique_domains: 0, unique_clients: 0 };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">DNS activity</h1>
          <p className="text-sm text-gray-600">See domain lookups by connected IP and match them to RADIUS subscribers where possible.</p>
        </div>
        <button onClick={() => { setLoading(true); void Promise.all([loadSettings(), loadActivity()]).catch(() => setLoading(false)); }}
          disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
        </button>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700">{notice}</div>}

      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="font-semibold text-gray-900">Collection and retention</h2>
            <p className="mt-1 text-xs text-gray-500">DNS logging is off until you enable it. The router must also be configured to send its DNS log messages.</p>
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
              <input type="checkbox" checked={settings.enabled}
                onChange={(event) => setSettings((current) => ({ ...current, enabled: event.target.checked }))}
                className="rounded border-gray-300 text-blue-600" />
              Enable collection
            </label>
            <label className="text-sm text-gray-700">
              Retain for
              <select value={settings.retentionDays}
                onChange={(event) => setSettings((current) => ({ ...current, retentionDays: Number(event.target.value) }))}
                className="ml-2 rounded-lg border border-gray-300 px-2 py-2">
                {[1, 3, 7, 14, 30].map((days) => <option key={days} value={days}>{days} days</option>)}
              </select>
            </label>
            <button onClick={() => void saveSettings()} disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white p-5">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="font-semibold text-gray-900">Configure MikroTik DNS logging</h2>
            <p className="mt-1 text-xs text-gray-500">Run this script on each router after the collector is reachable through your private network or WireGuard tunnel.</p>
          </div>
          <button onClick={() => void copyScript()} disabled={!script}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-xs text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            <Copy className="h-3.5 w-3.5" /> Copy RouterOS script
          </button>
        </div>
        {script ? <pre className="mt-4 overflow-x-auto rounded-lg bg-slate-950 p-4 text-xs leading-5 text-slate-100">{script}</pre>
          : <div className="mt-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">Set <code>DNS_SYSLOG_ADVERTISE_HOST</code> on the LatencyBill server to its private/WireGuard IP reachable from routers. The collector listens on UDP port {settings.syslogPort}.</div>}
        <div className="mt-3 flex items-start gap-2 text-xs leading-5 text-gray-500">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          Restrict inbound UDP {settings.syslogPort} to known router/WireGuard source IPs. Do not expose the syslog collector broadly to the public internet.
        </div>
      </section>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><Activity className="h-4 w-4" /> DNS queries</div><div className="mt-2 text-2xl font-semibold">{summary.total_queries.toLocaleString()}</div></div>
        <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><Globe className="h-4 w-4" /> Unique domains</div><div className="mt-2 text-2xl font-semibold">{summary.unique_domains.toLocaleString()}</div></div>
        <div className="rounded-xl border border-gray-200 bg-white p-4"><div className="flex items-center gap-2 text-sm text-gray-500"><Users className="h-4 w-4" /> Client IPs</div><div className="mt-2 text-2xl font-semibold">{summary.unique_clients.toLocaleString()}</div></div>
      </div>

      <section className="rounded-xl border border-gray-200 bg-white">
        <div className="flex flex-col gap-3 border-b border-gray-200 p-4 sm:flex-row sm:items-center">
          <input value={search} onChange={(event) => setSearch(event.target.value)}
            placeholder="Search domain, subscriber, IP or router"
            className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          <select value={hours} onChange={(event) => setHours(Number(event.target.value))}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
            <option value={1}>Last hour</option>
            <option value={6}>Last 6 hours</option>
            <option value={24}>Last 24 hours</option>
            <option value={168}>Last 7 days</option>
            <option value={720}>Last 30 days</option>
          </select>
        </div>

        <div className="grid gap-0 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="border-b border-gray-200 p-4 xl:border-b-0 xl:border-r">
            <h3 className="mb-3 font-semibold text-gray-900">Top queried domains</h3>
            {!data?.topDomains.length ? <p className="text-sm text-gray-500">No DNS events in this time window.</p> :
              <div className="space-y-2">
                {data.topDomains.map((item) => (
                  <button key={item.domain} onClick={() => setSearch(item.domain)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg px-2 py-2 text-left hover:bg-gray-50">
                    <span className="truncate text-sm font-medium text-gray-800">{item.domain}</span>
                    <span className="shrink-0 text-xs text-gray-500">{item.query_count.toLocaleString()} queries · {item.unique_clients} clients</span>
                  </button>
                ))}
              </div>}
          </div>

          <div className="p-4">
            <div className="mb-3 flex items-center justify-between"><h3 className="font-semibold text-gray-900">Recent DNS lookups</h3><span className="text-xs text-gray-500">Up to 500 events</span></div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] text-left">
                <thead className="bg-gray-50 text-xs uppercase text-gray-500"><tr><th className="px-3 py-2">Time</th><th className="px-3 py-2">Domain</th><th className="px-3 py-2">Subscriber / IP</th><th className="px-3 py-2">Router</th><th className="px-3 py-2">Type</th></tr></thead>
                <tbody className="divide-y divide-gray-100">
                  {loading ? <tr><td colSpan={5} className="py-8 text-center text-sm text-gray-500">Loading DNS events…</td></tr>
                    : !data?.events.length ? <tr><td colSpan={5} className="py-8 text-center text-sm text-gray-500">{settings.enabled ? 'No DNS events received yet. Configure router logging above.' : 'Enable DNS collection to start storing events.'}</td></tr>
                    : data.events.map((event) => (
                      <tr key={event.id}>
                        <td className="whitespace-nowrap px-3 py-2 text-xs text-gray-600">{new Date(event.event_at).toLocaleString()}</td>
                        <td className="max-w-[220px] truncate px-3 py-2 text-sm font-medium text-gray-800">{event.domain}</td>
                        <td className="px-3 py-2"><div className="text-sm text-gray-800">{event.username || 'Unmatched IP'}</div><div className="font-mono text-xs text-gray-500">{event.client_ip}</div></td>
                        <td className="px-3 py-2 text-xs text-gray-600">{event.device_name}</td>
                        <td className="px-3 py-2 text-xs text-gray-600">{event.query_type}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <p className="text-xs leading-5 text-gray-500">These are DNS lookups, not proof that a website was opened. They do not reveal HTTPS page paths, page contents, or reliably identify every application. Encrypted DNS (DoH/DoT), VPNs, cached lookups and apps that use hard-coded IPs can reduce visibility. Use this feature transparently and only for legitimate network administration.</p>
    </div>
  );
}
