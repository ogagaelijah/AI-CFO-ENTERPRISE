// frontend/src/components/Sales/SaleDetailModal.jsx
// v1.6.1-prod — FIX: Cost column now shows EFFECTIVE cost per sold unit first.
//               e.g. Coke: ₦2,250 (0.5x ₦4,500 base) | Blue Band: ₦12,000 (6x ₦2,000 base)
//               FIX: Totals now summed from displayed rows (single source of truth), not sale.*
// v1.6.0-prod — FIX: Shows soldUnit label for all non-base units (including 0.5, 0.25).
//               Clarifies "Unit Cost" header as "Cost (Base)" when multipliers are used.
// v1.5.0-prod — Awaits lazy-loaded sale receipt PDF generation.

import { X, Printer, Download } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { printSaleReceipt, downloadSaleReceiptPDF } from '../../utils/saleReceipt';
import CommentSection from '../Comments/CommentSection';

const SaleDetailModal = ({ isOpen, sale, isLoading, onClose, businessInfo = null }) => {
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

  const handlePrint = () => {
    printSaleReceipt(sale, resolvedBusinessInfo);
  };

  const handleDownloadPDF = async () => {
    try {
      await downloadSaleReceiptPDF(sale, resolvedBusinessInfo);
    } catch (err) {
      console.error('Sale receipt download failed:', err);
      window.alert('Failed to generate the sale receipt PDF. Please try again.');
    }
  };

  // ★ FIXED v1.6.1: Single source of truth — build rows once, Totals = sum(rows).
  // Effective Cost = COGS / Qty (per SOLD unit), so it matches Sell Price base.
  // Base Cost = item.costPrice / unitCost (per BASE unit, from backend).
  let calcTotalRevenue = 0;
  let calcTotalCogs = 0;
  let calcTotalProfit = 0;

  const rows = items.map((item) => {
    const qty = Number(item.quantity) || 0;
    const baseCost = Number(item.costPrice || item.unitCost) || 0;
    const sell = Number(item.sellingPrice || item.unitPrice) || 0;
    const total = qty * sell;

    const multiplier = Number(item.unitMultiplier) || 1;
    // Use backend COGS if available, else qty * baseCost * multiplier
    const cogs = item.cogs !== undefined && item.cogs !== null
      ? Number(item.cogs)
      : qty * baseCost * multiplier;
    const profit = total - cogs;

    // ★ Effective cost per SOLD unit — this is what the cashier should compare to Sell.
    const effectiveCost = qty > 0 ? cogs / qty : 0;

    calcTotalRevenue += total;
    calcTotalCogs += cogs;
    calcTotalProfit += profit;

    return { item, qty, baseCost, sell, total, cogs, profit, multiplier, effectiveCost };
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] overflow-y-auto">
        <div className="flex items-center justify-between p-4 border-b border-gray-200 dark:border-slate-700 sticky top-0 bg-white dark:bg-slate-800 z-10">
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">Sale Details</h2>
          <button
            onClick={onClose}
            className="p-1 hover:bg-gray-100 dark:hover:bg-slate-700 rounded-lg transition"
          >
            <X className="w-6 h-6 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-4 space-y-4">
          {/* Header Info */}
          <div className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <p className="text-gray-500 dark:text-gray-400">Customer</p>
              <p className="font-medium text-gray-900 dark:text-white">
                {sale.customer_name || 'Walk-in'}
              </p>
            </div>
            <div>
              <p className="text-gray-500 dark:text-gray-400">Payment Status</p>
              <span className={`px-2 py-1 rounded-full text-xs font-medium ${statusColor}`}>
                {sale.payment_status}
              </span>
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
                {sale.invoice_no || `#${sale.id}`}
              </p>
            </div>
          </div>

          {/* Items Table */}
          <div className="border border-gray-200 dark:border-slate-700 rounded-lg overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-gray-50 dark:bg-slate-700">
                <tr>
                  <th className="px-3 py-2 text-left text-xs font-medium text-gray-500 dark:text-gray-400">Item</th>
                  <th className="px-3 py-2 text-center text-xs font-medium text-gray-500 dark:text-gray-400">Qty</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">Unit Cost</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">Sell Price</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">Total</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">COGS</th>
                  <th className="px-3 py-2 text-right text-xs font-medium text-gray-500 dark:text-gray-400">Profit</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200 dark:divide-slate-700">
                {rows.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="px-3 py-4 text-center text-gray-500 dark:text-gray-400">
                      No items
                    </td>
                  </tr>
                ) : (
                  rows.map(({ item, qty, baseCost, sell, total, cogs, profit, multiplier, effectiveCost }, idx) => {
                    return (
                      <tr key={idx} className="hover:bg-gray-50 dark:hover:bg-slate-700/50">
                        <td className="px-3 py-2 text-gray-900 dark:text-white">
                          {item.name}
                          {/* ★ Show label for ALL non-base units (0.5, 0.25, 6, etc.) */}
                          {multiplier !== 1 && (
                            <span className="block text-xs text-blue-500 mt-0.5">({multiplier}x base)</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-center text-gray-600 dark:text-gray-400">{qty}</td>
                        <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400">
                          {/* ★ FIXED v1.6.1: Effective cost first, base breakdown in brackets for packs/halves */}
                          <span className="font-medium text-gray-900 dark:text-white">₦{effectiveCost.toLocaleString()}</span>
                          {multiplier !== 1 && (
                            <span className="block text-xs text-gray-400">
                              ({multiplier}x ₦{baseCost.toLocaleString()} base)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right text-gray-600 dark:text-gray-400">
                          ₦{sell.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-gray-900 dark:text-white">
                          ₦{total.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-right font-medium text-orange-600 dark:text-orange-400">
                          ₦{cogs.toLocaleString()}
                        </td>
                        <td
                          className={`px-3 py-2 text-right font-medium ${
                            profit >= 0
                              ? 'text-green-600 dark:text-green-400'
                              : 'text-red-600 dark:text-red-400'
                          }`}
                        >
                          ₦{profit.toLocaleString()}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              <tfoot className="bg-gray-50 dark:bg-slate-700 font-bold">
                <tr>
                  <td colSpan="4" className="px-3 py-2 text-right text-gray-900 dark:text-white">
                    Totals:
                  </td>
                  <td className="px-3 py-2 text-right text-blue-600 dark:text-blue-400">
                    ₦{calcTotalRevenue.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right text-orange-600 dark:text-orange-400">
                    ₦{calcTotalCogs.toLocaleString()}
                  </td>
                  <td
                    className={`px-3 py-2 text-right ${
                      calcTotalProfit >= 0
                        ? 'text-green-600 dark:text-green-400'
                        : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    ₦{calcTotalProfit.toLocaleString()}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {/* Notes */}
          {sale.notes && (
            <p className="text-sm text-gray-500 dark:text-gray-400">
              <span className="font-medium">Notes:</span> {sale.notes}
            </p>
          )}

          {/* Internal Comments Section */}
          <CommentSection entityType="SALE" entityId={sale.id} />

          {/* Footer actions */}
          <div className="flex flex-col sm:flex-row sm:justify-end gap-2 pt-4 border-t border-gray-200 dark:border-slate-700">
            <button
              type="button"
              onClick={handleDownloadPDF}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-sm font-medium rounded-lg transition"
            >
              <Download className="w-4 h-4" />
              Download PDF
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white text-sm font-medium rounded-lg transition shadow-sm"
            >
              <Printer className="w-4 h-4" />
              Print Receipt
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 bg-gray-100 dark:bg-gray-700 hover:bg-gray-200 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-300 text-sm font-medium rounded-lg transition"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SaleDetailModal;