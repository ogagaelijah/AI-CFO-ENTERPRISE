// frontend/src/components/Sales/ConfirmModal.jsx
// v2.2.0 — money exact 2 decimals, tabular-nums; PARTIAL amount/balance shown.
// v2.1.2-prod — Totals summed from displayed rows; tfoot columns aligned.
// v2.1.1-prod — Multiplier label for all non-base units incl. 0.5.
// v2.1.0-prod — Pack COGS calculation, original table structure.

import { X, Loader2 } from 'lucide-react';

const formatMoney = (value) =>
  `₦${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const ConfirmModal = ({ isOpen, data, totalRevenue, onConfirm, onCancel, submitting = false }) => {
  if (!isOpen || !data) return null;

  const { items = [], customerName, paymentStatus, notes, amountPaid = 0 } = data;

  let calcTotalQty = 0;
  let calcTotalCost = 0;
  let calcTotalRevenue = 0;
  let calcTotalProfit = 0;

  const rows = items.map((item) => {
    const qty = parseFloat(item.quantity) || 0;
    const cost = parseFloat(item.costPrice) || 0;
    const sell = parseFloat(item.sellingPrice) || 0;
    const total = qty * sell;
    const rowCogs = qty * cost;
    const profit = total - rowCogs;
    calcTotalQty += qty;
    calcTotalCost += rowCogs;
    calcTotalRevenue += total;
    calcTotalProfit += profit;
    return { item, qty, cost, sell, total, rowCogs, profit };
  });

  const paid = Number(amountPaid) || 0;
  const balance = Math.max(0, calcTotalRevenue - paid);

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Confirm Sale</h2>
          <button onClick={onCancel} disabled={submitting}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed">
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <p><span className="font-medium text-gray-700 dark:text-gray-300">Customer:</span> {customerName}</p>
            <p><span className="font-medium text-gray-700 dark:text-gray-300">Payment:</span> {paymentStatus}</p>
            {paymentStatus === 'PARTIAL' && (
              <>
                <p><span className="font-medium text-gray-700 dark:text-gray-300">Amount Paid:</span> <span className="tabular-nums">{formatMoney(paid)}</span></p>
                <p><span className="font-medium text-gray-700 dark:text-gray-300">Balance:</span> <span className="tabular-nums">{formatMoney(balance)}</span></p>
              </>
            )}
          </div>

          <div className="border border-gray-200 dark:border-slate-700 rounded-lg overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-slate-700">
                <tr>
                  <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 dark:text-gray-400">Item</th>
                  <th className="px-3 py-2 text-center text-xs font-medium text-gray-500 dark:text-gray-400">Qty</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Cost</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Sell</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Total</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400 whitespace-nowrap">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-slate-700">
                {rows.map(({ item, qty, cost, sell, total, profit }, idx) => (
                  <tr key={idx} className="hover:bg-gray-50 dark:hover:bg-slate-700/50">
                    <td className="px-3 py-2 text-gray-900 dark:text-white">
                      {item.name}
                      {item.unitMultiplier !== 1 && item.unitMultiplier !== undefined && (
                        <span className="block text-xs text-blue-500 mt-0.5">({item.unitMultiplier}x base)</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-center text-gray-600 dark:text-gray-400 tabular-nums">{qty}</td>
                    <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400 tabular-nums whitespace-nowrap">{formatMoney(cost)}</td>
                    <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400 tabular-nums whitespace-nowrap">{formatMoney(sell)}</td>
                    <td className="px-3 py-2 text-right font-medium text-gray-900 dark:text-white tabular-nums whitespace-nowrap">{formatMoney(total)}</td>
                    <td className={`px-3 py-2 text-right font-medium tabular-nums whitespace-nowrap ${profit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                      {formatMoney(profit)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-gray-50 dark:bg-slate-700 font-bold">
                <tr>
                  <td className="px-3 py-2 text-right text-gray-900 dark:text-white">Totals:</td>
                  <td className="px-3 py-2 text-center text-gray-900 dark:text-white tabular-nums">{calcTotalQty}</td>
                  <td className="px-3 py-2 text-right text-gray-900 dark:text-white tabular-nums whitespace-nowrap">{formatMoney(calcTotalCost)}</td>
                  <td className="px-3 py-2 text-right text-gray-900 dark:text-white">—</td>
                  <td className="px-3 py-2 text-right text-blue-600 dark:text-blue-400 tabular-nums whitespace-nowrap">{formatMoney(calcTotalRevenue)}</td>
                  <td className={`px-3 py-2 text-right tabular-nums whitespace-nowrap ${calcTotalProfit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                    {formatMoney(calcTotalProfit)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {notes && (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              <span className="font-medium">Notes:</span> {notes}
            </p>
          )}

          <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-slate-700">
            <button type="button" onClick={onCancel} disabled={submitting}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50 disabled:cursor-not-allowed">
              Back
            </button>
            <button type="button" onClick={onConfirm} disabled={submitting}
              className="flex-1 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2">
              {submitting ? (
                <><Loader2 className="w-4 h-4 animate-spin" /><span>Recording...</span></>
              ) : (
                <span>Confirm Sale</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default ConfirmModal;