// frontend/src/components/Expenses/ExpenseDetailModal.jsx
// v1.2.0 — Pending offline state, comments hidden until synced.

import { X, Clock } from 'lucide-react';
import CommentSection from '../Comments/CommentSection';

const isPending = (expense) =>
  expense?._pending === true ||
  /^(offline|temp|local)[-_]/i.test(String(expense?.id ?? ''));

const ExpenseDetailModal = ({ isOpen, expense, isLoading, onClose }) => {
  if (!isOpen) return null;

  const pending = isPending(expense);

  const formatDate = (date) => {
    if (!date) return 'N/A';
    return new Date(date).toLocaleDateString('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Expense Details</h2>
          <button
            onClick={onClose}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition"
          >
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        {isLoading || !expense ? (
          <div className="p-8 text-center">
            <div className="w-12 h-12 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="mt-4 text-gray-600 dark:text-gray-400">Loading details...</p>
          </div>
        ) : (
          <div className="p-4 space-y-4">
            {pending && (
              <div className="flex items-center gap-2 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400 px-3 py-2 rounded-lg text-sm">
                <Clock className="w-4 h-4 shrink-0" />
                Saved on this device. It will sync when you reconnect.
              </div>
            )}

            <div className="grid grid-cols-2 gap-4 p-4 bg-gray-50 dark:bg-slate-700 rounded-lg">
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">Category</p>
                <p className="font-medium text-gray-900 dark:text-white">{expense.category || 'N/A'}</p>
              </div>
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">Amount</p>
                <p className="font-bold text-red-600 dark:text-red-400">
                  ₦{Number(expense.amount || 0).toLocaleString(undefined, { maximumFractionDigits: 2 })}
                </p>
              </div>
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">Date</p>
                <p className="font-medium text-gray-900 dark:text-white">{formatDate(expense.date)}</p>
              </div>
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">Created</p>
                <p className="font-medium text-gray-900 dark:text-white">{formatDate(expense.created_at)}</p>
              </div>
              <div>
                <p className="text-xs text-gray-500 dark:text-gray-400">ID</p>
                <p className="font-medium text-gray-900 dark:text-white">{pending ? 'Pending' : `#${expense.id}`}</p>
              </div>
            </div>

            {expense.description && (
              <div className="p-3 bg-yellow-50 dark:bg-yellow-900/10 border border-yellow-200 dark:border-yellow-800 rounded-lg">
                <p className="text-xs text-gray-500 dark:text-gray-400">Description</p>
                <p className="text-sm text-gray-700 dark:text-gray-300">{expense.description}</p>
              </div>
            )}

            {!pending && <CommentSection entityType="EXPENSE" entityId={expense.id} />}

            <div className="flex justify-end pt-4 border-t border-gray-200 dark:border-slate-700">
              <button
                onClick={onClose}
                className="px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition"
              >
                Close
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ExpenseDetailModal;