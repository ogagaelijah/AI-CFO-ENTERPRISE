// frontend/src/pages/Debtors.jsx
// v2.0.3 — Ledger labels: Total Owed → Total Credit Given,
//          Owed → Credit Given, Paid → Total Paid (migration 047).
// v2.0.2 — Offline optimistic payment sets last_payment_date +
//          last_payment_amount.
// v2.0.1 — Phase M6-W: offline-first replica-backed Debtors, hardened.
//          - Read: replica-first (getDebtorsFromReplica) + pullAllReplicas on mount.
//          - Search/pagination: client-side (works offline), URL search debounce.
//          - Summary: global (all debtors), not changed by search.
//          - Payment: online → POST /debtors/:id/payment with clientId;
//            offline → pendingDebtorPayments queue + optimistic balance.
//          - Create/Delete: online only (no offline queue for these).
//          - Preserves v1.2.0: summary cards, row actions, modals.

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

    // Overdue is a subset of active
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
  useAuth();
  const { isOnline, queue, syncQueue, addDebtorPaymentToQueue } = useOffline();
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

  // Search input → URL (debounced, preserves cursor)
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

  // URL → search input (back/forward, clear)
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

  // Mount only: read replica, pull, re-read. Search must not pull.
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
      if (q._table !== 'pendingDebtorPayments') continue;
      const id = q.debtorId ?? q.payload?.debtorId ?? q.data?.debtorId ?? q.debtor_id;
      if (id != null) map.set(Number(id), (map.get(Number(id)) || 0) + 1);
    }
    return map;
  }, [queue]);

  const pendingCount = useMemo(
    () => (queue || []).filter((q) => q._table === 'pendingDebtorPayments').length,
    [queue]
  );

  // Re-read replica when pending count changes (queued or synced)
  const prevQueueLenRef = useRef(pendingCount);
  useEffect(() => {
    if (prevQueueLenRef.current !== pendingCount) readReplica();
    prevQueueLenRef.current = pendingCount;
  }, [pendingCount, readReplica]);

  // Client-side search (offline-safe)
  const filteredRows = useMemo(() => {
    const q = urlSearch.trim().toLowerCase();
    if (!q) return allRows;
    return allRows.filter((d) =>
      [d.customer_name, d.customer_type, d.phone].some((v) =>
        String(v || '').toLowerCase().includes(q)
      )
    );
  }, [allRows, urlSearch]);

  // Client-side pagination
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

  // Global summary, not search-filtered
  const summary = useMemo(() => computeSummary(allRows), [allRows]);

  const handlePaymentSubmit = async ({ debtorId, amount, notes, paymentMethod, clientId, offline }) => {
    if (!offline) throw new Error('Online payment must be handled by modal');

    const amt = round2(amount);
    if (!(amt > 0)) throw new Error('Payment amount must be greater than 0');

    await addDebtorPaymentToQueue(
      { debtorId, amount: amt, notes, paymentMethod, clientId },
      { debtorId, clientId }
    );

    // Optimistic balance, transactional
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
        // ★ v2.0.2
        last_payment_date: new Date().toISOString(),
        last_payment_amount: amt,
        updated_at: new Date().toISOString(),
      });
    });

    await readReplica();
  };

  const handleDeleteDebtor = async () => {
    if (!selectedDebtor) return;
    if (!isOnlineRef.current) {
      setError('Deleting requires a connection.');
      return;
    }
    try {
      const response = await api.delete(`/debtors/${selectedDebtor.id}`);
      if (!response.data?.success) {
        throw new Error(response.data?.message || 'Failed to delete debtor');
      }
      await db.debtors.delete(Number(selectedDebtor.id));
      setSuccess('✅ Debtor deleted successfully!');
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
        icon: '✅',
      };
    }
    const dueStr = debtor.due_date ? String(debtor.due_date).slice(0, 10) : null;
    if (dueStr && dueStr < localToday()) {
      return {
        label: 'Overdue',
        color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400',
        icon: '🔴',
      };
    }
    return {
      label: 'Active',
      color: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400',
      icon: '🟡',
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
            onClick={() => {
              if (!isOnline) {
                setError('Adding a debtor requires a connection.');
                return;
              }
              setAddModalOpen(true);
            }}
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
            {!isOnline ? 'Offline — showing saved debtors.' : 'Pending debtor payments waiting to sync.'}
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
            {/* ★ v2.0.3 */}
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
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Customer
                </th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Credit Given
                </th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Total Paid
                </th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Balance
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Status
                </th>
                <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Due Date
                </th>
                <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">
                  Actions
                </th>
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
                  const pendingForDebtor = pendingByDebtor.get(Number(debtor.id)) || 0;

                  return (
                    <tr key={debtor.id} className="hover:bg-gray-50 dark:hover:bg-slate-700/50 transition">
                      <td className="px-4 py-3">
                        <div>
                          <p className="text-sm font-medium text-gray-900 dark:text-white">
                            {debtor.customer_name}
                            {pendingForDebtor > 0 && (
                              <span className="ml-2 px-2 py-0.5 rounded-full text-[11px] font-medium bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">
                                Pending {pendingForDebtor}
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
                        <span
                          className={`text-sm font-medium ${
                            balance > 0
                              ? 'text-red-600 dark:text-red-400'
                              : 'text-green-600 dark:text-green-400'
                          }`}
                        >
                          {formatMoney(balance)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-sm">
                        <span className={`px-2 py-1 rounded-full text-xs font-medium ${status.color}`}>
                          {status.icon} {status.label}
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
                        {isPaid && (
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
        onSuccess={async (created) => {
          if (created && created.id != null) {
            try {
              await upsertDebtorIntoReplica(created);
            } catch {}
          }
          await refresh();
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
        isOnline={isOnline}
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