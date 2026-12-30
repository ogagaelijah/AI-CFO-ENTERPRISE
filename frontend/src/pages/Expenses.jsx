// frontend/src/pages/Expenses.jsx
// v1.5.1 — Pending/offline banner (Sales/Inventory pattern).
// v1.5.0-prod — Offline replica: read replica-first + pullAllReplicas
//               on mount (Customers pattern), pending queue expenses
//               merged into list/summary, create queues offline with
//               clientId (idempotent replay), edit/delete online-only
//               with immediate replica update, detail replica-first.
// v1.4.0-prod — Opens ExpenseDetailModal immediately to eliminate perceived latency.

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import api from '../services/api';
import { Plus, X, CheckCircle, AlertCircle } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import Pagination from '../components/common/Pagination';
import SummaryCards from '../components/Expenses/SummaryCards';
import ExpenseTable from '../components/Expenses/ExpenseTable';
import RecordExpenseModal from '../components/Expenses/RecordExpenseModal';
import ConfirmModal from '../components/Expenses/ConfirmModal';
import ExpenseDetailModal from '../components/Expenses/ExpenseDetailModal';
import EditExpenseModal from '../components/Expenses/EditExpenseModal';
import {
  getExpensesFromReplica,
  getExpenseByIdFromReplica,
  upsertExpenseIntoReplica,
  deleteExpenseFromReplica,
} from '../db/replicaRepository';
import { pullAllReplicas } from '../db/replicaSync';
import { generateUUID } from '../db/localDB';

const PAGE_LIMIT = 50;

const Expenses = () => {
  const { user } = useAuth();
  const { isOnline, queue, addExpenseToQueue, syncQueue } = useOffline();

  const [allExpenses, setAllExpenses] = useState([]);
  const [page, setPage] = useState(1);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState('');

  const [showModal, setShowModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [selectedExpense, setSelectedExpense] = useState(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmData, setConfirmData] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [formData, setFormData] = useState({
    category: 'OTHER',
    amount: '',
    description: '',
    date: new Date().toISOString().split('T')[0],
  });

  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  const readReplica = useCallback(async () => {
    try {
      const res = await getExpensesFromReplica({ page: 1, limit: 10000 });
      setAllExpenses(res.expenses || []);
      setLoadError('');
    } catch (e) {
      setLoadError(e?.message || 'Failed to read expenses');
    } finally {
      setHasLoadedOnce(true);
    }
  }, []);

  const refresh = useCallback(async () => {
    if (isOnlineRef.current) {
      try { await pullAllReplicas(); } catch (e) { console.error('[Expenses] pull failed:', e?.message); }
    }
    await readReplica();
  }, [readReplica]);

  useEffect(() => {
    let alive = true;
    (async () => {
      await readReplica();
      if (alive && isOnlineRef.current) {
        try { await pullAllReplicas(); } catch (e) { console.error('[Expenses] pull failed:', e?.message); }
        if (alive) await readReplica();
      }
    })();
    return () => { alive = false; };
  }, [readReplica]);

  // Pending expenses finished syncing -> replica now has server rows.
  const prevPendingLenRef = useRef(0);
  useEffect(() => {
    const len = (queue || []).filter((q) => q._table === 'pendingExpenses').length;
    if (prevPendingLenRef.current > 0 && len === 0) readReplica();
    prevPendingLenRef.current = len;
  }, [queue, readReplica]);

  // Merge not-yet-synced queue expenses (deduped by client_id once
  // the server row lands in the replica).
  const mergedExpenses = useMemo(() => {
    const replicaClientIds = new Set(
      allExpenses.map((e) => e.client_id).filter(Boolean)
    );
    const pending = (queue || [])
      .filter((q) => q._table === 'pendingExpenses')
      .map((q) => {
        const d = q.data && typeof q.data === 'object' ? q.data : q;
        return {
          id: `pending-${q.id}`,
          client_id: d.clientId || d.client_id || q.id,
          category: d.category || 'OTHER',
          amount: Number(d.amount) || 0,
          description: d.description || '',
          date: d.date || String(q.createdAt || '').split('T')[0],
          synced: 0,
          _pending: true,
        };
      })
      .filter((p) => !replicaClientIds.has(p.client_id));

    return [...pending, ...allExpenses].sort((a, b) =>
      String(b.date || '').localeCompare(String(a.date || ''))
    );
  }, [allExpenses, queue]);

  const summary = useMemo(() => {
    const totalAmount = mergedExpenses.reduce(
      (sum, e) => sum + (Number(e.amount) || 0), 0
    );
    return {
      total_entries: mergedExpenses.length,
      total_amount: totalAmount,
      average_amount: mergedExpenses.length ? totalAmount / mergedExpenses.length : 0,
      categories_used: new Set(mergedExpenses.map((e) => e.category)).size,
    };
  }, [mergedExpenses]);

  const total = mergedExpenses.length;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_LIMIT));
  const safePage = Math.min(page, totalPages);
  const expenses = mergedExpenses.slice(
    (safePage - 1) * PAGE_LIMIT, safePage * PAGE_LIMIT
  );
  const pagination = {
    page: safePage, limit: PAGE_LIMIT, total, totalPages,
    hasNext: safePage < totalPages, hasPrev: safePage > 1,
  };

  const fetchExpenseDetail = async (id) => {
    setSelectedExpense(null);
    setIsLoadingDetail(true);
    setShowDetailModal(true);

    try {
      // Pending queue row: show from merged list, no server row yet.
      const pendingRow = mergedExpenses.find((e) => e.id === id);
      if (pendingRow?._pending) {
        setSelectedExpense(pendingRow);
        return;
      }
      const row = await getExpenseByIdFromReplica(id);
      if (row) setSelectedExpense(row);
      if (isOnlineRef.current) {
        try {
          const response = await api.get(`/expenses/${id}`);
          if (response.data?.success) {
            setSelectedExpense(response.data.data);
            await upsertExpenseIntoReplica(response.data.data);
            return;
          }
        } catch (e) { /* fall through to replica row */ }
      }
      if (!row) {
        setError('Failed to load expense details');
        setShowDetailModal(false);
      }
    } finally {
      setIsLoadingDetail(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    if (!formData.category.trim()) {
      setError('Category is required');
      return;
    }
    if (!formData.amount || parseFloat(formData.amount) <= 0) {
      setError('Amount must be greater than 0');
      return;
    }

    setShowModal(false);
    setConfirmData({ ...formData });
    setShowConfirmModal(true);
  };

  const resetForm = () => {
    setShowConfirmModal(false);
    setConfirmData(null);
    setFormData({
      category: 'OTHER',
      amount: '',
      description: '',
      date: new Date().toISOString().split('T')[0],
    });
  };

  const handleConfirm = async () => {
    if (isSubmitting) return;
    setError('');
    setSuccess('');
    if (!confirmData) {
      setError('No data to confirm');
      return;
    }

    const payload = {
      category: confirmData.category.trim(),
      amount: parseFloat(confirmData.amount),
      description: confirmData.description?.trim() || '',
      date: confirmData.date,
      clientId: generateUUID(),
    };

    setIsSubmitting(true);
    try {
      if (!isOnlineRef.current) {
        await addExpenseToQueue(payload);
        resetForm();
        setSuccess('Expense saved offline. It will sync when you reconnect.');
        return;
      }
      const response = await api.post('/expenses', payload);
      if (response.data?.success) {
        if (response.data.data?.id != null) {
          await upsertExpenseIntoReplica(response.data.data);
        }
        resetForm();
        setSuccess('✅ Expense recorded successfully!');
        await readReplica();
      } else {
        setError(response.data?.message || 'Failed to record expense');
      }
    } catch (error) {
      if (!error.response) {
        // Network failure: queue with same clientId, replay is idempotent.
        try {
          await addExpenseToQueue(payload);
          resetForm();
          setSuccess('Expense saved offline. It will sync when you reconnect.');
          return;
        } catch (queueError) {
          console.error('Error queueing expense:', queueError);
        }
      }
      console.error('Error recording expense:', error);
      setError(error.response?.data?.message || 'Failed to record expense');
      setShowConfirmModal(false);
      setShowModal(true);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditSubmit = async (updatedData) => {
    setError('');
    setSuccess('');
    if (selectedExpense?._pending) {
      setError('This expense has not synced yet. Edit it after it syncs.');
      return;
    }
    if (!isOnlineRef.current) {
      setError('Editing expenses needs a connection.');
      return;
    }
    try {
      const response = await api.put(`/expenses/${selectedExpense.id}`, {
        category: updatedData.category.trim(),
        amount: parseFloat(updatedData.amount),
        description: updatedData.description?.trim() || '',
        date: updatedData.date,
      });

      if (response.data?.success) {
        if (response.data.data?.id != null) {
          await upsertExpenseIntoReplica(response.data.data);
        }
        setShowEditModal(false);
        setSelectedExpense(null);
        setSuccess('✅ Expense updated successfully!');
        await readReplica();
      } else {
        setError(response.data?.message || 'Failed to update expense');
      }
    } catch (error) {
      console.error('Error updating expense:', error);
      setError(error.response?.data?.message || 'Failed to update expense');
    }
  };

  const handleDelete = async (id) => {
    const row = mergedExpenses.find((e) => e.id === id);
    if (row?._pending) {
      setError('This expense has not synced yet. Delete it after it syncs.');
      return;
    }
    if (!isOnlineRef.current) {
      setError('Deleting expenses needs a connection.');
      return;
    }
    if (!confirm('Are you sure you want to delete this expense record?')) return;
    try {
      const response = await api.delete(`/expenses/${id}`);
      if (response.data?.success) {
        await deleteExpenseFromReplica(id);
        setSuccess('✅ Expense deleted successfully!');
        await readReplica();
      } else {
        setError(response.data?.message || 'Failed to delete expense');
      }
    } catch (error) {
      console.error('Error deleting expense:', error);
      setError(error.response?.data?.message || 'Failed to delete expense');
    }
  };

  const handleCancelConfirm = () => {
    if (isSubmitting) return;
    setShowConfirmModal(false);
    setConfirmData(null);
    setShowModal(true);
  };

  if (!hasLoadedOnce) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-gray-600 dark:text-gray-400">Loading expenses...</p>
        </div>
      </div>
    );
  }

  const displayError = error || loadError;
  const pendingCount = (queue || []).filter((q) => q._table === 'pendingExpenses').length;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Expenses"
        subtitle="Operating and overhead costs"
        actions={
          <button
            onClick={() => {
              setShowModal(true);
              setError('');
              setSuccess('');
              setConfirmData(null);
            }}
            className="flex items-center space-x-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition"
          >
            <Plus className="w-5 h-5" />
            <span>Record Expense</span>
          </button>
        }
      />

      {(!isOnline || pendingCount > 0) && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>
            {!isOnline ? 'Offline - showing saved expenses.' : 'Pending expenses waiting to sync.'}
            {pendingCount > 0 && ` (${pendingCount} pending)`}
          </span>
          {isOnline && pendingCount > 0 && (
            <button onClick={() => syncQueue()} className="px-3 py-1 text-sm font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-lg">Sync now</button>
          )}
        </div>
      )}

      {displayError && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg flex items-center space-x-2">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{displayError}</span>
          <button onClick={() => setError('')} className="ml-auto text-red-500 hover:text-red-700">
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

      <SummaryCards summary={summary} />

      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 overflow-hidden">
        <ExpenseTable
          expenses={expenses}
          onView={fetchExpenseDetail}
          onEdit={(expense) => {
            setSelectedExpense(expense);
            setShowEditModal(true);
          }}
          onDelete={handleDelete}
        />
        <Pagination pagination={pagination} onPageChange={setPage} />
      </div>

      <RecordExpenseModal
        isOpen={showModal}
        form={formData}
        setForm={setFormData}
        onSubmit={handleSubmit}
        onClose={() => setShowModal(false)}
        error={error}
      />

      <ConfirmModal
        isOpen={showConfirmModal}
        data={confirmData}
        onConfirm={handleConfirm}
        onCancel={handleCancelConfirm}
        submitting={isSubmitting}
      />

      <ExpenseDetailModal
        isOpen={showDetailModal}
        expense={selectedExpense}
        isLoading={isLoadingDetail}
        onClose={() => {
          setShowDetailModal(false);
          setSelectedExpense(null);
        }}
      />

      <EditExpenseModal
        isOpen={showEditModal}
        expense={selectedExpense}
        onSubmit={handleEditSubmit}
        onClose={() => {
          setShowEditModal(false);
          setSelectedExpense(null);
        }}
        error={error}
        setError={setError}
      />
    </div>
  );
};

export default Expenses;