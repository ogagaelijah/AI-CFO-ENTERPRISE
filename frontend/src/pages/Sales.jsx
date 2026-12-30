// frontend/src/pages/Sales.jsx
// v2.2.1 - Pass onRetryFailed/onDiscardFailed to SaleDetailModal.
// v2.2.0 - Failed sync sales (synced=2) shown in history: red
//          SYNC FAILED badge, Retry/Discard, local detail.
// v2.1.0 - Sale void/reversal UI: VOIDED/REVERSED badges, muted rows,
//          void button (staff request / owner direct via
//          VoidRequestModal), owner Void Approvals entry with pending
//          count, queued void-request indicator, lifecycle fields in
//          local upsertSaleReplica whitelist.
// v2.0.6 - offline sale detail: deleted badge derived from inventory
//          replica absence (tombstone), no server flag needed.
// v2.0.5 - pending sale detail: queue _displayItems with costPrice,
//          sellingPrice, soldUnit, unitMultiplier (display only,
//          _-prefixed so stripped on sync). Fixes pending detail
//          showing unit cost 0 / inflated profit.
// v2.0.4 - money columns: exact 2 decimals, tabular-nums, nowrap.
// v2.0.3 - append-only note via PageHeader note prop (aligned with title).
// v2.0.2 - saleFormKey remount resets form after completed sale; dueDays sent.
// v2.0.1 - display totals _-prefixed (stripped on sync); clean queue items;
//          optimistic stock decrement; re-read on pending clear; append-only note.
// v2.0.0 - Phase M6-W: offline-first replica-backed Sales.
//          - Read: replica-first + pendingSales merge.
//          - Writes: online -> POST + upsert; offline -> queue + optimistic.
//          - Preserves v1.5.2: backend math; sellingPrice null = list price;
//            PARTIAL < total; clientId idempotency. Sales append-only.

import { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import api from '../services/api';
import { db } from '../db/localDB';
import { getSalesHistoryFromReplica, getSaleDetailFromReplica } from '../db/replicaRepository';
import { pullAllReplicas } from '../db/replicaSync';
import { Plus, Search, X, Ban, ClipboardCheck } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import Pagination from '../components/common/Pagination';
import RecordSaleModal from '../components/Sales/RecordSaleModal';
import SaleDetailModal from '../components/Sales/SaleDetailModal';
import ConfirmModal from '../components/Sales/ConfirmModal';
import PartialPaymentModal from '../components/Sales/PartialPaymentModal';
import VoidRequestModal from '../components/Sales/VoidRequestModal';
import VoidApprovalsModal from '../components/Sales/VoidApprovalsModal';

const DEFAULT_LIMIT = 10;

const formatMoney = (value) =>
  `₦${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const makeUUID = () =>
  (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

const upsertSaleReplica = async (sale) => {
  if (!sale || sale.id == null) return;
  await db.salesHistory.put({
    id: sale.id,
    client_id: sale.client_id ?? sale.clientId ?? null,
    business_id: sale.business_id ?? null,
    customer_name: sale.customer_name ?? null,
    customer_id: sale.customer_id ?? null,
    customer_type: sale.customer_type ?? 'CUSTOMER',
    item_name: sale.item_name ?? '',
    items: Array.isArray(sale.items) ? sale.items : [],
    quantity: Number(sale.quantity) || 0,
    unit_price: Number(sale.unit_price) || 0,
    total_price: Number(sale.total_price) || 0,
    unit_cost: Number(sale.unit_cost) || 0,
    cogs: Number(sale.cogs) || 0,
    gross_profit: Number(sale.gross_profit) || 0,
    margin_percentage: Number(sale.margin_percentage) || 0,
    amount_paid: Number(sale.amount_paid) || 0,
    balance_remaining: Number(sale.balance_remaining) || 0,
    payment_status: sale.payment_status ?? 'UNPAID',
    sale_date: sale.sale_date ?? null,
    invoice_no: sale.invoice_no ?? null,
    notes: sale.notes ?? null,
    base_qty: Number(sale.base_qty) || 0,
    sold_unit: sale.sold_unit ?? 'Piece',
    unit_multiplier: Number(sale.unit_multiplier) || 1,
    lifecycle_status: sale.lifecycle_status ?? 'ACTIVE',
    void_reason: sale.void_reason ?? null,
    voided_at: sale.voided_at ?? null,
    voided_by: sale.voided_by ?? null,
    reversed_at: sale.reversed_at ?? null,
    reversed_by: sale.reversed_by ?? null,
    reversal_payment_id: sale.reversal_payment_id ?? null,
    updated_at: sale.updated_at ?? new Date().toISOString(),
  });
};

const decrementReplicaStock = async (confirmItems) => {
  const byRef = new Map();
  for (const it of confirmItems || []) {
    if (it.inventoryId == null) continue;
    const baseQty = (Number(it.quantity) || 0) * (Number(it.unitMultiplier) || 1);
    byRef.set(String(it.inventoryId), (byRef.get(String(it.inventoryId)) || 0) + baseQty);
  }
  for (const [ref, baseQty] of byRef.entries()) {
    let row = null;
    if (ref.startsWith('local_')) {
      const rows = await db.inventory.where('client_id').equals(ref.slice(6)).toArray();
      row = rows?.[0] || null;
    } else {
      row = await db.inventory.get(Number(ref) || ref) || await db.inventory.get(ref);
    }
    if (row) {
      await db.inventory.put({
        ...row,
        quantity: Math.max(0, (Number(row.quantity) || 0) - baseQty),
        updated_at: new Date().toISOString(),
      });
    }
  }
};

const Sales = () => {
  const { user } = useAuth();
  const { isOnline, queue, failedQueue, retryFailedRecord, discardFailedRecord, syncQueue, addSaleToQueue } = useOffline();
  const isOwner = user?.role === 'OWNER';
  const canRequestVoid = ['OWNER', 'ADMIN', 'MANAGER', 'CASHIER'].includes(user?.role);

  const [searchQuery, setSearchQuery] = useState('');
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(DEFAULT_LIMIT);
  const [replicaSales, setReplicaSales] = useState([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showPartialModal, setShowPartialModal] = useState(false);
  const [showVoidModal, setShowVoidModal] = useState(false);
  const [voidTarget, setVoidTarget] = useState(null);
  const [showApprovalsModal, setShowApprovalsModal] = useState(false);
  const [pendingVoidCount, setPendingVoidCount] = useState(0);
  const [selectedSale, setSelectedSale] = useState(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmData, setConfirmData] = useState(null);
  const [partialAmount, setPartialAmount] = useState('');
  const [totalRevenue, setTotalRevenue] = useState(0);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [saleFormKey, setSaleFormKey] = useState(0);
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(''), 4000);
    return () => clearTimeout(t);
  }, [success]);

  const readReplica = useCallback(async () => {
    try {
      const res = await getSalesHistoryFromReplica({ page: 1, limit: 5000 });
      setReplicaSales(res.sales || []);
      setLoadError('');
    } catch (e) {
      setLoadError(e?.message || 'Failed to read sales');
    } finally {
      setHasLoadedOnce(true);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (isOnlineRef.current) {
      try { await pullAllReplicas(); } catch (e) { console.error('[Sales] pull failed:', e?.message); }
    }
    await readReplica();
  }, [readReplica]);

  useEffect(() => {
    let alive = true;
    (async () => {
      await readReplica();
      if (alive && isOnlineRef.current) {
        try { await pullAllReplicas(); } catch (e) { console.error('[Sales] pull failed:', e?.message); }
        if (alive) await readReplica();
      }
    })();
    return () => { alive = false; };
  }, [readReplica]);

  const fetchPendingVoidCount = useCallback(async () => {
    if (!isOwner || !isOnlineRef.current) return;
    try {
      const res = await api.get('/sales/void-requests/pending');
      setPendingVoidCount(res.data?.data?.count ?? res.data?.data?.requests?.length ?? 0);
    } catch { /* badge only */ }
  }, [isOwner]);

  useEffect(() => { fetchPendingVoidCount(); }, [fetchPendingVoidCount, isOnline]);

  const pendingSales = useMemo(
    () => (queue || []).filter(q => q._table === 'pendingSales').map(q => {
      const d = q.data || q;
      return {
        ...d,
        id: `pending-${q.id}`,
        _pending: true,
        _createdAt: q.createdAt,
        _displayTotal: d._displayTotal ?? d.totalRevenue ?? 0,
        _displayItems: d._displayItems || d.items || [],
        _clientId: d.clientId || q.id,
        invoice_no: 'pending',
        sale_date: d.saleDate || d.date || q.createdAt || new Date().toISOString(),
        payment_status: d.paymentStatus || 'UNPAID',
        customer_name: d.customerName || 'Walk-in',
        gross_profit: d._displayProfit ?? d.totalProfit ?? 0,
        total_price: d._displayTotal ?? d.totalRevenue ?? 0,
        item_name: (d.items || []).map(i => i.name).join(', '),
      };
    }),
    [queue]
  );

  const failedSales = useMemo(
    () => (failedQueue || []).filter(q => q._table === 'pendingSales').map(q => {
      const d = q.data || q;
      return {
        ...d,
        id: `failed-${q.id}`,
        _failed: true,
        _queueId: q.id,
        _syncError: q.syncError,
        _createdAt: q.createdAt,
        _displayTotal: d._displayTotal ?? d.totalRevenue ?? 0,
        _displayItems: d._displayItems || d.items || [],
        _clientId: d.clientId || q.id,
        invoice_no: 'failed',
        sale_date: d.saleDate || d.date || q.createdAt || new Date().toISOString(),
        payment_status: d.paymentStatus || 'UNPAID',
        customer_name: d.customerName || 'Walk-in',
        gross_profit: d._displayProfit ?? d.totalProfit ?? 0,
        total_price: d._displayTotal ?? d.totalRevenue ?? 0,
        item_name: (d.items || []).map(i => i.name).join(', '),
      };
    }),
    [failedQueue]
  );

  const queuedVoidSaleIds = useMemo(
    () => new Set((queue || [])
      .filter(q => q._table === 'pendingVoidRequests')
      .map(q => String(q.saleId ?? q.data?.saleId ?? ''))),
    [queue]
  );

  const prevPendingRef = useRef(0);
  useEffect(() => {
    if (prevPendingRef.current > 0 && pendingSales.length === 0) refresh();
    prevPendingRef.current = pendingSales.length;
  }, [pendingSales.length, refresh]);

  const allSales = useMemo(
    () => [...failedSales, ...pendingSales, ...replicaSales],
    [failedSales, pendingSales, replicaSales]
  );

  const filteredSales = useMemo(() => {
    if (!searchQuery.trim()) return allSales;
    const q = searchQuery.toLowerCase();
    return allSales.filter((sale) =>
      (sale.customer_name || sale.customerName || '').toLowerCase().includes(q) ||
      (sale.item_name || '').toLowerCase().includes(q) ||
      (sale.invoice_no || sale.invoiceNo || '').toLowerCase().includes(q)
    );
  }, [allSales, searchQuery]);

  const total = filteredSales.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredSales.slice((safePage - 1) * limit, safePage * limit);
  const pagination = { page: safePage, limit, total, totalPages, hasNext: safePage < totalPages, hasPrev: safePage > 1 };
  const goToPage = (p) => setPage(Math.max(1, p));
  const setPageLimit = (l) => { setLimit(l); setPage(1); };

  const fetchSaleDetail = async (sale) => {
    setSelectedSale(null);
    setIsLoadingDetail(true);
    setShowDetailModal(true);
    try {
      if (sale._pending || sale._failed) {
        setSelectedSale({
          ...sale,
          id: sale._clientId,
          items: sale._displayItems,
          invoice_no: sale._failed ? 'failed' : 'pending',
          total_price: sale._displayTotal,
        });
        return;
      }
      if (isOnlineRef.current) {
        try {
          const response = await api.get(`/sales/${sale.id}`);
          const saleData = response.data?.data || response.data;
          if (saleData.items && typeof saleData.items === 'string') {
            try { saleData.items = JSON.parse(saleData.items); } catch { saleData.items = []; }
          }
          setSelectedSale(saleData);
          return;
        } catch { /* fall through to replica */ }
      }
      const cached = await getSaleDetailFromReplica(sale.id);
      if (cached) {
        const items = Array.isArray(cached.items) ? cached.items : [];
        const enriched = await Promise.all(items.map(async (it) => {
          const ref = it.inventoryId ?? it.inventory_id ?? null;
          if (ref == null || String(ref).startsWith('local_')) return it;
          const row = await db.inventory.get(Number(ref) || ref) || await db.inventory.get(ref);
          return row ? it : { ...it, inventoryDeleted: true };
        }));
        setSelectedSale({ ...cached, items: enriched });
      }
      else { setError('Failed to load sale details'); setShowDetailModal(false); }
    } finally {
      setIsLoadingDetail(false);
    }
  };

  const handleConfirmSale = async () => {
    if (isSubmitting) return;
    const data = confirmData;
    if (!data) return;
    setIsSubmitting(true);
    try {
      const clientId = makeUUID();
      const saleData = {
        customerName: data.customerName.trim(),
        customerPhone: (data.customerPhone || '').trim(),
        items: data.items.map(item => ({
          name: item.name.trim(),
          quantity: parseFloat(item.quantity) || 1,
          sellingPrice: (item.sellingPrice === '' || item.sellingPrice === null || item.sellingPrice === undefined)
            ? null : parseFloat(item.sellingPrice),
          inventoryId: item.inventoryId || null,
          soldUnit: item.soldUnit || 'Piece',
        })),
        paymentStatus: data.paymentStatus,
        saleDate: data.date,
        notes: (data.notes || '').trim(),
        businessId: user?.businessId || user?.id,
        skipInventory: data.skipInventory || false,
        amountPaid: data.amountPaid || 0,
        dueDays: data.dueDays ?? 3,
        clientId,
      };

      const hasTempItem = saleData.items.some(it => typeof it.inventoryId === 'string' && it.inventoryId.startsWith('local_'));

      if (isOnlineRef.current && !hasTempItem) {
        try {
          const response = await api.post('/sales', saleData);
          const saved = response.data?.data?.sale || response.data?.data;
          if (saved?.id != null) await upsertSaleReplica(saved);
          setSuccess(`✅ Sale recorded successfully! Payment: ${saleData.paymentStatus}`);
          setShowConfirmModal(false);
          setShowPartialModal(false);
          setConfirmData(null);
          setPartialAmount('');
          setSaleFormKey(k => k + 1);
          await refresh();
          return;
        } catch (err) {
          if (err?.response) {
            setError(err.response?.data?.message || 'Failed to record sale');
            return;
          }
        }
      }

      await addSaleToQueue({
        ...saleData,
        _displayTotal: data.totalRevenue || 0,
        _displayProfit: data.totalProfit || 0,
        _displayItems: (data.items || []).map(item => ({
          name: item.name.trim(),
          quantity: parseFloat(item.quantity) || 1,
          sellingPrice: (item.sellingPrice === '' || item.sellingPrice === null || item.sellingPrice === undefined)
            ? null : parseFloat(item.sellingPrice),
          costPrice: parseFloat(item.costPrice) || 0,
          inventoryId: item.inventoryId || null,
          soldUnit: item.soldUnit || 'Piece',
          unitMultiplier: Number(item.unitMultiplier) || 1,
        })),
      });
      if (!saleData.skipInventory) await decrementReplicaStock(data.items);
      setSuccess('Saved offline - will sync when online.');
      setShowConfirmModal(false);
      setShowPartialModal(false);
      setConfirmData(null);
      setPartialAmount('');
      setSaleFormKey(k => k + 1);
      await readReplica();
    } catch (err) {
      setError(err?.message || 'Failed to record sale');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!hasLoadedOnce) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-gray-600 dark:text-gray-400">Loading sales...</p>
        </div>
      </div>
    );
  }

  const displayError = error || loadError;
  const pendingCount = pendingSales.length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Sales"
        subtitle="Track sales, revenue and profit"
        note="Sales cannot be edited or deleted. Void or reversal needs owner approval."
        actions={
          <div className="flex items-center space-x-2">
            {isOwner && (
              <button onClick={() => setShowApprovalsModal(true)}
                className="relative flex items-center space-x-2 px-4 py-2 bg-white dark:bg-slate-800 border border-gray-300 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-slate-700 text-gray-700 dark:text-gray-200 rounded-lg transition">
                <ClipboardCheck className="w-5 h-5" /><span>Void Approvals</span>
                {pendingVoidCount > 0 && (
                  <span className="absolute -top-2 -right-2 min-w-[20px] h-5 px-1 rounded-full bg-red-600 text-white text-xs font-bold flex items-center justify-center">
                    {pendingVoidCount}
                  </span>
                )}
              </button>
            )}
            <button onClick={() => { setShowModal(true); setError(''); setSuccess(''); }}
              className="flex items-center space-x-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition">
              <Plus className="w-5 h-5" /><span>Record Sale</span>
            </button>
          </div>
        }
      />

      {(!isOnline || pendingCount > 0) && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>
            {!isOnline ? 'Offline - showing saved sales.' : 'Pending sales waiting to sync.'}
            {pendingCount > 0 && ` (${pendingCount} pending)`}
          </span>
          {isOnline && pendingCount > 0 && (
            <button onClick={() => syncQueue()} className="px-3 py-1 text-sm font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-lg">Sync now</button>
          )}
        </div>
      )}

      {displayError && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>{displayError}</span>
          <button onClick={() => setError('')} className="text-red-500 hover:text-red-700">✕</button>
        </div>
      )}
      {success && (
        <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-400 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>{success}</span>
          <button onClick={() => setSuccess('')} className="text-green-500 hover:text-green-700">✕</button>
        </div>
      )}

      <div className="relative">
        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400" />
        <input type="text" placeholder="Search customer, item, or invoice..."
          value={searchQuery} onChange={(e) => { setSearchQuery(e.target.value); setPage(1); }}
          className="w-full pl-10 pr-10 py-2.5 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent" />
        {searchQuery && (
          <button onClick={() => setSearchQuery('')} className="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"><X className="w-5 h-5" /></button>
        )}
      </div>

      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50 dark:bg-slate-700">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Invoice</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Customer</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Date</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider whitespace-nowrap">Revenue</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider whitespace-nowrap">Profit</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Status</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-slate-700">
              {pageRows.length === 0 ? (
                <tr><td colSpan="7" className="px-4 py-8 text-center text-gray-500 dark:text-gray-400">
                  {searchQuery ? 'No sales match your search.' : 'No sales recorded yet. Record your first sale!'}
                </td></tr>
              ) : pageRows.map((sale) => {
                const status = sale.payment_status || sale.paymentStatus || 'UNPAID';
                const statusColor = status === 'PAID' ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400' :
                  status === 'PARTIAL' ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400' :
                  'bg-red-100 text-red-700 dark:text-red-400';
                const lifecycle = sale.lifecycle_status || 'ACTIVE';
                const isVoided = lifecycle === 'VOIDED';
                const isReversed = lifecycle === 'REVERSED';
                const voidQueued = queuedVoidSaleIds.has(String(sale.id));
                return (
                  <tr key={sale.id} className={`hover:bg-gray-50 dark:hover:bg-slate-700/50 transition ${(isVoided || isReversed) ? 'opacity-60' : ''}`}>
                    <td className="px-4 py-3 text-sm font-medium text-gray-900 dark:text-white">
                      {sale._failed ? <span className="text-red-600 dark:text-red-400" title={sale._syncError}>failed</span> : sale._pending ? <span className="text-amber-600 dark:text-amber-400">pending</span> : `#${sale.invoice_no || sale.invoiceNo || String(sale.id)?.slice(0, 8) || 'N/A'}`}
                    </td>
                    <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">{sale.customer_name || sale.customerName || 'Walk-in'}</td>
                    <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">
                      {sale.sale_date || sale.date ? new Date(sale.sale_date || sale.date).toLocaleDateString() : 'N/A'}
                    </td>
                    <td className={`px-4 py-3 text-sm font-medium text-right text-gray-900 dark:text-white tabular-nums whitespace-nowrap ${(isVoided || isReversed) ? 'line-through' : ''}`}>
                      {formatMoney(sale.total_price || sale._displayTotal || 0)}
                    </td>
                    <td className="px-4 py-3 text-sm font-medium text-right tabular-nums whitespace-nowrap">
                      <span className={(sale.gross_profit || 0) > 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}>
                        {formatMoney(sale.gross_profit || 0)}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-sm">
                      <div className="flex flex-wrap gap-1">
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${statusColor}`}>{status}</span>
                        {sale._failed && <span className="px-2 py-1 rounded-full text-xs font-bold bg-red-600 text-white" title={sale._syncError}>SYNC FAILED</span>}
                        {isVoided && <span className="px-2 py-1 rounded-full text-xs font-bold bg-red-600 text-white">VOIDED</span>}
                        {isReversed && <span className="px-2 py-1 rounded-full text-xs font-bold bg-purple-600 text-white">REVERSED</span>}
                        {voidQueued && <span className="px-2 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400">VOID QUEUED</span>}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <button onClick={() => fetchSaleDetail(sale)} title="View sale" className="p-1 text-gray-400 hover:text-primary-600 dark:hover:text-gold-400 transition">👁️</button>
                      {sale._failed && (<>
                        <button onClick={() => retryFailedRecord('pendingSales', sale._queueId)} className="px-2 py-1 ml-1 text-xs font-medium bg-red-600 hover:bg-red-700 text-white rounded">Retry</button>
                        <button onClick={() => { if (window.confirm('Discard this failed sale permanently?')) discardFailedRecord('pendingSales', sale._queueId); }} className="px-2 py-1 ml-1 text-xs font-medium border border-red-300 text-red-600 rounded">Discard</button>
                      </>)}
                      {canRequestVoid && !sale._pending && !sale._failed && lifecycle === 'ACTIVE' && !voidQueued && (
                        <button onClick={() => { setVoidTarget(sale); setShowVoidModal(true); }}
                          title={isOwner ? 'Void / reverse sale' : 'Request void'}
                          className="p-1 text-gray-400 hover:text-red-600 transition">
                          <Ban className="w-4 h-4 inline" />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <Pagination pagination={pagination} onPageChange={goToPage} onLimitChange={setPageLimit} currentLimit={limit} />
      </div>

      <RecordSaleModal key={saleFormKey} isOpen={showModal} onClose={() => setShowModal(false)} user={user}
        setConfirmData={(data, revenue) => {
          setConfirmData(data); setTotalRevenue(revenue); setShowModal(false);
          if (data.paymentStatus === 'PARTIAL') setShowPartialModal(true);
          else setShowConfirmModal(true);
        }}
        setError={setError} />
      <SaleDetailModal isOpen={showDetailModal} sale={selectedSale} isLoading={isLoadingDetail}
        onClose={() => { setShowDetailModal(false); setSelectedSale(null); }}
        onRetryFailed={async (s) => { setShowDetailModal(false); setSelectedSale(null); await retryFailedRecord('pendingSales', s._queueId); await refresh(); }}
        onDiscardFailed={async (s) => { setShowDetailModal(false); setSelectedSale(null); await discardFailedRecord('pendingSales', s._queueId); }} />
      <VoidRequestModal isOpen={showVoidModal} sale={voidTarget} isOwner={isOwner} isOnline={isOnline}
        onClose={() => { setShowVoidModal(false); setVoidTarget(null); }}
        onDone={async (message) => {
          setShowVoidModal(false); setVoidTarget(null);
          setSuccess(message);
          await refresh();
          fetchPendingVoidCount();
        }} />
      {isOwner && (
        <VoidApprovalsModal isOpen={showApprovalsModal}
          onClose={() => { setShowApprovalsModal(false); fetchPendingVoidCount(); }}
          onDone={async (message) => { setSuccess(message); await refresh(); }}
          onCountChange={setPendingVoidCount} />
      )}
      <ConfirmModal isOpen={showConfirmModal} data={confirmData} totalRevenue={totalRevenue}
        onConfirm={handleConfirmSale}
        onCancel={() => { if (isSubmitting) return; setShowConfirmModal(false); setConfirmData(null); setShowModal(true); }}
        submitting={isSubmitting} />
      <PartialPaymentModal isOpen={showPartialModal} data={confirmData} totalRevenue={totalRevenue}
        amount={partialAmount} setAmount={setPartialAmount}
        onContinue={() => {
          const amount = parseFloat(partialAmount);
          if (isNaN(amount) || amount <= 0) { setError('Please enter a valid payment amount'); return; }
          if (amount >= totalRevenue) {
            setError(`For partial payment, amount must be less than total of ₦${totalRevenue.toLocaleString()}. Choose PAID for full payment.`);
            return;
          }
          setError(''); setShowPartialModal(false);
          setConfirmData({ ...confirmData, amountPaid: amount });
          setShowConfirmModal(true);
        }}
        onCancel={() => { setShowPartialModal(false); setConfirmData(null); setPartialAmount(''); setShowModal(true); }} />
    </div>
  );
};

export default Sales;