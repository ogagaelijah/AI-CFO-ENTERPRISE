// frontend/src/components/Inventory/RestockModal.jsx
// v1.2.0 — Money exact 2 decimals everywhere (current, banner, error).
//          tabular-nums on money/quantity inputs and summary.
// v1.1.1 — FIX: Blank screen. v1.1.0 called useMemo() AFTER `if (!isOpen) return null`.
//          React hooks must run before ANY early return. All hooks now run first,
//          early return moved to the very bottom, just before JSX.
//          No logic change from v1.1.0: New Selling Price + Cost > Selling guard + deduped Sold Unit + Base Unit locked.

import { useState, useEffect, useMemo } from 'react';
import { X, AlertTriangle } from 'lucide-react';
import { useWriteGuard } from '../../hooks/useWriteGuard';
import ReadOnlyBanner from '../common/ReadOnlyBanner';

const formatMoney = (value) =>
  `₦${Number(value || 0).toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

const RestockModal = ({ isOpen, onClose, items = [], preselectedId = null, onSubmit }) => {
  const { canWrite, guardMessage } = useWriteGuard();

  const [selectedId, setSelectedId] = useState(preselectedId || '');
  const [quantity, setQuantity] = useState('');
  const [soldUnit, setSoldUnit] = useState('');
  const [costPrice, setCostPrice] = useState('');
  const [sellingPrice, setSellingPrice] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setSelectedId(preselectedId || '');
      setQuantity('');
      setSoldUnit('');
      setCostPrice('');
      setSellingPrice('');
      setReason('');
      setError('');
    }
  }, [isOpen, preselectedId]);

  const selectedItem = items.find(i => String(i.id) === String(selectedId));
  const oldCost = Number(selectedItem?.cost_price ?? selectedItem?.costPrice ?? 0);
  const oldSelling = Number(selectedItem?.selling_price ?? selectedItem?.sellingPrice ?? 0);
  const baseUnit = selectedItem?.base_unit || selectedItem?.baseUnit || 'Piece';

  const unitOptions = useMemo(() => {
    if (!selectedItem) return [];
    const list = [baseUnit];
    for (const p of (selectedItem.packs || [])) {
      const name = p.pack_name || p.packName;
      if (name && !list.includes(name)) list.push(name);
    }
    return list;
  }, [selectedItem, baseUnit]);

  const effectiveCost = costPrice === '' ? oldCost : parseFloat(costPrice);
  const effectiveSelling = sellingPrice === '' ? oldSelling : parseFloat(sellingPrice);
  const costExceedsSelling = Number.isFinite(effectiveCost) && Number.isFinite(effectiveSelling) && effectiveSelling > 0 && effectiveCost > effectiveSelling;
  const profitPerUnit = Number.isFinite(effectiveCost) && Number.isFinite(effectiveSelling) ? effectiveSelling - effectiveCost : null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canWrite) return;
    if (!selectedId) { setError('Please select a product to restock'); return; }
    const qty = parseFloat(quantity);
    if (!Number.isFinite(qty) || qty <= 0) { setError('Quantity must be greater than 0'); return; }
    if (costPrice !== '' && (!Number.isFinite(parseFloat(costPrice)) || parseFloat(costPrice) < 0)) { setError('Cost price cannot be negative'); return; }
    if (sellingPrice !== '' && (!Number.isFinite(parseFloat(sellingPrice)) || parseFloat(sellingPrice) < 0)) { setError('Selling price cannot be negative'); return; }
    if (costExceedsSelling) { setError(`New cost ${formatMoney(effectiveCost)} is higher than selling ${formatMoney(effectiveSelling)}. Raise selling price first.`); return; }

    setLoading(true);
    setError('');
    try {
      await onSubmit({
        inventoryItemId: selectedId,
        quantity: qty,
        soldUnit: soldUnit || baseUnit,
        costPrice: costPrice === '' ? null : parseFloat(costPrice),
        sellingPrice: sellingPrice === '' ? null : parseFloat(sellingPrice),
        reason: reason || 'Restock — added stock',
      });
      onClose();
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Failed to restock');
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
        <div className="sticky top-0 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-6 py-4 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Restock</h2>
            <p className="text-sm text-gray-500 dark:text-gray-400">Add quantity to an existing product</p>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg"><X className="w-5 h-5 text-gray-500" /></button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <ReadOnlyBanner className="mb-2" />
          {error && <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 rounded-lg text-red-700 text-sm tabular-nums">{error}</div>}

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Product <span className="text-red-500">*</span></label>
            <select value={selectedId} onChange={(e) => { setSelectedId(e.target.value); setSoldUnit(''); setCostPrice(''); setSellingPrice(''); }}
              className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white">
              <option value="">Select product...</option>
              {items.map(item => (
                <option key={item.id} value={item.id}>
                  {item.item_name || item.itemName} — {Number(item.quantity) || 0} {item.base_unit || item.baseUnit || 'Piece'} in stock
                </option>
              ))}
            </select>
            <p className="text-xs text-gray-500 mt-1">If product is not here, use Add New Item or Purchase instead.</p>
          </div>

          {selectedItem && (
            <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-3 text-sm space-y-1 tabular-nums">
              <p><span className="font-medium">Current:</span> {Number(selectedItem.quantity) || 0} {baseUnit}</p>
              <p><span className="font-medium">Cost:</span> {formatMoney(oldCost)}</p>
              <p><span className="font-medium">Selling:</span> {formatMoney(oldSelling)}</p>
              <p><span className="font-medium">Base Unit:</span> {baseUnit} <span className="text-gray-500">(locked — cannot change in Restock)</span></p>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Sold Unit — pack you are adding in</label>
            <select value={soldUnit} onChange={(e) => setSoldUnit(e.target.value)}
              className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white">
              <option value="">Use base unit ({baseUnit})</option>
              {unitOptions.map(u => <option key={u} value={u}>{u}</option>)}
            </select>
            <p className="text-xs text-gray-500 mt-1">e.g. Add 2 Cartons = 24 Pieces if 1 Carton = 12. Backend converts it. Base unit stays {baseUnit}.</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Quantity to Add <span className="text-red-500">*</span></label>
            <input type="number" value={quantity} onChange={(e) => setQuantity(e.target.value)} step="any" min="0"
              placeholder="e.g. 10" className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white tabular-nums" />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">New Cost Price (Optional)</label>
            <input type="number" value={costPrice} onChange={(e) => setCostPrice(e.target.value)} step="any" min="0"
              placeholder="Leave empty to keep current cost" className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white tabular-nums" />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">New Selling Price (Optional)</label>
            <input type="number" value={sellingPrice} onChange={(e) => setSellingPrice(e.target.value)} step="any" min="0"
              placeholder="Leave empty to keep current selling price" className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white tabular-nums" />
            <p className="text-xs text-gray-500 mt-1">Fill this if your new cost is higher than old selling price.</p>
          </div>

          {selectedItem && profitPerUnit !== null && (
            <div className={`p-3 rounded-lg text-sm flex gap-2 tabular-nums ${costExceedsSelling ? 'bg-red-50 dark:bg-red-900/20 border border-red-200 text-red-700' : 'bg-green-50 dark:bg-green-900/20 border border-green-200 text-green-700'}`}>
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {costExceedsSelling
                  ? `After restock: Cost ${formatMoney(effectiveCost)} > Selling ${formatMoney(effectiveSelling)} = LOSS of ${formatMoney(Math.abs(profitPerUnit))} / unit. Raise Selling Price to at least ${formatMoney(effectiveCost)}.`
                  : `After restock: Cost ${formatMoney(effectiveCost)} / Selling ${formatMoney(effectiveSelling)} = Profit ${formatMoney(profitPerUnit)} / unit.`}
              </span>
            </div>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Reason (Optional)</label>
            <input type="text" value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Restock from market" className="w-full px-3 py-2 border rounded-lg bg-white dark:bg-gray-700 dark:border-gray-600 dark:text-white" />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700">Cancel</button>
            <button type="submit" disabled={loading || !canWrite || costExceedsSelling} title={costExceedsSelling ? 'Cost is higher than selling price' : guardMessage}
              className={`px-4 py-2 text-sm font-medium rounded-lg ${(loading || !canWrite || costExceedsSelling) ? 'bg-gray-300 cursor-not-allowed' : 'bg-green-600 hover:bg-green-700 text-white'}`}>
              {loading ? 'Adding...' : 'Add Stock'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default RestockModal;