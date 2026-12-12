// frontend/src/components/Sales/ConfirmModal.jsx
// v2.1.2-prod — FIX: Totals now summed from displayed rows (single source of truth), not passed totals.
//               FIX: tfoot columns aligned — Total Cost under Cost, Total Revenue under Total, Total Profit under Profit.
// v2.1.1-prod — FIX: Shows multiplier label for all non-base units (was > 1, broke Half Cartons at 0.5).
// v2.1.0-prod — Fixes pack COGS calculation and restores original table structure.

import { X, Loader2 } from 'lucide-react';

const ConfirmModal = ({ isOpen, data, totalRevenue, onConfirm, onCancel, submitting = false }) => {
  if (!isOpen || !data) return null;

  const { items = [], customerName, paymentStatus, notes } = data;

  // ★ FIXED v2.1.2: Single source of truth — Totals = sum(rows), never passed totals.
  // Rows and Totals now use the EXACT same math, so they can never drift apart.
  let calcTotalQty = 0;
  let calcTotalCost = 0;
  let calcTotalRevenue = 0;
  let calcTotalProfit = 0;

  const rows = items.map((item) => {
    const qty = parseFloat(item.quantity) || 0;
    // ★ costPrice already includes pack multiplier from RecordSaleModal — DO NOT multiply again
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

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl max-w-2xl w-full max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Confirm Sale</h2>
          <button
            onClick={onCancel}
            disabled={submitting}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <div className="grid grid-cols-2 gap-2 text-sm">
            <p><span className="font-medium text-gray-700 dark:text-gray-300">Customer:</span> {customerName}</p>
            <p><span className="font-medium text-gray-700 dark:text-gray-300">Payment:</span> {paymentStatus}</p>
          </div>

          <div className="border border-gray-200 dark:border-slate-700 rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-slate-700">
                <tr>
                  <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 dark:text-gray-400">Item</th>
                  <th className="px-3 py-2 text-center text-xs font-medium text-gray-500 dark:text-gray-400">Qty</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">Cost</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">Sell</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">Total</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-slate-700">
                {rows.map(({ item, qty, cost, sell, total, profit }, idx) => {
                  return (
                    <tr key={idx} className="hover:bg-gray-50 dark:hover:bg-slate-700/50">
                      <td className="px-3 py-2 text-gray-900 dark:text-white">
                        {item.name}
                        {/* ★ FIXED v2.1.1: Show label for ALL non-base units, including 0.5 (Half Carton) */}
                        {item.unitMultiplier !== 1 && item.unitMultiplier !== undefined && (
                          <span className="block text-xs text-blue-500 mt-0.5">({item.unitMultiplier}x base)</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center text-gray-600 dark:text-gray-400">{qty}</td>
                      <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400">₦{cost.toLocaleString()}</td>
                      <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400">₦{sell.toLocaleString()}</td>
                      <td className="px-3 py-2 text-right font-medium text-gray-900 dark:text-white">₦{total.toLocaleString()}</td>
                      <td className={`px-3 py-2 text-right font-medium ${profit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                        ₦{profit.toLocaleString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-gray-50 dark:bg-slate-700 font-bold">
                <tr>
                  {/* ★ FIXED v2.1.2: 6 cells, 1 per header — no colSpan shift. */}
                  {/* Item | Qty total | Total Cost | (blank Sell) | Total Revenue | Total Profit */}
                  <td className="px-3 py-2 text-right text-gray-900 dark:text-white">Totals:</td>
                  <td className="px-3 py-2 text-center text-gray-900 dark:text-white">{calcTotalQty}</td>
                  <td className="px-3 py-2 text-right text-gray-900 dark:text-white">₦{calcTotalCost.toLocaleString()}</td>
                  <td className="px-3 py-2 text-right text-gray-900 dark:text-white">—</td>
                  <td className="px-3 py-2 text-right text-blue-600 dark:text-blue-400">₦{calcTotalRevenue.toLocaleString()}</td>
                  <td className={`px-3 py-2 text-right ${calcTotalProfit >= 0 ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}>
                    ₦{calcTotalProfit.toLocaleString()}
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
            <button
              type="button"
              onClick={onCancel}
              disabled={submitting}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Back
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={submitting}
              className="flex-1 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center space-x-2"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Recording...</span>
                </>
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