import { useEffect, useMemo, useState } from 'react';
import { Download, Plus, Printer, RefreshCw, Search, Ticket, Ban, CheckCircle2, Clock3 } from 'lucide-react';
import {
  listVouchers, generateVouchers, listVoucherBatches, updateVoucherBatch, listPlans
} from '@/lib/api';
import type { Plan, Voucher, VoucherBatch } from '@/lib/types';

function csvCell(value: unknown): string {
  return '"' + String(value ?? '').replace(/"/g, '""') + '"';
}

function exportVouchers(vouchers: Voucher[]) {
  const headers = ['Voucher code', 'Plan', 'Amount', 'Currency', 'Status', 'Batch', 'Uses', 'Max uses', 'Expires at', 'Redeemed by', 'Created at'];
  const rows = vouchers.map((voucher) => [
    voucher.code, voucher.plan_name, voucher.amount_paid, voucher.currency, voucher.status,
    voucher.batch_id, voucher.used_count, voucher.max_uses, voucher.expires_at,
    voucher.redeemed_by_username, voucher.created_at
  ]);
  const csv = [headers, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `latencybill-vouchers-${new Date().toISOString().slice(0, 10)}.csv`;
  anchor.click();
  URL.revokeObjectURL(url);
}

export default function Vouchers() {
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [batches, setBatches] = useState<VoucherBatch[]>([]);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [batchFilter, setBatchFilter] = useState('all');
  const [busyBatch, setBusyBatch] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [formData, setFormData] = useState({
    count: '10', planId: '', amountPaid: '', currency: 'USD',
    expiresInDays: '', batchId: '', maxUses: '1'
  });

  async function loadData() {
    setError('');
    try {
      const [voucherRes, batchRes, planRes] = await Promise.all([
        listVouchers(), listVoucherBatches(), listPlans()
      ]);
      setVouchers(voucherRes.data);
      setBatches(batchRes.data);
      setPlans(planRes.data.filter((plan) => plan.is_active));
      if (!formData.planId && planRes.data.length) {
        const first = planRes.data.find((plan) => plan.is_active) || planRes.data[0];
        setFormData((current) => ({ ...current, planId: first.id, currency: first.currency || 'USD' }));
      }
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not load voucher management data.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, []);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return vouchers.filter((voucher) => {
      const matchesSearch = !needle || [
        voucher.code, voucher.batch_id, voucher.plan_name, voucher.redeemed_by_username
      ].some((value) => String(value || '').toLowerCase().includes(needle));
      const matchesStatus = statusFilter === 'all' || voucher.status === statusFilter;
      const matchesBatch = batchFilter === 'all' || voucher.batch_id === batchFilter;
      return matchesSearch && matchesStatus && matchesBatch;
    });
  }, [vouchers, search, statusFilter, batchFilter]);

  const totals = useMemo(() => ({
    total: vouchers.length,
    unused: vouchers.filter((voucher) => voucher.status === 'unused').length,
    disabled: vouchers.filter((voucher) => voucher.status === 'disabled').length,
    redeemed: vouchers.filter((voucher) => voucher.status === 'redeemed').length,
    expired: vouchers.filter((voucher) => voucher.status === 'expired').length
  }), [vouchers]);

  async function handleGenerate(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    setSuccess('');
    const count = Number(formData.count);
    const maxUses = Number(formData.maxUses);
    if (!Number.isInteger(count) || count < 1 || count > 1000) {
      setError('Choose a whole-number batch size between 1 and 1000.');
      return;
    }
    if (!formData.planId) {
      setError('Select a plan for this voucher batch.');
      return;
    }
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1000) {
      setError('Maximum uses must be a whole number between 1 and 1000.');
      return;
    }
    setSaving(true);
    try {
      const response = await generateVouchers({
        count, planId: formData.planId,
        amountPaid: formData.amountPaid === '' ? undefined : Number(formData.amountPaid),
        currency: formData.currency,
        expiresInDays: formData.expiresInDays === '' ? undefined : Number(formData.expiresInDays),
        batchId: formData.batchId.trim() || undefined,
        maxUses
      });
      setShowForm(false);
      setFormData((current) => ({
        ...current, count: '10', amountPaid: '', expiresInDays: '', batchId: '', maxUses: '1'
      }));
      setBatchFilter(response.data.batchId);
      setSuccess(`Generated ${response.data.count} vouchers in batch ${response.data.batchId}.`);
      await loadData();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Voucher batch generation failed.');
    } finally {
      setSaving(false);
    }
  }

  async function handleBatchAction(batchId: string, action: 'disable' | 'enable' | 'expire') {
    const prompts = {
      disable: 'Disable all unused vouchers in this batch? They will no longer be redeemable until re-enabled.',
      enable: 'Re-enable unexpired disabled vouchers in this batch?',
      expire: 'Expire all unused and disabled vouchers in this batch? This cannot be undone.'
    };
    if (!confirm(prompts[action])) return;
    setBusyBatch(batchId);
    setError('');
    setSuccess('');
    try {
      const result = await updateVoucherBatch(batchId, action);
      setSuccess(`${result.data.affectedCount} voucher(s) ${action === 'disable' ? 'disabled' : action === 'enable' ? 're-enabled' : 'expired'}.`);
      await loadData();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Voucher batch action failed.');
    } finally {
      setBusyBatch(null);
    }
  }

  const statusClass = (status: string) => {
    if (status === 'unused') return 'bg-emerald-50 text-emerald-700';
    if (status === 'disabled') return 'bg-amber-50 text-amber-700';
    if (status === 'redeemed') return 'bg-blue-50 text-blue-700';
    if (status === 'expired') return 'bg-red-50 text-red-700';
    return 'bg-gray-100 text-gray-600';
  };

  const formatMoney = (amount: number, currency: string) =>
    new Intl.NumberFormat(undefined, { style: 'currency', currency: currency || 'USD' }).format(Number(amount || 0));

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Voucher management</h1>
          <p className="text-sm text-gray-600">Generate prepaid access codes, manage batches and track redemptions.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={() => void loadData()} disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button onClick={() => exportVouchers(filtered)} disabled={!filtered.length}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            <Download className="h-4 w-4" /> Export CSV
          </button>
          <button onClick={() => window.print()} disabled={!filtered.length}
            className="inline-flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50">
            <Printer className="h-4 w-4" /> Print list
          </button>
          <button onClick={() => setShowForm((value) => !value)}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">
            <Plus className="h-4 w-4" /> Generate batch
          </button>
        </div>
      </div>

      {error && <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {success && <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{success}</div>}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {[
          { label: 'Total vouchers', value: totals.total, icon: Ticket },
          { label: 'Unused', value: totals.unused, icon: CheckCircle2 },
          { label: 'Disabled', value: totals.disabled, icon: Ban },
          { label: 'Redeemed', value: totals.redeemed, icon: CheckCircle2 },
          { label: 'Expired', value: totals.expired, icon: Clock3 }
        ].map((item) => (
          <div key={item.label} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
            <div className="flex items-center justify-between text-sm text-gray-500">
              {item.label}<item.icon className="h-4 w-4" />
            </div>
            <div className="mt-2 text-2xl font-semibold text-gray-900">{item.value.toLocaleString()}</div>
          </div>
        ))}
      </div>

      {showForm && (
        <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="mb-4 text-lg font-semibold text-gray-900">Generate voucher batch</h2>
          <form onSubmit={handleGenerate} className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <label className="text-sm font-medium text-gray-700">
              Number of vouchers
              <input type="number" min="1" max="1000" step="1" value={formData.count}
                onChange={(event) => setFormData({ ...formData, count: event.target.value })}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <label className="text-sm font-medium text-gray-700">
              Access plan
              <select value={formData.planId} onChange={(event) => {
                const plan = plans.find((item) => item.id === event.target.value);
                setFormData({ ...formData, planId: event.target.value, currency: plan?.currency || formData.currency });
              }} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2">
                <option value="">Select a plan</option>
                {plans.map((plan) => <option key={plan.id} value={plan.id}>{plan.name} — {formatMoney(plan.price, plan.currency)}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium text-gray-700">
              Amount paid per voucher
              <input type="number" min="0" step="0.01" value={formData.amountPaid}
                onChange={(event) => setFormData({ ...formData, amountPaid: event.target.value })}
                placeholder="Use plan price" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <label className="text-sm font-medium text-gray-700">
              Currency
              <input value={formData.currency} maxLength={3}
                onChange={(event) => setFormData({ ...formData, currency: event.target.value.toUpperCase() })}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <label className="text-sm font-medium text-gray-700">
              Maximum redemptions
              <input type="number" min="1" max="1000" step="1" value={formData.maxUses}
                onChange={(event) => setFormData({ ...formData, maxUses: event.target.value })}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <label className="text-sm font-medium text-gray-700">
              Expires in days (optional)
              <input type="number" min="1" max="3650" step="1" value={formData.expiresInDays}
                onChange={(event) => setFormData({ ...formData, expiresInDays: event.target.value })}
                placeholder="No expiry" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <label className="text-sm font-medium text-gray-700 md:col-span-2">
              Batch reference (optional)
              <input value={formData.batchId} maxLength={100}
                onChange={(event) => setFormData({ ...formData, batchId: event.target.value })}
                placeholder="Generated automatically if blank"
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <div className="flex items-end gap-2">
              <button type="submit" disabled={saving || plans.length === 0}
                className="rounded-lg bg-blue-600 px-5 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                {saving ? 'Generating…' : 'Generate vouchers'}
              </button>
              <button type="button" onClick={() => setShowForm(false)}
                className="rounded-lg border border-gray-300 px-5 py-2 text-sm text-gray-700 hover:bg-gray-50">Cancel</button>
            </div>
            {plans.length === 0 && <p className="text-sm text-amber-700">Create an active access plan before generating vouchers.</p>}
          </form>
        </section>
      )}

      <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-200 p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="font-semibold text-gray-900">Voucher batches</h2>
            <span className="text-xs text-gray-500">{batches.length} batches</span>
          </div>
          {batches.length === 0 ? <p className="text-sm text-gray-500">No batches generated yet.</p> : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {batches.map((batch) => (
                <div key={batch.batch_id || 'unbatched'} className={`rounded-lg border p-3 ${batchFilter === batch.batch_id ? 'border-blue-400 bg-blue-50/40' : 'border-gray-200'}`}>
                  <button onClick={() => setBatchFilter(batchFilter === batch.batch_id ? 'all' : (batch.batch_id || 'all'))}
                    className="w-full text-left">
                    <div className="truncate font-medium text-gray-900">{batch.batch_id || 'Unbatched vouchers'}</div>
                    <div className="mt-1 text-xs text-gray-500">{batch.plan_name || 'Mixed plans'} · {batch.total_count} vouchers · {batch.currency}</div>
                  </button>
                  <div className="mt-2 grid grid-cols-4 gap-1 text-center text-xs">
                    <div><div className="font-semibold text-emerald-700">{batch.unused_count}</div><div className="text-gray-500">Unused</div></div>
                    <div><div className="font-semibold text-amber-700">{batch.disabled_count}</div><div className="text-gray-500">Disabled</div></div>
                    <div><div className="font-semibold text-blue-700">{batch.redeemed_count}</div><div className="text-gray-500">Redeemed</div></div>
                    <div><div className="font-semibold text-red-700">{batch.expired_count}</div><div className="text-gray-500">Expired</div></div>
                  </div>
                  {batch.batch_id && (
                    <div className="mt-3 flex flex-wrap gap-2 border-t border-gray-100 pt-2">
                      {batch.unused_count > 0 && <button onClick={() => void handleBatchAction(batch.batch_id!, 'disable')} disabled={busyBatch === batch.batch_id} className="text-xs font-medium text-amber-700 hover:underline disabled:opacity-50">Disable unused</button>}
                      {batch.disabled_count > 0 && <button onClick={() => void handleBatchAction(batch.batch_id!, 'enable')} disabled={busyBatch === batch.batch_id} className="text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50">Re-enable</button>}
                      {(batch.unused_count + batch.disabled_count) > 0 && <button onClick={() => void handleBatchAction(batch.batch_id!, 'expire')} disabled={busyBatch === batch.batch_id} className="text-xs font-medium text-red-700 hover:underline disabled:opacity-50">Expire unused</button>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-col gap-3 border-b border-gray-200 p-4 md:flex-row md:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
            <input value={search} onChange={(event) => setSearch(event.target.value)}
              placeholder="Search code, batch, plan or customer"
              className="w-full rounded-lg border border-gray-300 py-2 pl-9 pr-3 text-sm" />
          </div>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}
            className="rounded-lg border border-gray-300 px-3 py-2 text-sm">
            <option value="all">All statuses</option>
            <option value="unused">Unused</option>
            <option value="disabled">Disabled</option>
            <option value="redeemed">Redeemed</option>
            <option value="expired">Expired</option>
          </select>
          <select value={batchFilter} onChange={(event) => setBatchFilter(event.target.value)}
            className="max-w-xs rounded-lg border border-gray-300 px-3 py-2 text-sm">
            <option value="all">All batches</option>
            {batches.filter((batch) => batch.batch_id).map((batch) => (
              <option key={batch.batch_id!} value={batch.batch_id!}>{batch.batch_id}</option>
            ))}
          </select>
          <span className="whitespace-nowrap text-xs text-gray-500">{filtered.length} shown</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left">
            <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
              <tr>
                <th className="px-4 py-3">Voucher code</th>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Value</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Batch</th>
                <th className="px-4 py-3">Uses</th>
                <th className="px-4 py-3">Redeemed by</th>
                <th className="px-4 py-3">Expires</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {loading ? (
                <tr><td colSpan={8} className="py-10 text-center text-sm text-gray-500">Loading vouchers…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={8} className="py-10 text-center text-sm text-gray-500">No vouchers match these filters.</td></tr>
              ) : filtered.map((voucher) => (
                <tr key={voucher.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3 font-mono text-sm font-semibold text-gray-900">{voucher.code}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{voucher.plan_name || '—'}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{formatMoney(voucher.amount_paid, voucher.currency)}</td>
                  <td className="px-4 py-3"><span className={`rounded-full px-2 py-1 text-xs font-medium ${statusClass(voucher.status)}`}>{voucher.status}</span></td>
                  <td className="px-4 py-3 text-xs text-gray-600">{voucher.batch_id || '—'}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{voucher.used_count}/{voucher.max_uses}</td>
                  <td className="px-4 py-3 text-sm text-gray-700">{voucher.redeemed_by_username || '—'}</td>
                  <td className="px-4 py-3 text-sm text-gray-600">{voucher.expires_at ? new Date(voucher.expires_at).toLocaleDateString() : 'Never'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
