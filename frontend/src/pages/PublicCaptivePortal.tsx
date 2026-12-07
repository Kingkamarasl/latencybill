import { useEffect, useMemo, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { AlertCircle, Loader2, Wifi } from 'lucide-react';
import { getPublicCaptivePortalConfig } from '@/lib/api';
import type { PublicCaptivePortalConfig } from '@/lib/types';

function safeRouterUrl(value: string | null, base: string): string | null {
  if (!value) return null;
  try {
    const parsed = new URL(value, base);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export default function PublicCaptivePortal() {
  const { subdomain = '' } = useParams();
  const [searchParams] = useSearchParams();
  const [config, setConfig] = useState<PublicCaptivePortalConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const routerLoginUrl = useMemo(
    () => safeRouterUrl(searchParams.get('link-login-only'), window.location.origin),
    [searchParams]
  );
  const destinationUrl = useMemo(
    () => safeRouterUrl(searchParams.get('link-orig'), window.location.origin),
    [searchParams]
  );
  const trustedLoginUrl = useMemo(() => {
    if (!routerLoginUrl || !config) return null;
    try {
      const origin = new URL(routerLoginUrl).origin;
      return (config.allowedLoginOrigins || []).includes(origin) ? routerLoginUrl : null;
    } catch {
      return null;
    }
  }, [routerLoginUrl, config]);
  const routerError = searchParams.get('error');
  const initialUsername = searchParams.get('username') || '';
  const hasChapChallenge = Boolean(searchParams.get('chap-id') || searchParams.get('chap-challenge'));

  useEffect(() => {
    let active = true;
    getPublicCaptivePortalConfig(subdomain)
      .then((result) => { if (active) setConfig(result.data); })
      .catch((err: any) => {
        if (active) setLoadError(err.response?.data?.error || 'This Wi-Fi portal is not available.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [subdomain]);

  if (loading) {
    return <div className="grid min-h-screen place-items-center bg-slate-950 text-white"><Loader2 className="h-7 w-7 animate-spin" /></div>;
  }
  if (loadError || !config) {
    return <div className="grid min-h-screen place-items-center bg-slate-950 px-4 text-center text-white"><div><AlertCircle className="mx-auto mb-3 h-8 w-8 text-amber-400" /><p>{loadError || 'Portal unavailable'}</p></div></div>;
  }

  const backgroundStyle = config.backgroundUrl
    ? { backgroundImage: `linear-gradient(135deg, rgba(15,23,42,.90), rgba(15,23,42,.72)), url("${config.backgroundUrl}")` }
    : undefined;

  return (
    <main className="relative flex min-h-screen items-center justify-center bg-slate-950 bg-cover bg-center px-4 py-10" style={backgroundStyle}>
      <section className="w-full max-w-md overflow-hidden rounded-2xl bg-white shadow-2xl">
        <div className="px-7 pb-6 pt-8 text-center">
          {config.logoUrl ? <img src={config.logoUrl} alt={config.tenantName} className="mx-auto mb-5 max-h-16 max-w-48 object-contain" /> :
            <div className="mx-auto mb-5 grid h-14 w-14 place-items-center rounded-2xl text-white" style={{ backgroundColor: config.primaryColor }}><Wifi className="h-7 w-7" /></div>}
          <h1 className="text-2xl font-bold text-gray-900">{config.title}</h1>
          <p className="mt-2 text-sm leading-6 text-gray-600">{config.welcomeMessage}</p>
        </div>

        {!routerLoginUrl ? (
          <div className="mx-6 mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            This page was opened without a valid MikroTik hotspot login address. Connect to the Wi-Fi network again or contact the network administrator.
          </div>
        ) : !trustedLoginUrl ? (
          <div className="mx-6 mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            This router login address has not been approved by the network administrator. For your security, credentials will not be submitted. Contact the network administrator.
          </div>
        ) : hasChapChallenge ? (
          <div className="mx-6 mb-6 rounded-lg border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">
            This hotspot is requesting CHAP authentication. Configure the MikroTik hotspot profile for HTTPS/PAP login for this hosted portal, then reconnect.
          </div>
        ) : (
          <form method="post" action={trustedLoginUrl} className="space-y-4 px-7 pb-7">
            {routerError && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{routerError}</div>}
            <input type="hidden" name="dst" value={destinationUrl || ''} />
            <input type="hidden" name="popup" value="true" />
            <label className="block text-sm font-medium text-gray-700">
              Username
              <input name="username" type="text" autoComplete="username" defaultValue={initialUsername} required
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-3 text-base outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                placeholder="Enter your Wi-Fi username" />
            </label>
            <label className="block text-sm font-medium text-gray-700">
              Password
              <input name="password" type="password" autoComplete="current-password" required
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-3 text-base outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100"
                placeholder="Enter your password" />
            </label>
            {config.termsText && (
              <label className="flex items-start gap-2 text-xs leading-5 text-gray-600">
                <input type="checkbox" required className="mt-1 rounded border-gray-300" />
                <span>I agree to the network terms and conditions.</span>
              </label>
            )}
            <button type="submit" className="w-full rounded-lg px-4 py-3 text-sm font-semibold text-white shadow-sm transition-opacity hover:opacity-90"
              style={{ backgroundColor: config.primaryColor }}>
              Connect to Wi-Fi
            </button>
            {config.termsText && <details className="rounded-lg bg-gray-50 p-3 text-xs text-gray-600"><summary className="cursor-pointer font-semibold">Read network terms</summary><p className="mt-2 whitespace-pre-wrap">{config.termsText}</p></details>}
          </form>
        )}

        <footer className="border-t border-gray-100 bg-gray-50 px-7 py-4 text-center text-xs text-gray-500">
          <div>{config.tenantName}</div>
          {config.supportContact && <div className="mt-1">Support: {config.supportContact}</div>}
        </footer>
      </section>
    </main>
  );
}
