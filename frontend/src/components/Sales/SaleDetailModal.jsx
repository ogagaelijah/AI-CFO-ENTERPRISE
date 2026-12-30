// frontend/src/components/Sales/SaleDetailModal.jsx
// v1.10.0 — Failed sale Retry/Discard buttons in footer
//           (onRetryFailed/onDiscardFailed props from Sales).
// v1.9.0 — Failed sync sale: red banner with syncError reason,
//          failed invoice/badge, no comments/receipt.
// v1.8.0 — Sale void/reversal: VOIDED/REVERSED banner (reason, date),
//          void_requests audit history, receipt buttons labelled
//          with lifecycle status.
// v1.7.1 — Deleted item badge from inventoryDeleted flag.
// v1.7.0 — money exact 2 decimals; pending sale state; paid/balance shown.
// v1.6.1-prod — Effective cost per sold unit; totals summed from rows.
// v1.6.0-prod — soldUnit label for all non-base units.
// v1.5.0-prod — Lazy-loaded sale receipt PDF.

import { X, Printer, Download, Ban, AlertTriangle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { printSaleReceipt, downloadSaleReceiptPDF } from '../../utils/saleReceipt';
import CommentSection from '../Comments/CommentSection';

const formatMoney = (value) =>
  `₦${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const formatDateTime = (value) =>
  value ? new Date(value).toLocaleString() : 'N/A';

const SaleDetailModal = ({ isOpen, sale, isLoading, onClose, businessInfo = null, onRetryFailed = null, onDiscardFailed = null }) => {
  const { user } = useAuth();
  if (!isOpen) return null;

  if (isLoading || !sale) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
        <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-md p-6">
          <div className="flex items-center justify-center py-8">
            <div className="w-8 h-8 border-4 border-primary-600 border-t-transparent rounded-full animate-spin" />
          </div>
        </div>
      </div>
    );
  }

  const items = sale.items || [];
  const isFailed = sale.invoice_no === 'failed' || sale._failed;
  const isPending = !isFailed && (sale.invoice_no === 'pending' || sale._pending);
  const isLocalOnly = isPending || isFailed;
  const lifecycle = sale.lifecycle_status || 'ACTIVE';
  const isVoided = lifecycle === 'VOIDED';
  const isReversed = lifecycle === 'REVERSED';
  const voidRequests = Array.isArray(sale.void_requests) ? sale.void_requests : [];
  const statusColor =
    sale.payment_status === 'PAID'
      ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
      : sale.payment_status === 'PARTIAL'
        ? 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400'
        : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400';

  const resolvedBusinessInfo = businessInfo || {
    businessName: user?.businessName || user?.business_name || null,
    businessAddress: user?.businessAddress || user?.business_address || null,
    businessPhone: user?.businessPhone || user?.business_phone || null,
    currency: '₦',
  };

  const handlePrint = () => printSaleReceipt(sale, resolvedBusinessInfo);
  const handleDownloadPDF = async () => {
    try {
      await downloadSaleReceiptPDF(sale, resolvedBusinessInfo);
    } catch (err) {
      console.error('Sale receipt download failed:', err);
      window.alert('Failed to generate the sale receipt PDF. Please try again.');
    }
  };

  let calcTotalRevenue = 0;
  let calcTotalCogs = 0;
  let calcTotalProfit = 0;

  const rows = items.map((item) => {
    const qty = Number(item.quantity) || 0;
    const baseCost = Number(item.costPrice || item.unitCost) || 0;
    const sell = Number(item.sellingPrice || item.unitPrice) || 0;
    const total = qty * sell;
    const multiplier = Number(item.unitMultiplier) || 1;
    const cogs = item.cogs !== undefined && item.cogs !== null
      ? Number(item.cogs)
      : qty * baseCost * multiplier;
    const profit = total - cogs;
    const effectiveCost = qty > 0 ? cogs / qty : 0;
    calcTotalRevenue += total;
    calcTotalCogs += cogs;
    calcTotalProfit += profit;
    return { item, qty, baseCost, sell, total, cogs, profit, multiplier, effectiveCost };
  });

  const amountPaid = Number(sale.amount_paid ?? sale.amountPaid) || 0;
  const balance = Number(sale.balance_remaining) || Math.max(0, calcTotalRevenue - amountPaid);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Sale Details</h2>
          <button onClick={onClose} className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition">
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {isFailed && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 px-4 py-3 rounded-lg text-sm">
              <p className="font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" />
                This sale failed to sync
              </p>
              <p className="mt-1">{sale._syncError || sale.syncError || 'Unknown sync error'}</p>
              <p className="mt-1 text-xs opacity-80">
                It is not in your server records, revenue or stock. Fix the cause, then Retry sync below, or Discard it.
              </p>
            </div>
          )}

          {isPending && (
            <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-4 py-3 rounded-lg text-sm">
              Pending sync — invoice, receipt and comments available after this sale syncs.
            </div>
          )}

          {(isVoided || isReversed) && (
            <div className={`border px-4 py-3 rounded-lg text-sm ${isVoided
              ? 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300'
              : 'bg-purple-50 dark:bg-purple-900/20 border-purple-200 dark:border-purple-800 text-purple-800 dark:text-purple-300'}`}>
              <p className="font-bold flex items-center gap-2">
                <Ban className="w-4 h-4" />
                {isVoided ? 'This sale was VOIDED' : 'This sale was REVERSED'}
              </p>
              <p className="mt-1">
                {isVoided ? formatDateTime(sale.voided_at) : formatDateTime(sale.reversed_at)}
                {sale.void_reason ? ` — ${sale.void_reason}` : ''}
              </p>
              <p className="mt-1 text-xs opacity-80">
                {isVoided
                  ? 'Excluded from revenue, profit and stock as if it never happened.'
                  : 'Original period kept; negative reversal booked in the reversal period. Stock restored.'}
              </p>
            </div>
          )}

          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-gray-500 dark:text-gray-400">Customer</p>
              <p className="font-medium text-gray-900 dark:text-white">{sale.customer_name || sale.customerName || 'Walk-in'}</p>
            </div>
            <div>
              <p className="text-gray-500 dark:text-gray-400">Payment Status</p>
              <span className={`px-2 py-1 rounded-full text-xs font-medium ${statusColor}`}>{sale.payment_status}</span>
              {isFailed && (
                <span className="ml-1 px-2 py-1 rounded-full text-xs font-bold text-white bg-red-600">SYNC FAILED</span>
              )}
              {(isVoided || isReversed) && (
                <span className={`ml-1 px-2 py-1 rounded-full text-xs font-bold text-white ${isVoided ? 'bg-red-600' : 'bg-purple-600'}`}>
                  {lifecycle}
                </span>
              )}
            </div>
            <div>
              <p className="text-gray-500 dark:text-gray-400">Date</p>
              <p className="font-medium text-gray-900 dark:text-white">
                {sale.sale_date ? new Date(sale.sale_date).toLocaleDateString() : 'N/A'}
              </p>
            </div>
            <div>
              <p className="text-gray-500 dark:text-gray-400">Invoice #</p>
              <p className="font-medium text-gray-900 dark:text-white">
                {isFailed
                  ? <span className="text-red-600 dark:text-red-400">failed</span>
                  : isPending
                    ? <span className="text-amber-600 dark:text-amber-400">pending</span>
                    : (sale.invoice_no || `#${sale.id}`)}
              </p>
            </div>
            {(sale.payment_status === 'PARTIAL' || sale.payment_status === 'UNPAID') && (
              <>
                <div>
                  <p className="text-gray-500 dark:text-gray-400">Amount Paid</p>
                  <p className="font-medium text-gray-900 dark:text-white tabular-nums">{formatMoney(amountPaid)}</p>
                </div>
                <div>
                  <p className="text-gray-500 dark:text-gray-400">Balance Remaining</p>
                  <p className="font-medium text-gray-900 dark:text-white tabular-nums">{formatMoney(balance)}</p>
                </div>
              </>
            )}
          </div>

          <div className="border border-gray-200 dark:border-slate-700 rounded-lg overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-slate-700">
                <tr>
                  <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 dark:text-gray-400">Item</th>
                  <th className="px-3 py-2 text-center text-xs font-medium text-gray-500 dark:text-gray-400">Qty</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Unit Cost</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Sell Price</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Total</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">COGS</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-slate-700">
                {rows.length === 0 ? (
                  <tr><td colSpan="7" className="px-3 py-4 text-center text-gray-500 dark:text-gray-400">No items</td></tr>
                ) : rows.map(({ item, qty, baseCost, sell, total, cogs, profit, multiplier, effectiveCost }, idx) => (
                  <tr key={idx} className="hover:bg-gray-50 dark:hover:bg-slate-700/50">
                    <td className="px-3 py-2 text-gray-900 dark:text-white">
                      {item.name}
                      {item.inventoryDeleted && (
                        <span className="ml-2 px-1.5 py-0.5 rounded text-[10px] font-medium bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400 whitespace-nowrap">
                          Deleted item
                        </span>
                      )}
                      {multiplier !== 1 && (
                        <span className="block text-xs text-blue-500 mt-0.5">({multiplier}x base)</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-center text-gray-600 dark:text-gray-400 tabular-nums">{qty}</td>
                    <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400 tabular-nums whitespace-nowrap">
                      <span className="font-medium text-gray-900 dark:text-white">{formatMoney(effectiveCost)}</span>
                      {multiplier !== 1 && (
                        <span className="block text-xs text-gray-400">({multiplier}x {formatMoney(baseCost)} base)</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400 tabular-nums whitespace-nowrap">{formatMoney(sell)}</td>
                    <td className="px-3 py-2 text-right font-medium text-gray-900 dark:text-white tabular-nums whitespace-nowrap">{formatMoney(total)}</td>
                    <td className="px-3 py-2 text-right font-medium text-orange-600 dark:text-orange-400 tabular-nums whitespace-nowrap">{formatMoney(cogs)}</td>
                    <td className={`px-3 py-2 text-right font-medium tabular-nums whitespace-nowrap ${profit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                      {formatMoney(profit)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-gray-50 dark:bg-slate-700 font-bold">
                <tr>
                  <td colSpan="4" className="px-3 py-2 text-right text-gray-900 dark:text-white">Totals:</td>
                  <td className="px-3 py-2 text-right text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap">{formatMoney(calcTotalRevenue)}</td>
                  <td className="px-3 py-2 text-right text-orange-600 dark:text-orange-400 tabular-nums whitespace-nowrap">{formatMoney(calcTotalCogs)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums whitespace-nowrap ${calcTotalProfit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                    {formatMoney(calcTotalProfit)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {sale.notes && (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              <span className="font-medium">Notes:</span> {sale.notes}
            </p>
          )}

          {voidRequests.length > 0 && (
            <div className="border border-gray-200 dark:border-slate-700 rounded-lg p-3">
              <p className="text-sm font-bold text-gray-900 dark:text-white mb-2">Void request history</p>
              <ul className="space-y-2 text-sm">
                {voidRequests.map((r) => (
                  <li key={r.id} className="flex flex-col gap-0.5">
                    <span className="text-gray-900 dark:text-white">
                      <span className={`px-2 py-0.5 rounded-full text-xs font-medium mr-2 ${
                        r.status === 'APPROVED' ? 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                        : r.status === 'REJECTED' ? 'bg-gray-100 text-gray-700 dark:bg-slate-700 dark:text-gray-300'
                        : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'}`}>
                        {r.status}{r.resolution_type ? ` · ${r.resolution_type}` : ''}
                      </span>
                      {r.reason}
                    </span>
                    <span className="text-xs text-gray-500 dark:text-gray-400">
                      Requested {formatDateTime(r.created_at)}
                      {r.requested_by_name ? ` by ${r.requested_by_name}` : ''}
                      {r.reviewed_at ? ` · Reviewed ${formatDateTime(r.reviewed_at)}` : ''}
                      {r.reviewed_by_name ? ` by ${r.reviewed_by_name}` : ''}
                      {r.review_note ? ` · "${r.review_note}"` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {!isLocalOnly && <CommentSection entityType="SALE" entityId={sale.id} />}

          <div className="flex flex-col sm:flex-row sm:justify-end gap-2 pt-4 border-t border-gray-200 dark:border-slate-700">
            {!isLocalOnly && (
              <>
                <button type="button" onClick={handleDownloadPDF}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-sm font-medium rounded-lg transition">
                  <Download className="w-4 h-4" /> Download PDF{(isVoided || isReversed) ? ` (${lifecycle})` : ''}
                </button>
                <button type="button" onClick={handlePrint}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-lg transition shadow-sm">
                  <Printer className="w-4 h-4" /> Print Receipt{(isVoided || isReversed) ? ` (${lifecycle})` : ''}
                </button>
              </>
            )}
            {isFailed && onRetryFailed && (
              <button type="button" onClick={() => onRetryFailed(sale)}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-lg transition">
                Retry sync
              </button>
            )}
            {isFailed && onDiscardFailed && (
              <button type="button" onClick={() => { if (window.confirm('Discard this failed sale permanently?')) onDiscardFailed(sale); }}
                className="px-4 py-2 border border-red-300 dark:border-red-700 text-red-600 dark:text-red-400 text-sm font-medium rounded-lg transition">
                Discard
              </button>
            )}
            <button type="button" onClick={onClose}
              className="px-4 py-2 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-sm font-medium rounded-lg transition">
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SaleDetailModal;