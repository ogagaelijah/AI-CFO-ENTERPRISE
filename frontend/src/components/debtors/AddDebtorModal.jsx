// frontend/src/components/debtors/AddDebtorModal.jsx
// v1.4.0 - Offline create: isOnline/onOfflineCreate props, clientId
//          on every submit (server idempotent), network-error
//          fallback queues with same clientId.
// v1.3.0 - Hardened: passes created debtor to parent (replica upsert),
//          silent-failure error, duplicate-submit lock, decimal-safe
//          amount, local due date (no UTC shift), reset on open/close.
// v1.2.0-prod - Replaces free-text date with Due Date dropdown (3, 7, 14, 30 days).

import { useState, useEffect, useRef } from 'react';
import { X, AlertCircle, CheckCircle } from 'lucide-react';
import api from '../../services/api';
import { generateUUID } from '../../db/localDB';
import { useWriteGuard } from '../../hooks/useWriteGuard';
import ReadOnlyBanner from '../common/ReadOnlyBanner';

const INITIAL_FORM = {
  customerName: '',
  phone: '',
  totalOwed: '',
  dueDays: 3,
  notes: '',
};

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const AddDebtorModal = ({ isOpen, onClose, onSuccess, isOnline = true, onOfflineCreate }) => {
  const { canWrite, guardMessage } = useWriteGuard();

  const [formData, setFormData] = useState(INITIAL_FORM);
  const [isLoading, setIsLoading] = useState(false);
  const [isDone, setIsDone] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const timerRef = useRef(null);

  // Reset every time modal opens
  useEffect(() => {
    if (isOpen) {
      setFormData(INITIAL_FORM);
      setIsLoading(false);
      setIsDone(false);
      setError('');
      setSuccess('');
    }
  }, [isOpen]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!isOpen) return null;

  const handleChange = (e) => {
    const { name, value } = e.target;
    setFormData((prev) => ({
      ...prev,
      // totalOwed stays string for decimal typing,
      // dueDays stays number for select
      [name]: name === 'dueDays' ? Number(value) : value,
    }));
  };

  const handleClose = () => {
    if (isLoading) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    setFormData(INITIAL_FORM);
    setError('');
    setSuccess('');
    setIsDone(false);
    onClose?.();
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canWrite || isLoading || isDone) return;

    setError('');
    setSuccess('');

    const customerName = formData.customerName.trim();
    const totalOwed = round2(formData.totalOwed);

    if (!customerName) {
      setError('Customer name is required');
      return;
    }

    if (!(totalOwed > 0)) {
      setError('Amount owed must be greater than 0');
      return;
    }

    // Local due date YYYY-MM-DD, no UTC shift from toISOString()
    const dueDateObj = new Date();
    dueDateObj.setDate(dueDateObj.getDate() + Number(formData.dueDays));
    const dueDate = [
      dueDateObj.getFullYear(),
      String(dueDateObj.getMonth() + 1).padStart(2, '0'),
      String(dueDateObj.getDate()).padStart(2, '0'),
    ].join('-');

    const payload = {
      customerName,
      phone: formData.phone.trim() || null,
      totalOwed,
      dueDate,
      notes: formData.notes.trim() || '',
      clientId: generateUUID(),
    };

    setIsLoading(true);

    const finishOffline = async () => {
      if (!onOfflineCreate) throw new Error('Offline create not available');
      const temp = await onOfflineCreate(payload);
      setIsDone(true);
      setSuccess('Saved offline, will sync when online');
      timerRef.current = setTimeout(() => {
        onSuccess?.(temp ? { ...temp, _offline: true } : { _offline: true });
        onClose?.();
        setFormData(INITIAL_FORM);
        setSuccess('');
        setIsDone(false);
      }, 800);
    };

    try {
      if (!isOnline) {
        await finishOffline();
        return;
      }

      const response = await api.post('/debtors', payload);

      if (!response.data?.success) {
        throw Object.assign(
          new Error(response.data?.message || 'Failed to add debtor'),
          { response }
        );
      }

      const created =
        response.data?.debtor || response.data?.data || null;

      setIsDone(true);
      setSuccess('Debtor added successfully!');

      timerRef.current = setTimeout(() => {
        onSuccess?.(created);
        onClose?.();
        setFormData(INITIAL_FORM);
        setSuccess('');
        setIsDone(false);
      }, 800);
    } catch (error) {
      // Network error (no response): queue with same clientId,
      // server replay is idempotent if it actually landed.
      if (!error.response && onOfflineCreate) {
        try {
          await finishOffline();
          return;
        } catch {}
      }
      setError(
        error.response?.data?.message ||
          error.message ||
          'Failed to add debtor'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const isBusy = isLoading || isDone;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">
            Add Debtor
          </h2>
          <button
            onClick={handleClose}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={isLoading}
          >
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-4 space-y-4">
          <ReadOnlyBanner />

          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-3 py-2 rounded-lg flex items-center space-x-2 text-sm">
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-400 px-3 py-2 rounded-lg flex items-center space-x-2 text-sm">
              <CheckCircle className="w-4 h-4 flex-shrink-0" />
              <span>{success}</span>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Customer Name <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              name="customerName"
              value={formData.customerName}
              onChange={handleChange}
              className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              placeholder="Enter customer name"
              required
              disabled={isBusy}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Phone Number{' '}
              <span className="text-gray-400 text-xs">(Optional)</span>
            </label>
            <input
              type="tel"
              inputMode="tel"
              name="phone"
              value={formData.phone}
              onChange={handleChange}
              className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              placeholder="Enter phone number"
              disabled={isBusy}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Amount Owed (₦) <span className="text-red-500">*</span>
            </label>
            <input
              type="number"
              inputMode="decimal"
              name="totalOwed"
              value={formData.totalOwed}
              onChange={handleChange}
              className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              min="0"
              step="0.01"
              placeholder="0.00"
              required
              disabled={isBusy}
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-slate-300 mb-1">
              Payment Terms
            </label>
            <select
              name="dueDays"
              value={formData.dueDays}
              onChange={handleChange}
              className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              disabled={isBusy}
            >
              <option value={3}>Due in 3 Days (Default)</option>
              <option value={7}>Due in 7 Days</option>
              <option value={14}>Due in 14 Days</option>
              <option value={30}>Due in 30 Days</option>
            </select>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Notes <span className="text-gray-400 text-xs">(Optional)</span>
            </label>
            <textarea
              name="notes"
              value={formData.notes}
              onChange={handleChange}
              className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              rows="2"
              placeholder="Additional notes..."
              disabled={isBusy}
            />
          </div>

          <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-slate-700">
            <button
              type="button"
              onClick={handleClose}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
              disabled={isLoading}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isBusy || !canWrite}
              title={guardMessage}
              className={`flex-1 px-4 py-2 rounded-lg transition ${
                isBusy || !canWrite
                  ? 'bg-gray-300 dark:bg-slate-600 text-gray-500 dark:text-gray-400 cursor-not-allowed'
                  : 'bg-primary-600 hover:bg-primary-700 text-white'
              }`}
            >
              {isLoading ? 'Adding...' : isDone ? 'Added' : 'Add Debtor'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default AddDebtorModal;