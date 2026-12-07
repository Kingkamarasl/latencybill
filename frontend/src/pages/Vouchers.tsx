import { useState, useEffect, useMemo } from 'react';
import {
  listVouchers, generateVouchers, redeemVoucher, listVoucherBatches,
  bulkVoucherAction, exportVouchersCsv,
} from '@/lib/api';
import { type Voucher } from '@/lib/types';
import { Plus, CheckCircle, RefreshCw, Search, Download, Ban, Play, CalendarClock } from 'lucide-react';

type Batch = {
  batch_id: string; total: number; available: number; redeemed: number;
  expired: number; face_value: number; created_at: string;
};
type BulkAction = 'activate' | 'disable' | 'expire';

export default function Vouchers() {
  const [vouchers, setVouchers] = useState<Voucher[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [batchId, setBatchId] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [formData, setFormData] = useState({
    count: '10', planId: '', amountPaid: '', currency: 'USD', expiresInDays: '', batchId: '',
  });

  const filters = useMemo(() => ({
    search: search.trim() || undefined, status: status || undefined,
    batchId: batchId || undefined, dateFrom: dateFrom || undefined, dateTo: dateTo || undefined,
  }), [search, status, batchId, dateFrom, dateTo]);

  async function loadVouchers() {
    setLoading(true);
    try {
      const [voucherRes, batchRes] = await Promise.all([listVouchers(filters), listVoucherBatches()]);
      setVouchers(voucherRes.data);
      setBatches(batchRes.data);
      setSelected([]);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { loadVouchers(); }, [filters]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await generateVouchers({
        count: Math.min(1000, Math.max(1, parseInt(formData.count, 10) || 1)),
        planId: formData.planId,
        amountPaid: formData.amountPaid ? parseFloat(formData.amountPaid) : undefined,
        currency: formData.currency,
        expiresInDays: formData.expiresInDays ? parseInt(formData.expiresInDays, 10) : undefined,
        batchId: formData.batchId || undefined,
      });
      setShowForm(false);
      setFormData({ count: '10', planId: '', amountPaid: '', currency: 'USD', expiresInDays: '', batchId: '' });
      await loadVouchers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to generate vouchers');
    } finally { setBusy(false); }
  };

  const handleRedeem = async (code: string) => {
    if (!confirm('Redeem this voucher for the currently signed-in customer?')) return;
    try {
      await redeemVoucher(code);
      await loadVouchers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Failed to redeem');
    }
  };

  const handleBulk = async (action: BulkAction) => {
    if (!selected.length) return;
    const labels = { activate: 'activate', disable: 'disable', expire: 'expire' };
    if (!confirm(`Are you sure you want to ${labels[action]} ${selected.length} selected voucher(s)? Redeemed vouchers cannot be changed.`)) return;
    setBusy(true);
    try {
      const result = await bulkVoucherAction(selected, action);
      alert(`Updated ${result.data.updated}; skipped ${result.data.skipped} (already changed, redeemed, or not eligible).`);
      await loadVouchers();
    } catch (err: any) {
      alert(err.response?.data?.error || 'Bulk operation failed');
    } finally { setBusy(false); }
  };

  const handleExport = async () => {
    try {
      const response = await exportVouchersCsv(filters);
      const url = URL.createObjectURL(new Blob([response.data], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'latencybill-vouchers.csv';
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      alert(err.response?.data?.error || 'CSV export failed');
    }
  };

  const eligible = vouchers.filter(v => v.status === 'unused' || v.status === 'disabled');
  const allEligibleSelected = eligible.length > 0 && eligible.every(v => selected.includes(v.id));
  const toggleAll = () => setSelected(allEligibleSelected ? [] : eligible.map(v => v.id));
  const statusColor = (value: string) => {
    switch (value) {
      case 'redeemed': return 'bg-green-100 text-green-700';
      case 'expired': return 'bg-red-100 text-red-700';
      case 'disabled': return 'bg-amber-100 text-amber-700';
      default: return 'bg-gray-100 text-gray-700';
    }
  };
  const displayStatus = (v: Voucher) =>
    v.status === 'unused' && v.expires_at && new Date(v.expires_at) <= new Date() ? 'expired' : v.status;

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Voucher Management</h2>
          <p className="text-gray-600">Generate, organize, track and control prepaid access codes</p>
        </div>
        <button onClick={() => setShowForm(!showForm)} className="bg-blue-600 text-white px-4 py-2 rounded-lg font-medium hover:bg-blue-700 flex items-center gap-2">
          <Plus className="h-4 w-4" /> Generate Batch
        </button>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white p-4 rounded-xl border border-gray-200"><p className="text-xs text-gray-500">Batches</p><p className="text-2xl font-bold">{batches.length}</p></div>
        <div className="bg-white p-4 rounded-xl border border-gray-200"><p className="text-xs text-gray-500">Vouchers in batches</p><p className="text-2xl font-bold">{batches.reduce((n,b) => n + Number(b.total), 0)}</p></div>
        <div className="bg-white p-4 rounded-xl border border-gray-200"><p className="text-xs text-gray-500">Available</p><p className="text-2xl font-bold text-blue-700">{batches.reduce((n,b) => n + Number(b.available), 0)}</p></div>
        <div className="bg-white p-4 rounded-xl border border-gray-200"><p className="text-xs text-gray-500">Redeemed</p><p className="text-2xl font-bold text-green-700">{batches.reduce((n,b) => n + Number(b.redeemed), 0)}</p></div>
      </div>

      {showForm && (
        <div className="bg-white p-6 rounded-xl shadow border border-gray-200">
          <h3 className="text-lg font-bold text-gray-900 mb-4">Generate vouchers</h3>
          <form onSubmit={handleGenerate} className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="text-sm font-medium text-gray-700">Quantity<input required min="1" max="1000" type="number" className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md" value={formData.count} onChange={e => setFormData({ ...formData, count: e.target.value })} /></label>
            <label className="text-sm font-medium text-gray-700">Plan ID<input required className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md" value={formData.planId} onChange={e => setFormData({ ...formData, planId: e.target.value })} placeholder="Plan UUID" /></label>
            <label className="text-sm font-medium text-gray-700">Amount paid<input type="number" min="0" step="0.01" className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md" value={formData.amountPaid} onChange={e => setFormData({ ...formData, amountPaid: e.target.value })} /></label>
            <label className="text-sm font-medium text-gray-700">Currency<input maxLength={3} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md" value={formData.currency} onChange={e => setFormData({ ...formData, currency: e.target.value.toUpperCase() })} /></label>
            <label className="text-sm font-medium text-gray-700">Expires in (days)<input min="1" type="number" className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md" value={formData.expiresInDays} onChange={e => setFormData({ ...formData, expiresInDays: e.target.value })} /></label>
            <label className="text-sm font-medium text-gray-700">Batch label<input maxLength={100} className="mt-1 w-full px-3 py-2 border border-gray-300 rounded-md" value={formData.batchId} onChange={e => setFormData({ ...formData, batchId: e.target.value })} placeholder="e.g. December-2026" /></label>
            <div className="md:col-span-2 flex gap-2">
              <button disabled={busy} type="submit" className="bg-blue-600 text-white px-6 py-2 rounded-lg font-medium disabled:opacity-50">{busy ? 'Generating…' : 'Generate vouchers'}</button>
              <button type="button" onClick={() => setShowForm(false)} className="bg-gray-100 text-gray-700 px-6 py-2 rounded-lg">Cancel</button>
            </div>
          </form>
        </div>
      )}

      {batches.length > 0 && (
        <div className="bg-white rounded-xl border border-gray-200 p-4">
          <h3 className="font-semibold text-gray-900 mb-3">Recent voucher batches</h3>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {batches.slice(0, 8).map(batch => (
              <button key={batch.batch_id} onClick={() => setBatchId(batchId === batch.batch_id ? '' : batch.batch_id)} className={`shrink-0 text-left border rounded-lg px-3 py-2 ${batchId === batch.batch_id ? 'border-blue-500 bg-blue-50' : 'border-gray-200 hover:bg-gray-50'}`}>
                <span className="block text-sm font-medium">{batch.batch_id}</span>
                <span className="block text-xs text-gray-500">{batch.total} total · {batch.available} available</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white rounded-xl border border-gray-200 p-4 space-y-3">
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          <div className="relative"><Search className="absolute left-3 top-3 h-4 w-4 text-gray-400" /><input aria-label="Search vouchers" placeholder="Search code, batch or customer" className="w-full pl-9 pr-3 py-2 border border-gray-300 rounded-lg" value={search} onChange={e => setSearch(e.target.value)} /></div>
          <select aria-label="Filter by status" className="px-3 py-2 border border-gray-300 rounded-lg" value={status} onChange={e => setStatus(e.target.value)}><option value="">All statuses</option><option value="unused">Available</option><option value="disabled">Disabled</option><option value="redeemed">Redeemed</option><option value="expired">Expired</option></select>
          <input aria-label="Created from" type="date" className="px-3 py-2 border border-gray-300 rounded-lg" value={dateFrom} onChange={e => setDateFrom(e.target.value)} />
          <input aria-label="Created to" type="date" className="px-3 py-2 border border-gray-300 rounded-lg" value={dateTo} onChange={e => setDateTo(e.target.value)} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-2">
            <button disabled={!selected.length || busy} onClick={() => handleBulk('disable')} className="px-3 py-2 text-sm rounded-lg bg-amber-50 text-amber-800 disabled:opacity-40 flex items-center gap-1"><Ban className="h-4 w-4" /> Disable</button>
            <button disabled={!selected.length || busy} onClick={() => handleBulk('activate')} className="px-3 py-2 text-sm rounded-lg bg-green-50 text-green-800 disabled:opacity-40 flex items-center gap-1"><Play className="h-4 w-4" /> Activate</button>
            <button disabled={!selected.length || busy} onClick={() => handleBulk('expire')} className="px-3 py-2 text-sm rounded-lg bg-red-50 text-red-700 disabled:opacity-40 flex items-center gap-1"><CalendarClock className="h-4 w-4" /> Expire</button>
            <span className="self-center text-xs text-gray-500">{selected.length} selected</span>
          </div>
          <div className="flex gap-2">
            <button onClick={handleExport} className="px-3 py-2 text-sm rounded-lg border border-gray-300 hover:bg-gray-50 flex items-center gap-2"><Download className="h-4 w-4" /> Export CSV</button>
            <button onClick={loadVouchers} className="px-3 py-2 text-sm rounded-lg border border-gray-300 hover:bg-gray-50"><RefreshCw className="h-4 w-4" /></button>
          </div>
        </div>
      </div>

      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-x-auto">
        <table className="w-full text-left min-w-[900px]">
          <thead className="bg-gray-50"><tr>
            <th className="px-4 py-3"><input aria-label="Select eligible vouchers" type="checkbox" checked={allEligibleSelected} onChange={toggleAll} /></th>
            <th className="px-4 py-3 font-medium text-gray-600 text-sm">Code</th><th className="px-4 py-3 font-medium text-gray-600 text-sm">Batch</th><th className="px-4 py-3 font-medium text-gray-600 text-sm">Plan</th><th className="px-4 py-3 font-medium text-gray-600 text-sm">Amount</th><th className="px-4 py-3 font-medium text-gray-600 text-sm">Status</th><th className="px-4 py-3 font-medium text-gray-600 text-sm">Redeemed by</th><th className="px-4 py-3 font-medium text-gray-600 text-sm">Expiry</th><th className="px-4 py-3 font-medium text-gray-600 text-sm">Actions</th>
          </tr></thead>
          <tbody className="divide-y divide-gray-200">
            {loading ? <tr><td colSpan={9} className="py-8 text-center text-gray-500">Loading vouchers…</td></tr>
              : vouchers.length === 0 ? <tr><td colSpan={9} className="py-8 text-center text-gray-500">No vouchers match these filters</td></tr>
              : vouchers.map(v => {
                const currentStatus = displayStatus(v);
                const canSelect = v.status === 'unused' || v.status === 'disabled';
                return <tr key={v.id} className="hover:bg-gray-50">
                  <td className="px-4 py-3"><input aria-label={`Select ${v.code}`} type="checkbox" disabled={!canSelect} checked={selected.includes(v.id)} onChange={e => setSelected(prev => e.target.checked ? [...prev, v.id] : prev.filter(id => id !== v.id))} /></td>
                  <td className="px-4 py-3 font-medium text-gray-900 font-mono text-sm">{v.code}</td><td className="px-4 py-3 text-sm text-gray-600">{v.batch_id || '—'}</td><td className="px-4 py-3 text-sm text-gray-600">{v.plan_name || '—'}</td><td className="px-4 py-3 text-sm text-gray-600">{Number(v.amount_paid || 0).toFixed(2)} {v.currency}</td>
                  <td className="px-4 py-3"><span className={`px-2 py-1 rounded-full text-xs font-medium ${statusColor(currentStatus)}`}>{currentStatus}</span></td><td className="px-4 py-3 text-sm text-gray-600">{v.redeemed_by_username || '—'}</td><td className="px-4 py-3 text-sm text-gray-600">{v.expires_at ? new Date(v.expires_at).toLocaleDateString() : 'Never'}</td>
                  <td className="px-4 py-3">{v.status === 'unused' ? <button onClick={() => handleRedeem(v.code)} className="px-3 py-1 text-xs rounded bg-blue-50 text-blue-700 hover:bg-blue-100"><CheckCircle className="inline h-3 w-3 mr-1" />Redeem</button> : <span className="text-xs text-gray-400">—</span>}</td>
                </tr>;
              })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-gray-500">Bulk actions are tenant-scoped. Redeemed vouchers are immutable; activation is only allowed for disabled vouchers, and expired vouchers cannot be reactivated.</p>
    </div>
  );
}
