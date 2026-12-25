// frontend/src/components/Sales/PartialPaymentModal.jsx
// v1.2.0 — Money exact 2 decimals, tabular-nums. Validates amount:
//          must be > 0 and <= total, Continue disabled otherwise.
//          Guards undefined totalRevenue.
// v1.1.0-prod — Adds (estimate) label to clarify that frontend totals are previews.

import { X } from 'lucide-react';

const formatMoney = (value) =>
  `₦${Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const PartialPaymentModal = ({
  isOpen,
  data,
  totalRevenue,
  amount,
  setAmount,
  onContinue,
  onCancel,
}) => {
  if (!isOpen || !data) return null;

  const total = Number(totalRevenue) || 0;
  const paid = parseFloat(amount) || 0;
  const remaining = total - paid;

  const isOverpaid = paid > total;
  const isInvalid = paid <= 0 || isOverpaid;

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-md w-full">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">
            Partial Payment
          </h2>
          <button
            onClick={onCancel}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition"
          >
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Total amount due <span className="text-xs">(estimate)</span>:{' '}
            <span className="font-bold text-gray-900 dark:text-white tabular-nums">
              {formatMoney(total)}
            </span>
          </p>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Amount Paid
            </label>
            <input
              type="number"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent tabular-nums"
              min="0"
              max={total}
              step="0.01"
              autoFocus
            />
            {isOverpaid && (
              <p className="mt-1 text-sm text-red-600 dark:text-red-400">
                Amount paid cannot exceed total due ({formatMoney(total)}).
              </p>
            )}
            {paid <= 0 && amount !== '' && amount !== null && amount !== undefined && (
              <p className="mt-1 text-sm text-red-600 dark:text-red-400">
                Enter an amount greater than {formatMoney(0)}.
              </p>
            )}
          </div>

          <p className="text-sm text-gray-600 dark:text-gray-400">
            Remaining balance:{' '}
            <span className="font-bold text-yellow-600 dark:text-yellow-400 tabular-nums">
              {formatMoney(Math.max(0, remaining))}
            </span>
          </p>

          <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-slate-700">
            <button
              type="button"
              onClick={onCancel}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onContinue}
              disabled={isInvalid}
              className="flex-1 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Continue
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default PartialPaymentModal;