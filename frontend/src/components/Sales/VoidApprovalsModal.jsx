// frontend/src/components/Sales/VoidApprovalsModal.jsx
// v1.0.0 — Owner-only void approval queue.
//          GET /sales/void-requests/pending, approve/reject with
//          optional review note. Backend requireRole('OWNER') is the
//          real guard; this modal is only rendered for owners.
//          Approve response sale upserted into replica immediately.

import { useState, useEffect, useCallback } from 'react';
import { X, Loader2, ClipboardCheck, Check, Ban } from 'lucide-react';
import api from '../../services/api';
import { upsertSaleIntoReplica } from '../../db/replicaRepository';

const formatMoney = (value) =>
  `₦${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const VoidApprovalsModal = ({ isOpen, onClose, onDone, onCountChange }) => {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [notes, setNotes] = useState({});

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await api.get('/sales/void-requests/pending');
      const list = response.data?.data?.requests || [];
      setRequests(list);
      onCountChange?.(response.data?.data?.count ?? list.length);
    } catch (err) {
      setError(err?.response?.data?.message
        || (err?.response ? 'Failed to load void requests.' : 'You appear to be offline. Approvals need a connection.'));
    } finally {
      setLoading(false);
    }
  }, [onCountChange]);

  useEffect(() => {
    if (isOpen) load();
  }, [isOpen, load]);

  if (!isOpen) return null;

  const review = async (request, action) => {
    if (busyId != null) return;
    setBusyId(request.id);
    setError('');
    try {
      const response = await api.post(
        `/sales/void-requests/${request.id}/${action}`,
        { reviewNote: (notes[request.id] || '').trim() || null }
      );
      const updatedSale = response.data?.data?.sale;
      if (updatedSale?.id != null) {
        try { await upsertSaleIntoReplica(updatedSale); } catch { /* pull will correct */ }
      }
      setRequests((prev) => {
        const next = prev.filter((r) => r.id !== request.id);
        onCountChange?.(next.length);
        return next;
      });
      onDone?.(response.data?.message
        || (action === 'approve' ? 'Void request approved.' : 'Void request rejected.'));
    } catch (err) {
      setError(err?.response?.data?.message || `Failed to ${action} request.`);
      // Stale list (already reviewed elsewhere): resync.
      if (err?.response?.status === 404 || err?.response?.status === 409) load();
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white flex items-center gap-2">
            <ClipboardCheck className="w-5 h-5 text-primary-600" />
            Void Approvals
            {requests.length > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-red-600 text-white text-xs font-bold">
                {requests.length}
              </span>
            )}
          </h2>
          <button onClick={onClose}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition">
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg text-sm">
              {error}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center py-8">
              <Loader2 className="w-8 h-8 animate-spin text-primary-600" />
            </div>
          ) : requests.length === 0 ? (
            <p className="text-center text-gray-500 dark:text-gray-400 py-8">
              No pending void requests.
            </p>
          ) : requests.map((r) => (
            <div key={r.id} className="border border-gray-200 dark:border-slate-700 rounded-lg p-4 space-y-3">
              <div className="grid grid-cols-2 gap-2 text-sm">
                <p><span className="font-medium text-gray-700 dark:text-gray-300">Invoice:</span> #{r.invoice_no || r.sale_id}</p>
                <p><span className="font-medium text-gray-700 dark:text-gray-300">Customer:</span> {r.customer_name || 'Walk-in'}</p>
                <p><span className="font-medium text-gray-700 dark:text-gray-300">Item:</span> {r.item_name || '—'}</p>
                <p><span className="font-medium text-gray-700 dark:text-gray-300">Total:</span> <span className="tabular-nums">{formatMoney(r.total_price)}</span></p>
                <p><span className="font-medium text-gray-700 dark:text-gray-300">Payment:</span> {r.payment_status}
                  {Number(r.amount_paid) > 0 && <span className="tabular-nums"> ({formatMoney(r.amount_paid)} paid)</span>}
                </p>
                <p><span className="font-medium text-gray-700 dark:text-gray-300">Sale date:</span> {r.sale_date ? new Date(r.sale_date).toLocaleDateString() : 'N/A'}</p>
              </div>

              <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-3 py-2 rounded-lg text-sm">
                <span className="font-medium">{r.requested_by_name || 'Staff'}</span>
                {r.created_at ? ` · ${new Date(r.created_at).toLocaleString()}` : ''}
                <span className="block mt-1">“{r.reason}”</span>
              </div>

              <input
                type="text"
                value={notes[r.id] || ''}
                onChange={(e) => setNotes((prev) => ({ ...prev, [r.id]: e.target.value }))}
                placeholder="Review note (optional)"
                className="w-full px-3 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-800 text-gray-900 dark:text-white text-sm focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              />

              <div className="flex space-x-3">
                <button type="button" onClick={() => review(r, 'reject')} disabled={busyId != null}
                  className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2">
                  {busyId === r.id
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <><X className="w-4 h-4" /><span>Reject</span></>}
                </button>
                <button type="button" onClick={() => review(r, 'approve')} disabled={busyId != null}
                  className="flex-1 px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2">
                  {busyId === r.id
                    ? <Loader2 className="w-4 h-4 animate-spin" />
                    : <><Ban className="w-4 h-4" /><span>Approve Void</span></>}
                </button>
              </div>
            </div>
          ))}

          <div className="flex pt-4 border-t border-gray-200 dark:border-slate-700">
            <button type="button" onClick={onClose}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition">
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default VoidApprovalsModal;