// frontend/src/components/debtors/RecordPaymentModal.jsx
// v2.0.1 — Phase M6-W: offline payment queue support, hardened.
//          - Online: POST /debtors/:id/payment with clientId (idempotent).
//          - Offline (or no response): onOfflinePay({ debtorId, amount, notes,
//            paymentMethod, clientId, offline:true }) → parent queues + optimistically
//            updates replica; modal closes with "Saved offline".
//          - Fixes v2.0.0: isLoading always resets, decimal-safe amount,
//            revalidation on confirm, no fake offline success.
//          - Preserves v1.1.0: 2-step confirm, validation, read-only guard.

import { useState, useEffect, useRef } from 'react';
import {
  X,
  AlertCircle,
  CheckCircle,
  CreditCard,
  ArrowRight,
  Loader2,
} from 'lucide-react';
import api from '../../services/api';
import { useWriteGuard } from '../../hooks/useWriteGuard';
import ReadOnlyBanner from '../common/ReadOnlyBanner';

const makeUUID = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const formatCurrency = (value) =>
  round2(value).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const RecordPaymentModal = ({
  isOpen,
  onClose,
  onSuccess,
  onOfflinePay,
  debtor,
  isOnline = true,
}) => {
  const { canWrite, guardMessage } = useWriteGuard();

  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [showConfirmation, setShowConfirmation] = useState(false);

  const timerRef = useRef(null);

  const balance = round2(debtor?.balance_remaining);
  const amt = round2(amount);

  // Reset every time modal opens / debtor changes
  useEffect(() => {
    if (isOpen) {
      setAmount('');
      setNotes('');
      setError('');
      setSuccess('');
      setShowConfirmation(false);
      setIsLoading(false);
    }
  }, [isOpen, debtor?.id]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!isOpen || !debtor) return null;

  const validate = () => {
    if (!(amt > 0)) return 'Payment amount must be greater than 0';
    if (amt > balance) {
      return `Payment amount exceeds balance of ₦${formatCurrency(balance)}`;
    }
    return '';
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!canWrite) return;

    const validationError = validate();
    setError(validationError);
    if (!validationError) setShowConfirmation(true);
  };

  const finish = (result) => {
    timerRef.current = setTimeout(() => {
      onSuccess?.(result);
      onClose?.();
    }, 600);
  };

  const handleConfirmPayment = async () => {
    if (isLoading || !canWrite) return;

    // Revalidate on confirm, balance may have changed
    const validationError = validate();
    if (validationError) {
      setError(validationError);
      setShowConfirmation(false);
      return;
    }

    setError('');
    setSuccess('');
    setIsLoading(true);

    const clientId = makeUUID();
    const payload = {
      amount: amt,
      notes: notes.trim() || '',
      paymentMethod: 'CASH',
      clientId,
    };

    try {
      if (isOnline) {
        try {
          const response = await api.post(`/debtors/${debtor.id}/payment`, payload);

          if (!response.data?.success) {
            throw Object.assign(
              new Error(response.data?.message || 'Failed to record payment'),
              { response }
            );
          }

          setSuccess(
            `✅ Payment of ₦${formatCurrency(amt)} recorded successfully!`
          );
          finish({
            offline: false,
            debtor: response.data?.debtor || response.data?.data || null,
          });
          return;
        } catch (err) {
          if (err?.response) {
            setError(
              err.response?.data?.message ||
                err.message ||
                'Failed to record payment'
            );
            return;
          }
          // No response: network error, fall through to offline queue
          // Same clientId is reused, so retry is idempotent
        }
      }

      // Offline (or no response): queue + optimistic update in parent
      if (!onOfflinePay) {
        throw new Error('Offline payment is not available');
      }

      await onOfflinePay({
        debtorId: debtor.id,
        amount: amt,
        notes: payload.notes,
        paymentMethod: 'CASH',
        clientId,
        offline: true,
      });

      setSuccess('Saved offline — will sync when online.');
      finish({ offline: true });
    } catch (err) {
      setError(err?.message || 'Failed to queue payment');
    } finally {
      setIsLoading(false);
    }
  };

  const handleClose = () => {
    if (isLoading) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    setShowConfirmation(false);
    setAmount('');
    setNotes('');
    setError('');
    setSuccess('');
    onClose?.();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">
            {showConfirmation ? 'Confirm Payment' : 'Record Payment'}
          </h2>
          <button
            onClick={handleClose}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={isLoading}
          >
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4">
          <ReadOnlyBanner className="mb-4" />

          {!showConfirmation ? (
            <form onSubmit={handleSubmit} className="space-y-4">
              {error && (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-3 py-2 rounded-lg flex items-center space-x-2 text-sm">
                  <AlertCircle className="w-4 h-4 flex-shrink-0" />
                  <span>{error}</span>
                </div>
              )}

              <div className="p-3 bg-gray-50 dark:bg-slate-700 rounded-lg space-y-1">
                <p className="text-sm text-gray-600 dark:text-gray-300">
                  <span className="font-medium">Customer:</span>{' '}
                  {debtor.customer_name}
                </p>
                <p className="text-sm text-gray-600 dark:text-gray-300">
                  <span className="font-medium">Outstanding Balance:</span>
                  <span className="font-bold text-red-600 dark:text-red-400 ml-1">
                    ₦{formatCurrency(balance)}
                  </span>
                </p>
                {!isOnline && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    Offline: payment will be saved and synced later.
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Payment Amount (₦) <span className="text-red-500">*</span>
                </label>
                <input
                  type="number"
                  inputMode="decimal"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                  min="0"
                  max={balance}
                  step="0.01"
                  placeholder="0.00"
                  required
                  disabled={isLoading}
                />
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">
                  Max: ₦{formatCurrency(balance)}
                </p>
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                  Notes{' '}
                  <span className="text-gray-400 text-xs">(Optional)</span>
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
                  placeholder="Payment notes..."
                  disabled={isLoading}
                />
              </div>

              <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={handleClose}
                  className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition"
                  disabled={isLoading}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isLoading || !canWrite}
                  title={guardMessage}
                  className={`flex-1 px-4 py-2 rounded-lg transition flex items-center justify-center space-x-2 ${
                    isLoading || !canWrite
                      ? 'bg-gray-300 dark:bg-slate-600 text-gray-500 dark:text-gray-400 cursor-not-allowed'
                      : 'bg-green-600 hover:bg-green-700 text-white'
                  }`}
                >
                  <span>Record Payment</span>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </form>
          ) : (
            <div className="space-y-4">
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

              <div className="p-4 bg-yellow-50 dark:bg-yellow-900/20 border border-yellow-200 dark:border-yellow-800 rounded-lg">
                <div className="flex items-center space-x-2 mb-3">
                  <CreditCard className="w-5 h-5 text-yellow-600 dark:text-yellow-400" />
                  <span className="font-medium text-yellow-800 dark:text-yellow-200">
                    Confirm Payment
                  </span>
                </div>

                <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-400">
                      Customer:
                    </span>
                    <span className="font-medium text-gray-900 dark:text-white">
                      {debtor.customer_name}
                    </span>
                  </div>

                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-400">
                      Payment Amount:
                    </span>
                    <span className="font-bold text-green-600 dark:text-green-400">
                      ₦{formatCurrency(amt)}
                    </span>
                  </div>

                  <div className="flex justify-between">
                    <span className="text-gray-600 dark:text-gray-400">
                      Remaining Balance:
                    </span>
                    <span className="font-medium text-gray-900 dark:text-white">
                      ₦{formatCurrency(balance - amt)}
                    </span>
                  </div>

                  {notes.trim() && (
                    <div className="flex justify-between pt-2 border-t border-yellow-200 dark:border-yellow-800">
                      <span className="text-gray-600 dark:text-gray-400">
                        Notes:
                      </span>
                      <span className="font-medium text-gray-900 dark:text-white">
                        {notes.trim()}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              <p className="text-sm text-gray-500 dark:text-gray-400 text-center">
                {isOnline
                  ? 'Are you sure you want to record this payment?'
                  : 'Offline: this will save as pending and sync later.'}
              </p>

              <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-slate-700">
                <button
                  type="button"
                  onClick={() => setShowConfirmation(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={isLoading || !!success}
                >
                  Go Back
                </button>

                <button
                  type="button"
                  onClick={handleConfirmPayment}
                  disabled={isLoading || !canWrite || !!success}
                  title={guardMessage}
                  className={`flex-1 px-4 py-2 rounded-lg transition flex items-center justify-center space-x-2 ${
                    isLoading || !canWrite || success
                      ? 'bg-gray-300 dark:bg-slate-600 text-gray-500 dark:text-gray-400 cursor-not-allowed'
                      : 'bg-green-600 hover:bg-green-700 text-white'
                  }`}
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Processing...</span>
                    </>
                  ) : (
                    <span>Confirm Payment ✅</span>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default RecordPaymentModal;