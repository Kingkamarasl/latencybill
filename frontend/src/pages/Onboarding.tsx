import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { listDevices, listPlans, createPlan, getFeatureFlags } from '@/lib/api';
import { v2Me } from '@/lib/api-v2';
import { Router, CreditCard, MonitorSmartphone, Wallet, CheckCircle2, Circle, RefreshCw, ArrowRight } from 'lucide-react';

interface StepState {
  hasRouter: boolean;
  hasPlan: boolean;
  flags: Record<string, boolean>;
  tenantName: string;
  trialEnds: string | null;
}

function StepIcon({ complete }: { complete: boolean }) {
  return complete
    ? <CheckCircle2 className="h-6 w-6 text-green-500 shrink-0" />
    : <Circle className="h-6 w-6 text-gray-300 shrink-0" />;
}

export default function Onboarding() {
  const navigate = useNavigate();
  const [state, setState] = useState<StepState | null>(null);
  const [planForm, setPlanForm] = useState({ name: '', price: '', download: '', upload: '' });
  const [planError, setPlanError] = useState('');
  const [creatingPlan, setCreatingPlan] = useState(false);

  const refresh = useCallback(async () => {
    const [devices, plans, flags, me] = await Promise.all([
      listDevices().catch(() => ({ data: [] })),
      listPlans().catch(() => ({ data: [] })),
      getFeatureFlags().catch(() => ({ data: {} })),
      v2Me().catch(() => null),
    ]);
    setState({
      hasRouter: (devices.data as any[]).length > 0,
      hasPlan: (plans.data as any[]).length > 0,
      flags: (flags.data as Record<string, boolean>) || {},
      tenantName: me?.data?.tenant?.name || 'Your workspace',
      trialEnds: me?.data?.tenant?.trial_ends_at || null,
    });
  }, []);

  useEffect(() => {
    // Refresh server-backed onboarding state after mount.
    // oxlint-disable-next-line react/set-state-in-effect
    refresh();
  }, [refresh]);

  const handleCreatePlan = async (e: React.FormEvent) => {
    e.preventDefault();
    setPlanError('');
    setCreatingPlan(true);
    try {
      await createPlan({
        name: planForm.name,
        price: parseFloat(planForm.price),
        currency: 'USD',
        billing_cycle: 'monthly',
        speed_download_kbps: parseInt(planForm.download, 10) * 1024,
        speed_upload_kbps: parseInt(planForm.upload, 10) * 1024,
      });
      setPlanForm({ name: '', price: '', download: '', upload: '' });
      await refresh();
    } catch (err: any) {
      setPlanError(err.response?.data?.error || 'Could not create the plan');
    } finally {
      setCreatingPlan(false);
    }
  };

  if (!state) {
    return <div className="text-gray-500 text-sm">Loading onboarding...</div>;
  }

  const done = state.hasRouter && state.hasPlan;

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900">Welcome to NetBill 👋</h1>
        <p className="text-gray-600 text-sm mt-1">
          {state.tenantName}
          {state.trialEnds && <> — trial until {new Date(state.trialEnds).toLocaleDateString()}</>}
        </p>
      </div>

      {done && (
        <div className="bg-green-50 border border-green-200 rounded-lg p-4 flex items-center justify-between">
          <div className="text-sm text-green-800">
            <strong>You're all set!</strong> Your router and first plan are configured.
          </div>
          <button onClick={() => navigate('/dashboard')}
            className="flex items-center gap-1 text-sm font-medium text-green-700 hover:text-green-900">
            Go to dashboard <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Step 1: first router */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <div className="flex items-start gap-4">
          <StepIcon complete={state.hasRouter} />
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <Router className="h-4 w-4 text-gray-400" />
              <h2 className="font-semibold text-gray-900">1. Add your first router</h2>
            </div>
            <p className="text-sm text-gray-600 mt-1">
              {state.flags.router_adoption
                ? 'Use the guided adoption flow: generate an enrollment token, paste one script into your RouterOS v7 router, done — RADIUS, hotspot/PPPoE and (for NAT/CGNAT) the WireGuard tunnel are configured automatically.'
                : 'Register your MikroTik router and use the generated setup script to point it at this billing server (RADIUS auth/acct + CoA).'}
            </p>
            <div className="mt-3 flex items-center gap-3">
              <button
                onClick={() => navigate(state.flags.router_adoption ? '/adoption' : '/devices')}
                className="px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700"
              >
                {state.flags.router_adoption ? 'Adopt a router' : 'Register a device'}
              </button>
              <button onClick={refresh} className="flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700">
                <RefreshCw className="h-3.5 w-3.5" /> Refresh
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Step 2: first plan */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <div className="flex items-start gap-4">
          <StepIcon complete={state.hasPlan} />
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-gray-400" />
              <h2 className="font-semibold text-gray-900">2. Create a tariff plan</h2>
            </div>
            <p className="text-sm text-gray-600 mt-1">
              Plans define the speed and price your customers subscribe to. Rate limits are pushed
              to the router via RADIUS (Mikrotik-Rate-Limit) at login and live-updated via CoA.
            </p>
            {!state.hasPlan && (
              <form onSubmit={handleCreatePlan} className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input required placeholder="Plan name (e.g. Home 20M)" value={planForm.name}
                  onChange={(e) => setPlanForm((f) => ({ ...f, name: e.target.value }))}
                  className="px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 outline-none sm:col-span-2" />
                <input required type="number" min="0" step="0.01" placeholder="Monthly price (USD)" value={planForm.price}
                  onChange={(e) => setPlanForm((f) => ({ ...f, price: e.target.value }))}
                  className="px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 outline-none" />
                <div className="grid grid-cols-2 gap-3">
                  <input required type="number" min="1" placeholder="Down Mbps" value={planForm.download}
                    onChange={(e) => setPlanForm((f) => ({ ...f, download: e.target.value }))}
                    className="px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 outline-none" />
                  <input required type="number" min="1" placeholder="Up Mbps" value={planForm.upload}
                    onChange={(e) => setPlanForm((f) => ({ ...f, upload: e.target.value }))}
                    className="px-3 py-2 border border-gray-300 rounded-md text-sm focus:ring-2 focus:ring-blue-500 outline-none" />
                </div>
                {planError && <p className="text-xs text-red-600 sm:col-span-2">{planError}</p>}
                <button type="submit" disabled={creatingPlan}
                  className="sm:col-span-2 px-4 py-2 bg-blue-600 text-white text-sm font-medium rounded-md hover:bg-blue-700 disabled:opacity-60">
                  {creatingPlan ? 'Creating...' : 'Create plan'}
                </button>
              </form>
            )}
          </div>
        </div>
      </div>

      {/* Step 3: captive portal */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <div className="flex items-start gap-4">
          <StepIcon complete={state.hasRouter} />
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <MonitorSmartphone className="h-4 w-4 text-gray-400" />
              <h2 className="font-semibold text-gray-900">3. Set up the captive portal</h2>
            </div>
            <p className="text-sm text-gray-600 mt-1">
              For hotspot service, the adoption/setup script already enables the RADIUS-backed
              hotspot profile on your router — customers authenticate with the credentials you
              issue here (Customers page or vouchers). Custom portal theming lands with the
              content-management step.
            </p>
          </div>
        </div>
      </div>

      {/* Step 4: payment method */}
      <div className="bg-white rounded-xl border border-gray-200 p-6">
        <div className="flex items-start gap-4">
          <StepIcon complete />
          <div className="flex-1">
            <div className="flex items-center gap-2">
              <Wallet className="h-4 w-4 text-gray-400" />
              <h2 className="font-semibold text-gray-900">4. Connect a payment method</h2>
            </div>
            <p className="text-sm text-gray-600 mt-1">
              Platform subscription billing currently runs on manual/invoice settlement — no card
              needed during the trial. A payment gateway (Stripe or a local provider) will be
              wired in with the SaaS billing step; we'll email you before the trial ends.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
