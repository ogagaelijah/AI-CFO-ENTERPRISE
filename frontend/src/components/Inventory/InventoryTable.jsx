// frontend/src/components/Inventory/InventoryTable.jsx
// v1.2.0 — Money exact 2 decimals, tabular-nums, nowrap. Profit margin
//          on second line so money values align in column.
// v1.1.3 — guard action buttons: render only if handler exists (Cashier read-only).
// v1.1.2 — shows "· pending" label on temp/unsynced rows.
// v1.1.1 — FIX: Force Number() on quantity and reorder_level.
//            FIX: Use ?? 5 not || 5, so reorder_level = 0 means "never warn".
// v1.1.0 — Force Number() on quantity / reorder / money fields.
// v1.0.1 — onDelete now passes the full item object.

import { Package, Edit, Trash2 } from 'lucide-react';

const formatMoney = (value) =>
  `₦${Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const InventoryTable = ({ items, onAdjust, onEdit, onDelete }) => {
  const getStatus = (item) => {
    const qty = Number(item.quantity) || 0;
    const reorder = Number(item.reorder_level ?? 5);

    if (qty <= 0) return { label: 'Out of Stock', color: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400', icon: '🚫' };
    if (qty <= reorder) return { label: 'Low Stock', color: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400', icon: '⚠️' };
    return { label: 'In Stock', color: 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400', icon: '✅' };
  };

  if (!items || items.length === 0) {
    return (
      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 p-8 text-center">
        <p className="text-gray-500 dark:text-gray-400">No items in inventory. Add your first item!</p>
      </div>
    );
  }

  return (
    <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-gray-50 dark:bg-slate-700">
            <tr>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Item</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider whitespace-nowrap">Qty</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider whitespace-nowrap">Cost</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider whitespace-nowrap">Sell</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider whitespace-nowrap">Profit</th>
              <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Status</th>
              <th className="px-4 py-3 text-right text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wider">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-200 dark:divide-slate-700">
            {items.map((item) => {
              const status = getStatus(item);
              const profit = (Number(item.selling_price) || 0) - (Number(item.cost_price) || 0);
              const costPrice = Number(item.cost_price) || 0;
              const marginPct = costPrice > 0 ? (profit / costPrice) * 100 : 0;
              const isPending = Number(item.id) < 0 || item.synced === 0;

              return (
                <tr key={item.id} className="hover:bg-gray-50 dark:hover:bg-slate-700/50 transition">
                  <td className="px-4 py-3">
                    <div>
                      <p className="text-sm font-medium text-gray-900 dark:text-white">
                        {item.item_name}
                        {isPending && (
                          <span className="ml-2 text-xs font-normal text-amber-600 dark:text-amber-400">· pending</span>
                        )}
                      </p>
                      <p className="text-xs text-gray-500 dark:text-gray-400">{item.base_unit || 'Piece'}</p>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right text-sm font-medium text-gray-900 dark:text-white tabular-nums whitespace-nowrap">
                    {Number(item.quantity) || 0}
                  </td>
                  <td className="px-4 py-3 text-right text-sm text-gray-600 dark:text-gray-300 tabular-nums whitespace-nowrap">
                    {formatMoney(costPrice)}
                  </td>
                  <td className="px-4 py-3 text-right text-sm text-gray-600 dark:text-gray-300 tabular-nums whitespace-nowrap">
                    {formatMoney(item.selling_price)}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                    <span className={`text-sm font-medium ${profit > 0 ? 'text-green-600 dark:text-green-400' : profit < 0 ? 'text-red-600 dark:text-red-400' : 'text-gray-400'}`}>
                      {formatMoney(profit)}
                    </span>
                    {profit > 0 && (
                      <span className="block text-xs text-gray-400">
                        ({marginPct.toFixed(1)}%)
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-sm whitespace-nowrap">
                    <span className={`px-2 py-1 rounded-full text-xs font-medium ${status.color}`}>
                      {status.icon} {status.label}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                    {onAdjust && (
                      <button
                        onClick={() => onAdjust(item)}
                        className="p-1 text-gray-400 hover:text-blue-600 dark:hover:text-blue-400 transition"
                        title="Adjust Stock"
                      >
                        <Package className="w-4 h-4" />
                      </button>
                    )}
                    {onEdit && (
                      <button
                        onClick={() => onEdit(item)}
                        className="p-1 text-gray-400 hover:text-primary-600 dark:hover:text-gold-400 transition"
                        title="Edit"
                      >
                        <Edit className="w-4 h-4" />
                      </button>
                    )}
                    {onDelete && (
                      <button
                        onClick={() => onDelete(item)}
                        className="p-1 text-gray-400 hover:text-red-600 transition"
                        title="Delete"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default InventoryTable;