import { useEffect, useState } from 'react';
import { api } from '../lib/api';

interface PaymentIntegration {
  id: string;
  provider: string;
  enabled: boolean;
  currency: string;
  secretKeyConfigured: boolean;
  webhookSecretConfigured: boolean;
  createdAt: string;
  updatedAt: string;
}

export default function PaymentIntegrations() {
  const [integration, setIntegration] = useState<PaymentIntegration | null>(null);
  const [currency, setCurrency] = useState('USD');
  const [enabled, setEnabled] = useState(false);
  const [secretKey, setSecretKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = async () => {
    try {
      setLoading(true);
      const result = await api<{ integrations: PaymentIntegration[] }>('/integrations/payments');
      const stripe = result.integrations.find((item) => item.provider === 'stripe') || null;
      setIntegration(stripe);
      if (stripe) {
        setCurrency(stripe.currency);
        setEnabled(stripe.enabled);
      }
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load payment integrations');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void load(); }, []);

  const save = async (nextEnabled = enabled) => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      const body: Record<string, unknown> = { currency, enabled: nextEnabled };
      if (secretKey.trim()) body.secretKey = secretKey.trim();
      if (webhookSecret.trim()) body.webhookSecret = webhookSecret.trim();
      await api('/integrations/payments/stripe', { method: 'PUT', body });
      setSecretKey('');
      setWebhookSecret('');
      setMessage('Stripe configuration saved. Secret values are not displayed again.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save payment integration');
    } finally {
      setSaving(false);
    }
  };

  const disable = async () => {
    setSaving(true);
    setError(null);
    setMessage(null);
    try {
      await api('/integrations/payments/stripe/disable', { method: 'POST', body: {} });
      setEnabled(false);
      setMessage('Stripe integration disabled. Stored credentials were retained for a later re-enable.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not disable Stripe');
    } finally {
      setSaving(false);
    }
  };

  if (loading) return <div className="container muted">Loading payment integrations…</div>;

  return (
    <>
      <div className="panel spread">
        <div>
          <h2 style={{ margin: 0 }}>Payment Integrations</h2>
          <p className="muted">Platform-owned provider credentials and defaults. Tenant administrators cannot view or change these values.</p>
        </div>
        <button onClick={() => void load()} disabled={saving}>Refresh</button>
      </div>

      {error && <div className="panel error">{error}</div>}
      {message && <div className="panel"><span className="badge ok">{message}</span></div>}

      <div className="panel">
        <div className="spread">
          <h3>Stripe</h3>
          <span className={enabled ? 'badge ok' : 'badge muted'}>{enabled ? 'Enabled' : 'Disabled'}</span>
        </div>
        <p className="muted">Configure Stripe API credentials and webhook signing secret. Values are encrypted at rest and are never returned by the API.</p>

        <label>Checkout currency</label>
        <input value={currency} maxLength={3} onChange={(e) => setCurrency(e.target.value.toUpperCase())} placeholder="USD" />

        <label>Stripe secret key {integration?.secretKeyConfigured ? '(configured — leave blank to keep current)' : ''}</label>
        <input type="password" autoComplete="new-password" value={secretKey} onChange={(e) => setSecretKey(e.target.value)} placeholder="sk_live_…" />

        <label>Webhook signing secret {integration?.webhookSecretConfigured ? '(configured — leave blank to keep current)' : ''}</label>
        <input type="password" autoComplete="new-password" value={webhookSecret} onChange={(e) => setWebhookSecret(e.target.value)} placeholder="whsec_…" />

        <p className="muted">
          Encryption requires CREDS_ENC_KEY on the server. The deployment must also include the Stripe Node SDK. Use separate test and live credentials, and register the webhook endpoint with Stripe before enabling live payments.
        </p>

        <div className="spread">
          <span className="muted">
            API key: {integration?.secretKeyConfigured ? 'Stored' : 'Not configured'} · Webhook secret: {integration?.webhookSecretConfigured ? 'Stored' : 'Not configured'}
          </span>
          <div>
            <button className="primary" disabled={saving} onClick={() => void save(true)}>{saving ? 'Saving…' : 'Save and enable'}</button>
            {enabled && <button disabled={saving} onClick={() => void disable()}>Disable</button>}
            {!enabled && <button disabled={saving} onClick={() => void save(false)}>Save without enabling</button>}
          </div>
        </div>
      </div>
    </>
  );
}
