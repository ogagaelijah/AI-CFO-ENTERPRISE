// frontend/src/components/Income/ConfirmModal.jsx
// v1.1.0 - Amount Number() before toLocaleString (string had no
//          commas), offline save wording via useOffline.

import { X, Loader2 } from 'lucide-react';
import { useOffline } from '../../context/OfflineContext';

const ConfirmModal = ({ isOpen, data, onConfirm, onCancel, submitting = false }) => {
  const { isOnline } = useOffline();
  if (!isOpen) return null;

  const formatDate = (date) => {
    if (!date) return 'N/A';
    return new Date(date).toLocaleDateString('en-NG', {
      year: 'numeric',
      month: 'short',
      day: 'numeric'
    });
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-md w-full">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Confirm Income</h2>
          <button
            onClick={onCancel}
            disabled={submitting}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="p-3 bg-gray-50 dark:bg-slate-700 rounded-lg">
            <p className="text-sm text-gray-600 dark:text-gray-300">
              <span className="font-medium">Source:</span> {data?.source || 'N/A'}
            </p>
            <p className="text-sm text-gray-600 dark:text-gray-300">
              <span className="font-medium">Amount:</span> ₦{(Number(data?.amount) || 0).toLocaleString()}
            </p>
            {data?.description && (
              <p className="text-sm text-gray-600 dark:text-gray-300">
                <span className="font-medium">Description:</span> {data.description}
              </p>
            )}
            <p className="text-sm text-gray-600 dark:text-gray-300">
              <span className="font-medium">Date:</span> {formatDate(data?.date)}
            </p>
          </div>

          <p className="text-sm text-gray-500 dark:text-gray-400 text-center">
            {isOnline
              ? 'Are you sure you want to record this income?'
              : 'You are offline. This will be saved on this device and synced when connection returns.'}
          </p>

          <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-slate-700">
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={submitting}
              className="flex-1 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{isOnline ? 'Recording...' : 'Saving...'}</span>
                </>
              ) : (
                <span>{isOnline ? 'Confirm Income' : 'Save Offline'}</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ConfirmModal;