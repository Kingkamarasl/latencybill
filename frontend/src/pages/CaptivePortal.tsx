import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, RefreshCw, Save, Wifi } from 'lucide-react';
import { getCaptivePortalSettings, updateCaptivePortalSettings } from '@/lib/api';
import type { CaptivePortalSettings } from '@/lib/types';

const DEFAULTS: CaptivePortalSettings = {
  enabled: false,
  title: 'Wi-Fi access',
  welcomeMessage: 'Sign in to connect to the internet.',
  logoUrl: '',
  backgroundUrl: '',
  primaryColor: '#2563EB',
  termsText: '',
  supportContact: '',
  allowedLoginOrigins: []
};

export default function CaptivePortal() {
  const [settings, setSettings] = useState<CaptivePortalSettings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  async function load() {
    setError('');
    try {
      const result = await getCaptivePortalSettings();
      setSettings({ ...DEFAULTS, ...result.data });
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not load captive portal settings.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  function update<K extends keyof CaptivePortalSettings>(key: K, value: CaptivePortalSettings[K]) {
    setSettings((current) => ({ ...current, [key]: value }));
  }

  async function save(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError('');
    setSuccess('');
    try {
      const result = await updateCaptivePortalSettings(settings);
      setSettings({ ...DEFAULTS, ...result.data, portalUrl: settings.portalUrl });
      setSuccess('Captive portal settings saved.');
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not save captive portal settings.');
    } finally {
      setSaving(false);
    }
  }

  async function copyPortalUrl() {
    if (!settings.portalUrl) return;
    try {
      await navigator.clipboard.writeText(settings.portalUrl);
      setSuccess('Portal URL copied.');
    } catch {
      setError('Could not copy automatically. Select and copy the portal URL.');
    }
  }

  if (loading) return <div className="p-8 text-sm text-gray-500">Loading captive portal settings…</div>;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Captive portal</h1>
          <p className="text-sm text-gray-600">Customize the Wi-Fi login page shown to subscribers and guests.</p>
        </div>
        <button onClick={() => void load()} className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {success && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{success}</div>}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <form onSubmit={save} className="space-y-5 rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between border-b border-gray-100 pb-4">
            <div>
              <h2 className="font-semibold text-gray-900">Portal appearance</h2>
              <p className="text-xs text-gray-500">Changes apply to the public portal for this ISP tenant.</p>
            </div>
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700">
              <input type="checkbox" checked={settings.enabled}
                onChange={(event) => update('enabled', event.target.checked)}
                className="rounded border-gray-300 text-blue-600 focus:ring-blue-500" />
              Enabled
            </label>
          </div>

          <label className="block text-sm font-medium text-gray-700">
            Portal title
            <input value={settings.title} maxLength={120} required
              onChange={(event) => update('title', event.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>

          <label className="block text-sm font-medium text-gray-700">
            Welcome message
            <textarea value={settings.welcomeMessage} maxLength={500} required rows={3}
              onChange={(event) => update('welcomeMessage', event.target.value)}
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="block text-sm font-medium text-gray-700">
              Logo URL (HTTPS)
              <input type="url" value={settings.logoUrl || ''}
                onChange={(event) => update('logoUrl', event.target.value)}
                placeholder="https://example.com/logo.png"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <label className="block text-sm font-medium text-gray-700">
              Background image URL (HTTPS)
              <input type="url" value={settings.backgroundUrl || ''}
                onChange={(event) => update('backgroundUrl', event.target.value)}
                placeholder="https://example.com/background.jpg"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="block text-sm font-medium text-gray-700">
              Primary color
              <div className="mt-1 flex items-center gap-3">
                <input type="color" value={settings.primaryColor}
                  onChange={(event) => update('primaryColor', event.target.value.toUpperCase())}
                  className="h-10 w-14 cursor-pointer rounded border border-gray-300 bg-white p-1" />
                <input value={settings.primaryColor} maxLength={7}
                  onChange={(event) => update('primaryColor', event.target.value.toUpperCase())}
                  className="w-32 rounded-lg border border-gray-300 px-3 py-2 font-mono" />
              </div>
            </label>
            <label className="block text-sm font-medium text-gray-700">
              Support contact
              <input value={settings.supportContact || ''} maxLength={120}
                onChange={(event) => update('supportContact', event.target.value)}
                placeholder="Phone, email or WhatsApp contact"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
          </div>

          <label className="block text-sm font-medium text-gray-700">
            Trusted RouterOS login origins (HTTPS)
            <input value={(settings.allowedLoginOrigins || []).join(', ')}
              onChange={(event) => update('allowedLoginOrigins', event.target.value.split(',').map((item) => item.trim()).filter(Boolean))}
              placeholder="https://10.10.0.1, https://wifi.example.com"
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            <span className="mt-1 block text-xs font-normal text-gray-500">Only these exact HTTPS origins can receive subscriber login credentials. Add the origin used by the MikroTik Hotspot login page.</span>
          </label>

          <label className="block text-sm font-medium text-gray-700">
            Terms and conditions
            <textarea value={settings.termsText || ''} maxLength={5000} rows={5}
              onChange={(event) => update('termsText', event.target.value)}
              placeholder="Optional terms customers must read before connecting."
              className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
          </label>

          <div className="flex justify-end border-t border-gray-100 pt-4">
            <button type="submit" disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              <Save className="h-4 w-4" /> {saving ? 'Saving…' : 'Save portal settings'}
            </button>
          </div>
        </form>

        <aside className="space-y-4">
          <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
            <div className="relative flex min-h-[390px] flex-col items-center justify-center bg-slate-900 bg-cover bg-center p-6 text-center"
              style={{
                backgroundImage: settings.backgroundUrl ? `linear-gradient(#0f172a88,#0f172acc), url("${settings.backgroundUrl}")` : undefined
              }}>
              {settings.logoUrl ? <img src={settings.logoUrl} alt="Portal logo" className="mb-4 max-h-16 max-w-40 object-contain" /> :
                <div className="mb-4 rounded-xl bg-white/10 p-3"><Wifi className="h-8 w-8 text-white" /></div>}
              <h3 className="text-xl font-bold text-white">{settings.title || 'Wi-Fi access'}</h3>
              <p className="mt-2 max-w-xs text-sm text-slate-200">{settings.welcomeMessage}</p>
              <div className="mt-6 w-full max-w-xs space-y-3 rounded-xl bg-white p-4 text-left shadow-xl">
                <div className="h-9 rounded-md border border-gray-200 px-3 py-2 text-xs text-gray-400">Username</div>
                <div className="h-9 rounded-md border border-gray-200 px-3 py-2 text-xs text-gray-400">Password</div>
                <div className="rounded-md px-3 py-2 text-center text-sm font-semibold text-white" style={{ backgroundColor: settings.primaryColor }}>Connect to Wi-Fi</div>
                <p className="text-center text-[10px] text-gray-500">Preview only — credentials are submitted directly to the MikroTik hotspot.</p>
              </div>
              {settings.supportContact && <p className="mt-4 text-xs text-white/80">Need help? {settings.supportContact}</p>}
            </div>
          </div>

          {settings.portalUrl && (
            <div className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <div className="text-sm font-semibold text-gray-900">Public portal URL</div>
              <div className="mt-2 break-all rounded-lg bg-gray-50 p-2 text-xs text-gray-700">{settings.portalUrl}</div>
              <div className="mt-3 flex gap-2">
                <button type="button" onClick={() => void copyPortalUrl()} className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-xs text-gray-700 hover:bg-gray-50">
                  <Copy className="h-3.5 w-3.5" /> Copy URL
                </button>
                <a href={settings.portalUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-xs text-gray-700 hover:bg-gray-50">
                  <ExternalLink className="h-3.5 w-3.5" /> Preview
                </a>
              </div>
            </div>
          )}

          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs leading-5 text-amber-800">
            The portal page sends the entered username and password to the MikroTik hotspot login URL supplied by RouterOS. LatencyBill does not receive or store those credentials. Use HTTPS for the portal and configure the hotspot profile for a secure login method.
          </div>
        </aside>
      </div>
    </div>
  );
}
