// frontend/src/components/debtors/DeleteDebtorModal.jsx
// v1.1.0 — Hardened: real balance (not hardcoded ₦0), blocks delete
//          if balance > 0, async confirm loading lock, read-only
//          guard, money decimals.

import { useState, useEffect } from 'react';
import { X, AlertTriangle, Trash2, Loader2 } from 'lucide-react';
import { useWriteGuard } from '../../hooks/useWriteGuard';
import ReadOnlyBanner from '../common/ReadOnlyBanner';

const DeleteDebtorModal = ({ isOpen, onClose, onConfirm, debtor }) => {
  const { canWrite, guardMessage } = useWriteGuard();
  const [isDeleting, setIsDeleting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      setIsDeleting(false);
      setError('');
    }
  }, [isOpen, debtor?.id]);

  if (!isOpen || !debtor) return null;

  const balance = Number(debtor.balance_remaining) || 0;
  const isPaid = balance <= 0 || debtor.status === 'PAID';
  const canDelete = canWrite && isPaid && !isDeleting;

  const formatCurrency = (value) => {
    return (Number(value) || 0).toLocaleString('en-NG', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  const handleClose = () => {
    if (isDeleting) return;
    onClose?.();
  };

  const handleConfirm = async () => {
    if (!canDelete) return;
    setError('');
    setIsDeleting(true);
    try {
      await onConfirm?.();
      // Parent closes modal on success.
      // If parent keeps it open, delete failed and page error shows.
    } catch (err) {
      setError(err?.message || 'Failed to delete debtor');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-md w-full">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700">
          <div className="flex items-center space-x-2">
            <AlertTriangle className="w-5 h-5 text-red-500" />
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">
              Delete Debtor
            </h2>
          </div>
          <button
            onClick={handleClose}
            disabled={isDeleting}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4">
          <ReadOnlyBanner />

          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-3 py-2 rounded-lg text-sm">
              {error}
            </div>
          )}

          <div className="p-4 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
            <p className="text-red-700 dark:text-red-400 font-medium">
              ⚠️ Are you sure you want to delete this debtor?
            </p>
          </div>

          {/* Debtor Info */}
          <div className="p-4 bg-gray-50 dark:bg-slate-700 rounded-lg space-y-2">
            <div className="flex justify-between">
              <span className="text-gray-600 dark:text-gray-400">Customer:</span>
              <span className="font-medium text-gray-900 dark:text-white">
                {debtor.customer_name}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600 dark:text-gray-400">Total Owed:</span>
              <span className="font-medium text-gray-900 dark:text-white">
                ₦{formatCurrency(debtor.total_owed)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-gray-600 dark:text-gray-400">Total Paid:</span>
              <span className="font-medium text-green-600 dark:text-green-400">
                ₦{formatCurrency(debtor.amount_paid)}
              </span>
            </div>
            <div className="flex justify-between pt-2 border-t border-gray-200 dark:border-slate-600">
              <span className="text-gray-600 dark:text-gray-400">Balance:</span>
              <span
                className={`font-medium ${
                  balance > 0
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-green-600 dark:text-green-400'
                }`}
              >
                ₦{formatCurrency(balance)}
                {balance <= 0 ? ' (Fully Paid)' : ''}
              </span>
            </div>
          </div>

          {!isPaid && (
            <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg">
              <p className="text-sm text-red-700 dark:text-red-400">
                This debtor still has a balance and cannot be deleted.
                Record full payment first.
              </p>
            </div>
          )}

          <div className="p-3 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
            <p className="text-sm text-yellow-800 dark:text-yellow-200">
              ⚠️ This debtor record will be removed from your debtors list.
            </p>
          </div>

          {/* Actions */}
          <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-slate-700">
            <button
              type="button"
              onClick={handleClose}
              disabled={isDeleting}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              disabled={!canDelete}
              title={!canWrite ? guardMessage : !isPaid ? 'Balance must be fully paid first' : ''}
              className={`flex-1 px-4 py-2 rounded-lg transition flex items-center justify-center space-x-2 ${
                canDelete
                  ? 'bg-red-600 hover:bg-red-700 text-white'
                  : 'bg-gray-300 dark:bg-slate-600 text-gray-500 dark:text-gray-400 cursor-not-allowed'
              }`}
            >
              {isDeleting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Deleting...</span>
                </>
              ) : (
                <>
                  <Trash2 className="w-4 h-4" />
                  <span>Confirm Delete</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default DeleteDebtorModal;