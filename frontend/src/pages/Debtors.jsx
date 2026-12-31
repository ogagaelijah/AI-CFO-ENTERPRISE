// frontend/src/pages/Debtors.jsx
// v2.4.0 - Payment on pending-sale derived row: modal forced
//          offline queue path, payment queued with debtorId
//          "pending_sale:<saleClientId>" + pendingSaleClientId.
//          syncService v2.6.0 rewrites to server debtorId after
//          sale sync. Derived row subtracts queued payments.
//          Delete still blocked on derived rows.
// v2.3.0 - Offline delete: pendingDebtorDeletes queue + snapshot,
//          replica row removed immediately, queued-delete rows
//          filtered from list/summary. Temp/pending-sale blocked.
// v2.2.0 - Pending PARTIAL/UNPAID offline sales derived into
//          pending debtor rows (display only, from queue).
// v2.1.0 - Offline create: pendingDebtors queue + temp replica row.
// v2.0.3 - Ledger labels: Total Credit Given / Credit Given / Total Paid.
// v2.0.2 - Offline optimistic payment sets last_payment_date + amount.
// v2.0.1 - Phase M6-W: offline-first replica-backed Debtors.

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import api from '../services/api';
import { db } from '../db/localDB';
import { getDebtorsFromReplica, upsertDebtorIntoReplica } from '../db/replicaRepository';
import { pullAllReplicas } from '../db/replicaSync';
import {
  Plus, RefreshCw, Users, DollarSign, TrendingDown, AlertTriangle,
  Eye, CreditCard, Trash2, X, CheckCircle, AlertCircle, Search,
} from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import Pagination from '../components/common/Pagination';
import AddDebtorModal from '../components/debtors/AddDebtorModal';
import RecordPaymentModal from '../components/debtors/RecordPaymentModal';
import DebtorDetailModal from '../components/debtors/DebtorDetailModal';
import DeleteDebtorModal from '../components/debtors/DeleteDebtorModal';

const DEFAULT_LIMIT = 10;
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const formatMoney = (n) =>
  `₦${round2(n).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
const localToday = () => {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
};

const computeSummary = (rows) => {
  const todayStr = localToday();
  let total_owed = 0;
  let total_paid = 0;
  let total_outstanding = 0;
  let active_count = 0;
  let paid_count = 0;
  let overdue_count = 0;
  for (const d of rows) {
    total_owed += Number(d.total_owed) || 0;
    total_paid += Number(d.amount_paid) || 0;
    total_outstanding += Number(d.balance_remaining) || 0;
    if ((Number(d.balance_remaining) || 0) <= 0 || d.status === 'PAID') {
      paid_count += 1;
      continue;
    }
    active_count += 1;
    const dueStr = d.due_date ? String(d.due_date).slice(0, 10) : null;
    if (dueStr && dueStr < todayStr) overdue_count += 1;
  }
  return {
    total_debtors: rows.length,
    total_owed: round2(total_owed),
    total_paid: round2(total_paid),
    total_outstanding: round2(total_outstanding),
    active_count,
    paid_count,
    overdue_count,
  };
};

const Debtors = () => {
  const { user } = useAuth();
  const { isOnline, queue, syncQueue, addDebtorToQueue, addDebtorPaymentToQueue, addDebtorDeleteToQueue } = useOffline();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlSearch = searchParams.get('search') || '';
  const [searchInput, setSearchInput] = useState(urlSearch);
  const [page, setPage] = useState(1);
  const [limit] = useState(DEFAULT_LIMIT);
  const [allRows, setAllRows] = useState([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [addModalOpen, setAddModalOpen] = useState(false);
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  const [detailModalOpen, setDetailModalOpen] = useState(false);
  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [selectedDebtor, setSelectedDebtor] = useState(null);
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(''), 4000);
    return () => clearTimeout(t);
  }, [success]);

  useEffect(() => {
    const t = setTimeout(() => {
      if (searchInput === urlSearch) return;
      setSearchParams(
        (prev) => {
          const sp = new URLSearchParams(prev);
          const v = searchInput.trim();
          if (v) sp.set('search', v);
          else sp.delete('search');
          sp.delete('page');
          return sp;
        },
        { replace: true }
      );
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  useEffect(() => {
    if (urlSearch !== searchInput) setSearchInput(urlSearch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSearch]);

  const readReplica = useCallback(async () => {
    try {
      const rows = await getDebtorsFromReplica({});
      setAllRows(rows || []);
      setLoadError('');
    } catch (e) {
      setLoadError(e?.message || 'Failed to read debtors');
    } finally {
      setHasLoadedOnce(true);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (isOnlineRef.current) {
      try {
        await pullAllReplicas();
      } catch (e) {
        console.error('[Debtors] pull failed:', e?.message);
      }
    }
    await readReplica();
  }, [readReplica]);

  useEffect(() => {
    let alive = true;
    (async () => {
      await readReplica();
      if (alive && isOnlineRef.current) {
        try {
          await pullAllReplicas();
        } catch (e) {
          console.error('[Debtors] pull failed:', e?.message);
        }
        if (alive) await readReplica();
      }
    })();
    return () => {
      alive = false;
    };
  }, [readReplica]);

  const pendingByDebtor = useMemo(() => {
    const map = new Map();
    for (const q of queue || []) {
      if (q._table === 'pendingDebtorPayments') {
        const id = q.debtorId ?? q.payload?.debtorId ?? q.data?.debtorId ?? q.debtor_id;
        if (id != null) map.set(String(id), (map.get(String(id)) || 0) + 1);
      } else if (q._table === 'pendingDebtors') {
        const id = q.tempId ?? q.payload?.tempId ?? q.data?.tempId;
        if (id != null) map.set(String(id), (map.get(String(id)) || 0) + 1);
      }
    }
    return map;
  }, [queue]);

  const pendingDeleteIds = useMemo(() => {
    const ids = new Set();
    for (const q of queue || []) {
      if (q._table !== 'pendingDebtorDeletes') continue;
      const id = q.debtorId ?? q.payload?.debtorId ?? q.data?.debtorId ?? q.debtor_id;
      if (id != null) ids.add(Number(id));
    }
    return ids;
  }, [queue]);

  // v2.4.0: queued payments against pending sales, by saleClientId
  const pendingSalePayments = useMemo(() => {
    const map = new Map();
    for (const q of queue || []) {
      if (q._table !== 'pendingDebtorPayments') continue;
      const d = q.data || q.payload || q;
      const debtorId = q.debtorId ?? d.debtorId ?? null;
      const saleClientId =
        q.pendingSaleClientId ?? d.pendingSaleClientId ??
        (typeof debtorId === 'string' && debtorId.startsWith('pending_sale:')
          ? debtorId.slice('pending_sale:'.length)
          : null);
      if (!saleClientId) continue;
      const amt = round2(d.amount ?? q.amount ?? 0);
      const prev = map.get(String(saleClientId)) || { total: 0, count: 0 };
      map.set(String(saleClientId), { total: round2(prev.total + amt), count: prev.count + 1 });
    }
    return map;
  }, [queue]);

  const pendingSaleDebtors = useMemo(() => {
    const rows = [];
    for (const q of queue || []) {
      if (q._table !== 'pendingSales') continue;
      const d = q.data || q;
      const status = String(d.paymentStatus || d.payment_status || '').toUpperCase();
      if (status !== 'PARTIAL' && status !== 'UNPAID') continue;

      const saleClientId = d.clientId || q.clientId || q.id;
      const itemsTotal = (d._displayItems || d.items || []).reduce(
        (sum, it) => sum + (Number(it.quantity) || 0) * (Number(it.sellingPrice) || 0),
        0
      );
      const total = round2(d._displayTotal ?? d.totalRevenue ?? itemsTotal);
      const paidAtSale = status === 'PARTIAL' ? round2(d.amountPaid ?? d.amount_paid ?? 0) : 0;
      const queued = pendingSalePayments.get(String(saleClientId)) || { total: 0, count: 0 };
      const paid = round2(Math.min(total, paidAtSale + queued.total));
      const balance = round2(Math.max(0, total - paid));
      if (!(balance > 0) && queued.count === 0) continue;

      const saleDateRaw = d.saleDate || d.date || q.createdAt || new Date().toISOString();
      const due = new Date(saleDateRaw);
      if (!Number.isNaN(due.getTime())) {
        due.setDate(due.getDate() + (Number(d.dueDays ?? 3) || 0));
      }

      rows.push({
        id: `pending-sale-${q.id}`,
        business_id: d.businessId || user?.businessId || user?.id || null,
        customer_name: d.customerName || d.customer_name || 'Walk-in',
        customer_id: null,
        customer_type: 'CUSTOMER',
        phone: d.customerPhone || d.phone || null,
        total_owed: total,
        amount_paid: paid,
        balance_remaining: balance,
        status: balance <= 0 ? 'PAID' : 'ACTIVE',
        due_date: Number.isNaN(due.getTime()) ? null : due.toISOString().slice(0, 10),
        last_payment_date: paid > 0 ? String(saleDateRaw).slice(0, 10) : null,
        last_payment_amount: queued.total > 0 ? queued.total : paid > 0 ? paid : null,
        reference_type: 'SALE',
        reference_id: null,
        notes: d.notes || '',
        client_id: saleClientId,
        created_at: q.createdAt || saleDateRaw,
        updated_at: q.createdAt || saleDateRaw,
        deleted_at: null,
        synced: 0,
        _fromPendingSale: true,
        _queueId: q.id,
        _saleClientId: saleClientId,
      });
    }
    return rows;
  }, [queue, user, pendingSalePayments]);

  const displayRows = useMemo(
    () => [...pendingSaleDebtors, ...allRows].filter((d) => !pendingDeleteIds.has(Number(d.id))),
    [pendingSaleDebtors, allRows, pendingDeleteIds]
  );

  const pendingCount = useMemo(
    () => (queue || []).filter(
      (q) => q._table === 'pendingDebtorPayments' || q._table === 'pendingDebtors' || q._table === 'pendingDebtorDeletes'
    ).length + pendingSaleDebtors.length,
    [queue, pendingSaleDebtors]
  );

  const prevQueueLenRef = useRef(pendingCount);
  useEffect(() => {
    if (prevQueueLenRef.current !== pendingCount) readReplica();
    prevQueueLenRef.current = pendingCount;
  }, [pendingCount, readReplica]);

  const filteredRows = useMemo(() => {
    const q = urlSearch.trim().toLowerCase();
    if (!q) return displayRows;
    return displayRows.filter((d) =>
      [d.customer_name, d.customer_type, d.phone].some((v) =>
        String(v || '').toLowerCase().includes(q)
      )
    );
  }, [displayRows, urlSearch]);

  const total = filteredRows.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const safePage = Math.min(page, totalPages);
  const pageRows = filteredRows.slice((safePage - 1) * limit, safePage * limit);
  const pagination = {
    page: safePage,
    limit,
    total,
    totalPages,
    hasNext: safePage < totalPages,
    hasPrev: safePage > 1,
  };
  const summary = useMemo(() => computeSummary(displayRows), [displayRows]);

  const handleOfflineCreate = async (payload) => {
    const tempId = -(Date.now() * 1000 + Math.floor(Math.random() * 1000));
    const now = new Date().toISOString();
    const row = {
      id: tempId,
      business_id: user?.businessId || user?.id || null,
      customer_name: payload.customerName ?? '',
      customer_id: null,
      customer_type: payload.customerType || 'CUSTOMER',
      phone: payload.phone ?? null,
      total_owed: round2(payload.totalOwed),
      amount_paid: 0,
      balance_remaining: round2(payload.totalOwed),
      status: 'ACTIVE',
      due_date: payload.dueDate ?? null,
      last_payment_date: null,
      last_payment_amount: null,
      reference_type: null,
      reference_id: null,
      notes: payload.notes || '',
      client_id: payload.clientId,
      created_at: now,
      updated_at: now,
      deleted_at: null,
      synced: 0,
    };
    await db.debtors.put(row);
    await addDebtorToQueue(
      { ...payload, tempId },
      { clientId: payload.clientId, tempId }
    );
    await readReplica();
    return row;
  };

  const handlePaymentSubmit = async ({ debtorId, amount, notes, paymentMethod, clientId, offline }) => {
    if (!offline) throw new Error('Online payment must be handled by modal');
    const amt = round2(amount);
    if (!(amt > 0)) throw new Error('Payment amount must be greater than 0');

    // v2.4.0: pending-sale derived row has no server debtor id yet
    if (selectedDebtor?._fromPendingSale) {
      const saleClientId = selectedDebtor._saleClientId || selectedDebtor.client_id;
      if (!saleClientId) throw new Error('Pending sale reference missing, cannot queue payment');
      const marker = `pending_sale:${saleClientId}`;
      await addDebtorPaymentToQueue(
        { debtorId: marker, pendingSaleClientId: saleClientId, amount: amt, notes, paymentMethod, clientId },
        { debtorId: marker, pendingSaleClientId: saleClientId, clientId }
      );
      await readReplica();
      return;
    }

    await addDebtorPaymentToQueue(
      { debtorId, amount: amt, notes, paymentMethod, clientId },
      { debtorId, clientId }
    );

    await db.transaction('rw', db.debtors, async () => {
      const row = await db.debtors.get(Number(debtorId));
      if (!row) return;
      const nextBal = round2(Math.max(0, (Number(row.balance_remaining) || 0) - amt));
      const nextPaid = round2(
        Math.min(Number(row.total_owed) || Infinity, (Number(row.amount_paid) || 0) + amt)
      );
      await db.debtors.put({
        ...row,
        balance_remaining: nextBal,
        amount_paid: nextPaid,
        status: nextBal <= 0 ? 'PAID' : row.status === 'PAID' ? 'ACTIVE' : row.status || 'ACTIVE',
        last_payment_date: new Date().toISOString(),
        last_payment_amount: amt,
        updated_at: new Date().toISOString(),
      });
    });

    await readReplica();
  };

  const handleDeleteDebtor = async () => {
    if (!selectedDebtor) return;
    if (selectedDebtor._fromPendingSale || Number(selectedDebtor.id) < 0 || Number(selectedDebtor.synced) === 0) {
      setError('This debtor has not synced yet. Delete after sync.');
      return;
    }
    if (!isOnlineRef.current) {
      try {
        const snapshot = await db.debtors.get(Number(selectedDebtor.id)) || { ...selectedDebtor };
        await addDebtorDeleteToQueue(
          { debtorId: Number(selectedDebtor.id), snapshot },
          { debtorId: Number(selectedDebtor.id) }
        );
        await db.debtors.delete(Number(selectedDebtor.id));
        setSuccess('Debtor deleted offline, will sync when online.');
        setDeleteModalOpen(false);
        setSelectedDebtor(null);
        await readReplica();
      } catch (error) {
        setError(error.message || 'Failed to delete debtor offline');
      }
      return;
    }
    try {
      const response = await api.delete(`/debtors/${selectedDebtor.id}`);
      if (!response.data?.success) {
        throw new Error(response.data?.message || 'Failed to delete debtor');
      }
      await db.debtors.delete(Number(selectedDebtor.id));
      setSuccess('Debtor deleted successfully!');
      setDeleteModalOpen(false);
      setSelectedDebtor(null);
      await refresh();
    } catch (error) {
      setError(error.response?.data?.message || error.message || 'Failed to delete debtor');
    }
  };

  const handleClearSearch = async () => {
    setSearchInput('');
    setPage(1);
    setSearchParams(
      (prev) => {
        const sp = new URLSearchParams(prev);
        sp.delete('search');
        sp.delete('page');
        return sp;
      },
      { replace: true }
    );
    await refresh();
  };

  const getStatusBadge = (debtor) => {
    if ((Number(debtor.balance_remaining) || 0) <= 0 || debtor.status === 'PAID') {
      return {
        label: 'Paid',
        color: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400',
        icon: '',
      };
    }
    const dueStr = debtor.due_date ? String(debtor.due_date).slice(0, 10) : null;
    if (dueStr && dueStr < localToday()) {
      return {
        label: 'Overdue',
        color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
        icon: '',
      };
    }
    return {
      label: 'Active',
      color: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400',
      icon: '',
    };
  };

  const formatDate = (date) => {
    if (!date) return 'N/A';
    return new Date(date).toLocaleDateString('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  };

  if (!hasLoadedOnce) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-gray-600 dark:text-gray-400">Loading debtors...</p>
        </div>
      </div>
    );
  }

  const displayError = error || loadError;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Debtors"
        subtitle="Customers who owe you money"
        actions={
          <button
            onClick={() => setAddModalOpen(true)}
            className="flex items-center space-x-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition"
          >
            <Plus className="w-5 h-5" />
            <span>Add Debtor</span>
          </button>
        }
      />

      {(!isOnline || pendingCount > 0) && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>
            {!isOnline ? 'Offline, showing saved debtors.' : 'Pending debtor changes waiting to sync.'}
            {pendingCount > 0 && ` (${pendingCount} pending)`}
          </span>
          {isOnline && pendingCount > 0 && (
            <button
              onClick={() => syncQueue()}
              className="px-3 py-1 text-sm font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-lg"
            >
              Sync now
            </button>
          )}
        </div>
      )}

      {displayError && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg flex items-center space-x-2">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{displayError}</span>
          <button
            onClick={() => {
              setError('');
              setLoadError('');
            }}
            className="ml-auto text-red-500 hover:text-red-700"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {success && (
        <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-400 px-4 py-3 rounded-lg flex items-center space-x-2">
          <CheckCircle className="w-5 h-5 flex-shrink-0" />
          <span>{success}</span>
          <button onClick={() => setSuccess('')} className="ml-auto text-green-500 hover:text-green-700">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 p-4">
          <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400">
            <Users className="w-4 h-4" />
            <span className="text-xs">Active Debtors</span>
          </div>
          <p className="text-xl font-bold text-gray-900 dark:text-white mt-1">
            {summary.active_count || 0}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 p-4">
          <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400">
            <DollarSign className="w-4 h-4" />
            <span className="text-xs">Total Credit Given</span>
          </div>
          <p className="text-xl font-bold text-gray-900 dark:text-white mt-1">
            {formatMoney(summary.total_owed)}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 p-4">
          <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400">
            <TrendingDown className="w-4 h-4 text-red-500" />
            <span className="text-xs">Outstanding</span>
          </div>
          <p className="text-xl font-bold text-red-600 dark:text-red-400 mt-1">
            {formatMoney(summary.total_outstanding)}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 p-4">
          <div className="flex items-center space-x-2 text-gray-500 dark:text-gray-400">
            <AlertTriangle className="w-4 h-4 text-yellow-500" />
            <span className="text-xs">Overdue</span>
          </div>
          <p
            className={`text-xl font-bold mt-1 ${
              summary.overdue_count > 0
                ? 'text-yellow-600 dark:text-yellow-400'
                : 'text-gray-900 dark:text-white'
            }`}
          >
            {summary.overdue_count || 0}
          </p>
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1 flex space-x-2">
          <div className="flex-1 relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => {
                setSearchInput(e.target.value);
                setPage(1);
              }}
              placeholder="Search debtors by name or type..."
              className="w-full pl-9 pr-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
            />
          </div>
          <button
            onClick={handleClearSearch}
            className="px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition"
            title="Clear search and refresh"
          >
            <RefreshCw className="w-5 h-5" />
          </button>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-gray-50 dark:bg-slate-700">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Customer</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Credit Given</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Total Paid</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Balance</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Status</th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Due Date</th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200 dark:divide-slate-700">
              {pageRows.length === 0 ? (
                <tr>
                  <td colSpan="7" className="px-4 py-8 text-center text-gray-500 dark:text-gray-400">
                    {urlSearch ? 'No debtors match your search.' : 'No debtors found. Add your first debtor!'}
                  </td>
                </tr>
              ) : (
                pageRows.map((debtor) => {
                  const status = getStatusBadge(debtor);
                  const balance = Number(debtor.balance_remaining) || 0;
                  const daysOverdue =
                    debtor.due_date && balance > 0
                      ? Math.ceil((new Date() - new Date(debtor.due_date)) / (1000 * 60 * 60 * 24))
                      : 0;
                  const isPaid = balance <= 0 || debtor.status === 'PAID';
                  const pendingForDebtor = debtor._fromPendingSale
                    ? (pendingSalePayments.get(String(debtor._saleClientId))?.count || 0)
                    : (pendingByDebtor.get(String(debtor.id)) || 0);
                  const isPendingCreate = Number(debtor.synced) === 0;

                  return (
                    <tr key={debtor.id} className="hover:bg-gray-50 dark:hover:bg-slate-700/50 transition">
                      <td className="px-4 py-3">
                        <div>
                          <p className="text-sm font-medium text-gray-900 dark:text-white">
                            {debtor.customer_name}
                            {(pendingForDebtor > 0 || isPendingCreate) && (
                              <span className="ml-2 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                                Pending{pendingForDebtor > 1 ? ` ${pendingForDebtor}` : ''}
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            {debtor.customer_type || 'CUSTOMER'}
                            {debtor.phone && ` • ${debtor.phone}`}
                          </p>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right text-sm font-medium text-gray-900 dark:text-white">
                        {formatMoney(debtor.total_owed)}
                      </td>
                      <td className="px-4 py-3 text-right text-sm text-gray-600 dark:text-gray-300">
                        {formatMoney(debtor.amount_paid)}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span className={`text-sm font-medium ${balance > 0 ? 'text-red-600 dark:text-red-400' : 'text-green-600 dark:text-green-400'}`}>
                          {formatMoney(balance)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm">
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${status.color}`}>
                          {status.label}
                          {status.label === 'Overdue' && daysOverdue > 0 && ` (${daysOverdue}d)`}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm text-gray-600 dark:text-gray-300">
                        {debtor.due_date ? formatDate(debtor.due_date) : 'N/A'}
                      </td>
                      <td className="px-4 py-3 text-right space-x-1">
                        <button
                          onClick={() => {
                            setSelectedDebtor(debtor);
                            setDetailModalOpen(true);
                          }}
                          className="p-1 text-gray-400 hover:text-primary-600 dark:hover:text-gold-400 transition"
                          title="View Details"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        {!isPaid && (
                          <button
                            onClick={() => {
                              setSelectedDebtor(debtor);
                              setPaymentModalOpen(true);
                            }}
                            className="p-1 text-gray-400 hover:text-green-600 dark:hover:text-green-400 transition"
                            title="Record Payment"
                          >
                            <CreditCard className="w-4 h-4" />
                          </button>
                        )}
                        {isPaid && !isPendingCreate && !debtor._fromPendingSale && (
                          <button
                            onClick={() => {
                              setSelectedDebtor(debtor);
                              setDeleteModalOpen(true);
                            }}
                            className="p-1 text-gray-400 hover:text-red-600 transition"
                            title="Delete"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          pagination={pagination}
          onPageChange={(p) => setPage(Math.min(totalPages, Math.max(1, p)))}
        />
      </div>

      <AddDebtorModal
        isOpen={addModalOpen}
        onClose={() => setAddModalOpen(false)}
        isOnline={isOnline}
        onOfflineCreate={handleOfflineCreate}
        onSuccess={async (created) => {
          if (created?._offline) {
            await readReplica();
          } else {
            if (created && created.id != null) {
              try {
                await upsertDebtorIntoReplica(created);
              } catch {}
            }
            await refresh();
          }
          setAddModalOpen(false);
        }}
      />

      <RecordPaymentModal
        isOpen={paymentModalOpen}
        onClose={() => {
          setPaymentModalOpen(false);
          setSelectedDebtor(null);
        }}
        onSuccess={async (result) => {
          if (result?.offline) {
            await readReplica();
          } else if (result?.debtor && result.debtor.id != null) {
            try {
              await upsertDebtorIntoReplica(result.debtor);
            } catch {}
            await readReplica();
          } else {
            await refresh();
          }
          setPaymentModalOpen(false);
          setSelectedDebtor(null);
        }}
        onOfflinePay={handlePaymentSubmit}
        debtor={selectedDebtor}
        isOnline={isOnline && !selectedDebtor?._fromPendingSale}
      />

      <DebtorDetailModal
        isOpen={detailModalOpen}
        onClose={() => {
          setDetailModalOpen(false);
          setSelectedDebtor(null);
        }}
        debtor={selectedDebtor}
        onPaymentClick={() => {
          setDetailModalOpen(false);
          setPaymentModalOpen(true);
        }}
        onDeleteClick={() => {
          if (selectedDebtor?._fromPendingSale) return;
          setDetailModalOpen(false);
          setDeleteModalOpen(true);
        }}
      />

      <DeleteDebtorModal
        isOpen={deleteModalOpen}
        onClose={() => {
          setDeleteModalOpen(false);
          setSelectedDebtor(null);
        }}
        onConfirm={handleDeleteDebtor}
        debtor={selectedDebtor}
      />
    </div>
  );
};

export default Debtors;