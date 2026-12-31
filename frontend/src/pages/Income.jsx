// frontend/src/pages/Income.jsx
// v1.3.1 - Success banner auto-dismisses after 4s (was staying until
//          refresh after offline save + sync).
// v1.3.0 - Offline replica: list reads income replica + pendingIncome
//          queue merged (pending flagged), summary computed locally.
//          Create offline queues via addIncomeToQueue with clientId
//          (idempotent replay), online POST upserts replica.
//          Edit/delete/detail of pending rows blocked, edit/delete
//          require online (same rule as Expenses).
// v1.2.0-prod - Opens IncomeDetailModal immediately to eliminate perceived latency.

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import api from '../services/api';
import { db } from '../db/localDB';
import { pullIncome, upsertIncomeIntoReplica } from '../db/replicaRepository';
import { Plus, X, CheckCircle, AlertCircle } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import SummaryCards from '../components/Income/SummaryCards';
import IncomeTable from '../components/Income/IncomeTable';
import RecordIncomeModal from '../components/Income/RecordIncomeModal';
import ConfirmModal from '../components/Income/ConfirmModal';
import IncomeDetailModal from '../components/Income/IncomeDetailModal';
import EditIncomeModal from '../components/Income/EditIncomeModal';

const emptySummary = {
  total_entries: 0,
  total_amount: 0,
  average_amount: 0,
  sources_used: 0,
};

const makeClientId = () =>
  (crypto?.randomUUID ? crypto.randomUUID() : `inc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`);

const normalizeRow = (r) => ({
  ...r,
  id: r.id,
  source: r.source || 'OTHER',
  amount: Number(r.amount) || 0,
  description: r.description || '',
  date: r.date || r.income_date || r.created_at || r.createdAt || null,
  client_id: r.client_id || r.clientId || null,
});

const Income = () => {
  const { user } = useAuth();
  const { isOnline, queue, addIncomeToQueue } = useOffline();
  const [incomes, setIncomes] = useState([]);
  const [isLoading, setIsLoading] = useState(true);

  const [showModal, setShowModal] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [showDetailModal, setShowDetailModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [selectedIncome, setSelectedIncome] = useState(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [confirmData, setConfirmData] = useState(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [formData, setFormData] = useState({
    source: 'OTHER',
    amount: '',
    description: '',
    date: new Date().toISOString().split('T')[0],
  });

  const pendingIncome = useMemo(
    () => (queue || []).filter((r) => r._table === 'pendingIncome'),
    [queue]
  );

  // v1.3.1: auto-dismiss success banner.
  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(''), 4000);
    return () => clearTimeout(t);
  }, [success]);

  const loadFromReplica = useCallback(async () => {
    let rows = [];
    try {
      if (db.income) rows = await db.income.toArray();
    } catch (e) {
      console.error('Error reading income replica:', e);
    }
    rows = rows.filter((r) => !r.deleted_at).map(normalizeRow);

    const serverClientIds = new Set(rows.map((r) => r.client_id).filter(Boolean));
    const pendingRows = pendingIncome
      .map((r) => {
        const d = r.data && typeof r.data === 'object' ? r.data : r;
        return normalizeRow({
          ...d,
          id: d.clientId || r.id,
          clientId: d.clientId || r.id,
          _pending: true,
        });
      })
      .filter((r) => !serverClientIds.has(r.client_id));

    const merged = [...pendingRows, ...rows].sort((a, b) =>
      String(b.date || '').localeCompare(String(a.date || ''))
    );
    setIncomes(merged);
    return merged;
  }, [pendingIncome]);

  const fetchIncome = useCallback(async () => {
    setError('');
    // Replica first: instant render online or offline.
    await loadFromReplica();
    setIsLoading(false);

    if (!isOnline) return;
    try {
      await pullIncome();
      await loadFromReplica();
    } catch (e) {
      console.error('Error pulling income:', e);
      // Replica already shown, do not blank the page on pull failure.
    }
  }, [isOnline, loadFromReplica]);

  useEffect(() => {
    fetchIncome();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-merge when queue changes (queued offline, or synced and removed).
  useEffect(() => {
    loadFromReplica();
  }, [loadFromReplica]);

  const summary = useMemo(() => {
    if (!incomes.length) return emptySummary;
    const total = incomes.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    return {
      total_entries: incomes.length,
      total_amount: total,
      average_amount: total / incomes.length,
      sources_used: new Set(incomes.map((r) => r.source).filter(Boolean)).size,
    };
  }, [incomes]);

  const fetchIncomeDetail = async (id) => {
    const local = incomes.find((r) => String(r.id) === String(id));
    setSelectedIncome(local || null);
    setShowDetailModal(true);

    if (!local || local._pending || !isOnline) return;
    setIsLoadingDetail(true);
    try {
      const response = await api.get(`/income/${id}`);
      if (response.data?.success) {
        setSelectedIncome(normalizeRow(response.data.data));
      }
    } catch (e) {
      console.error('Error fetching income detail:', e);
      // Keep local row shown instead of closing modal.
    } finally {
      setIsLoadingDetail(false);
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!formData.source.trim()) {
      setError('Source is required');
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
      source: 'OTHER',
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
    setIsSubmitting(true);

    const payload = {
      source: confirmData.source.trim(),
      amount: parseFloat(confirmData.amount),
      description: confirmData.description?.trim() || '',
      date: confirmData.date,
      clientId: makeClientId(),
    };

    try {
      if (!isOnline) {
        await addIncomeToQueue(payload);
        resetForm();
        setSuccess('Saved offline. Will sync when connection returns.');
        return;
      }
      const response = await api.post('/income', payload);
      if (response.data?.success) {
        const saved = response.data.data;
        if (saved?.id != null) {
          try { await upsertIncomeIntoReplica(saved); } catch { /* pull corrects */ }
        }
        resetForm();
        setSuccess('Income recorded successfully!');
        await fetchIncome();
      } else {
        setError(response.data?.message || 'Failed to record income');
      }
    } catch (e) {
      console.error('Error recording income:', e);
      if (!e.response) {
        // Network died mid-request: queue it, clientId prevents duplicate
        // if the server actually received the first attempt.
        try {
          await addIncomeToQueue(payload);
          resetForm();
          setSuccess('Connection lost. Saved offline, will sync automatically.');
          return;
        } catch { /* fall through to error */ }
      }
      setError(e.response?.data?.message || 'Failed to record income');
      setShowConfirmModal(false);
      setShowModal(true);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleEditSubmit = async (updatedData) => {
    setError('');
    setSuccess('');
    if (selectedIncome?._pending) {
      setError('This record is still pending sync. Edit after it syncs.');
      return;
    }
    if (!isOnline) {
      setError('You are offline. Editing income requires connection.');
      return;
    }
    try {
      const response = await api.put(`/income/${selectedIncome.id}`, {
        source: updatedData.source.trim(),
        amount: parseFloat(updatedData.amount),
        description: updatedData.description?.trim() || '',
        date: updatedData.date,
      });
      if (response.data?.success) {
        const saved = response.data.data;
        if (saved?.id != null) {
          try { await upsertIncomeIntoReplica(saved); } catch { /* pull corrects */ }
        }
        setShowEditModal(false);
        setSelectedIncome(null);
        setSuccess('Income updated successfully!');
        await fetchIncome();
      } else {
        setError(response.data?.message || 'Failed to update income');
      }
    } catch (e) {
      console.error('Error updating income:', e);
      setError(e.response?.data?.message || 'Failed to update income');
    }
  };

  const handleDelete = async (id) => {
    const row = incomes.find((r) => String(r.id) === String(id));
    if (row?._pending) {
      setError('This record is still pending sync. Delete after it syncs, or discard it from the sync queue.');
      return;
    }
    if (!isOnline) {
      setError('You are offline. Deleting income requires connection.');
      return;
    }
    if (!confirm('Are you sure you want to delete this income record?')) return;
    try {
      const response = await api.delete(`/income/${id}`);
      if (response.data?.success) {
        try { if (db.income) await db.income.delete(id); } catch { /* pull corrects */ }
        try { if (db.income && !Number.isNaN(Number(id))) await db.income.delete(Number(id)); } catch { /* ignore */ }
        setSuccess('Income deleted successfully!');
        await fetchIncome();
      } else {
        setError(response.data?.message || 'Failed to delete income');
      }
    } catch (e) {
      console.error('Error deleting income:', e);
      setError(e.response?.data?.message || 'Failed to delete income');
    }
  };

  const handleCancelConfirm = () => {
    if (isSubmitting) return;
    setShowConfirmModal(false);
    setConfirmData(null);
    setShowModal(true);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-gray-600 dark:text-gray-400">Loading income...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Income"
        subtitle="All non-sale revenue sources"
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
            <span>Record Income</span>
          </button>
        }
      />

      {!isOnline && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400 px-4 py-3 rounded-lg flex items-center space-x-2">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>You are offline. Showing saved income, new records will sync later.</span>
        </div>
      )}
      {error && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg flex items-center space-x-2">
          <AlertCircle className="w-5 h-5 flex-shrink-0" />
          <span>{error}</span>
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

      <IncomeTable
        incomes={incomes}
        onView={fetchIncomeDetail}
        onEdit={(income) => {
          if (income._pending) {
            setError('This record is still pending sync. Edit after it syncs.');
            return;
          }
          setSelectedIncome(income);
          setShowEditModal(true);
        }}
        onDelete={handleDelete}
      />

      <RecordIncomeModal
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

      <IncomeDetailModal
        isOpen={showDetailModal}
        income={selectedIncome}
        isLoading={isLoadingDetail}
        onClose={() => {
          setShowDetailModal(false);
          setSelectedIncome(null);
        }}
      />

      <EditIncomeModal
        isOpen={showEditModal}
        income={selectedIncome}
        onSubmit={handleEditSubmit}
        onClose={() => {
          setShowEditModal(false);
          setSelectedIncome(null);
        }}
        error={error}
        setError={setError}
      />
    </div>
  );
};

export default Income;