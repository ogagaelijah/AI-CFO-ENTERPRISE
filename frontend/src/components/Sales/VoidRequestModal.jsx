// frontend/src/components/Sales/VoidRequestModal.jsx
// v1.0.0 — Sale void/reversal entry point.
//          Owner + online  → POST /sales/:id/void (direct, immediate).
//          Staff + online  → POST /sales/:id/void-request (owner approves).
//          Offline (any)   → pendingVoidRequests queue, syncs on
//                            reconnect as a request. Owner direct void
//                            is never queued: approval must be a live,
//                            deliberate owner action.
//          Network failure mid-submit falls back to the queue.
//          Reason is mandatory; server decides VOID vs REVERSAL
//          (same-day unpaid = void, otherwise reversal).

import { useState, useEffect } from 'react';
import { X, Loader2, Ban } from 'lucide-react';
import api from '../../services/api';
import { useOffline } from '../../context/OfflineContext';
import { upsertSaleIntoReplica } from '../../db/replicaRepository';

const formatMoney = (value) =>
  `₦${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const VoidRequestModal = ({ isOpen, sale, isOwner, isOnline, onClose, onDone }) => {
  const { addVoidRequestToQueue } = useOffline();
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setReason('');
      setError('');
      setSubmitting(false);
    }
  }, [isOpen, sale?.id]);

  if (!isOpen || !sale) return null;

  const directVoid = isOwner && isOnline;

  const queueRequest = async () => {
    await addVoidRequestToQueue(
      { saleId: sale.id, reason: reason.trim() },
      { saleId: sale.id }
    );
    onDone('Void request saved offline — will send when online for owner approval.');
  };

  const handleSubmit = async () => {
    if (submitting) return;
    if (reason.trim().length < 3) {
      setError('Please give a reason (at least 3 characters).');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      if (!isOnline) {
        await queueRequest();
        return;
      }
      const endpoint = directVoid
        ? `/sales/${sale.id}/void`
        : `/sales/${sale.id}/void-request`;
      const response = await api.post(endpoint, { reason: reason.trim() });
      const updatedSale = response.data?.data?.sale;
      if (updatedSale?.id != null) {
        try { await upsertSaleIntoReplica(updatedSale); } catch { /* pull will correct */ }
      }
      onDone(response.data?.message || (directVoid
        ? 'Sale voided/reversed.'
        : 'Void request submitted for owner approval.'));
    } catch (err) {
      if (!err?.response) {
        // Network died mid-submit: queue instead of losing the request.
        // Direct owner void downgrades to a request, by design.
        try {
          await queueRequest();
          return;
        } catch (queueErr) {
          setError(queueErr?.message || 'Failed to save void request offline.');
        }
      } else {
        setError(err.response?.data?.message || 'Failed to submit void request.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-md w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <Ban className="w-5 h-5 text-red-600" />
            {directVoid ? 'Void / Reverse Sale' : 'Request Void'}
          </h2>
          <button onClick={onClose} disabled={submitting}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <p><span className="font-medium text-gray-700 dark:text-gray-300">Invoice:</span> #{sale.invoice_no || sale.id}</p>
            <p><span className="font-medium text-gray-700 dark:text-gray-300">Customer:</span> {sale.customer_name || 'Walk-in'}</p>
            <p><span className="font-medium text-gray-700 dark:text-gray-300">Total:</span> <span className="tabular-nums">{formatMoney(sale.total_price)}</span></p>
            <p><span className="font-medium text-gray-700 dark:text-gray-300">Payment:</span> {sale.payment_status}</p>
          </div>

          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 px-4 py-3 rounded-lg text-sm">
            {directVoid
              ? 'This takes effect immediately: stock is restored, debtor/payment effects are unwound, and reports net out. The sale record itself is kept for audit.'
              : isOnline
                ? 'This sends a request to the owner. Nothing changes until the owner approves.'
                : 'You are offline. The request will be saved and sent when you reconnect. Nothing changes until the owner approves.'}
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
              Reason <span className="text-red-600">*</span>
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={3}
              placeholder="e.g. Wrong item billed, customer returned goods, duplicate entry..."
              className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-white focus:ring-2 focus:ring-red-500 focus:border-transparent"
            />
          </div>

          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg text-sm">
              {error}
            </div>
          )}

          <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-slate-700">
            <button type="button" onClick={onClose} disabled={submitting}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50 disabled:cursor-not-allowed">
              Cancel
            </button>
            <button type="button" onClick={handleSubmit} disabled={submitting}
              className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2">
              {submitting ? (
                <><Loader2 className="w-4 h-4 animate-spin" /><span>Submitting...</span></>
              ) : (
                <span>{directVoid ? 'Void / Reverse Now' : isOnline ? 'Send Request' : 'Save Request Offline'}</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VoidRequestModal;