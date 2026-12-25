// frontend/src/components/Inventory/AdjustStockModal.jsx
// v1.5.0 — FIX Set Exact allows 0. Pack name fallback pack_name||packName.
//          tabular-nums on quantities.
// v1.4.2-prod — passes adjustType + targetQty to parent for offline SET.
// v1.4.1-prod — Adds soldUnit selector (Base + Packs) to prevent manual conversion math.
//               FIX v1.4.1: soldUnit syncs when item changes (useEffect).
//               FIX v1.4.1: Restores New Quantity preview in confirm step (with pack conversion).
//               FIX v1.4.1: Restores Remove validation in frontend (using pack multiplier for UX, backend is truth).
//               FIX v1.4.1: Error shown in confirm step too.

import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { useWriteGuard } from '../../hooks/useWriteGuard';
import ReadOnlyBanner from '../common/ReadOnlyBanner';

const AdjustStockModal = ({ isOpen, item, onClose, onSubmit }) => {
  const { canWrite, guardMessage } = useWriteGuard();

  const [adjustType, setAdjustType] = useState('add');
  const [quantity, setQuantity] = useState('');
  const [soldUnit, setSoldUnit] = useState(item?.base_unit || 'Piece');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState(1);

  useEffect(() => {
    if (item) {
      setSoldUnit(item.base_unit || 'Piece');
      setQuantity('');
      setAdjustType('add');
      setStep(1);
      setError('');
    }
  }, [item?.id]);

  if (!isOpen || !item) return null;

  const unitOptions = [
    { name: item.base_unit || 'Piece', label: `1 ${item.base_unit || 'Piece'} (Base)`, multiplier: 1 },
    ...(item.packs || []).map(p => {
      const packName = p.pack_name || p.packName;
      return {
        name: packName,
        label: `${packName} (${p.multiplier} ${item.base_unit || 'Piece'})`,
        multiplier: Number(p.multiplier) || 1,
      };
    })
  ];

  const selectedMultiplier = unitOptions.find(o => o.name === soldUnit)?.multiplier || 1;
  const currentQty = Number(item.quantity) || 0;

  const getBaseQty = () => {
    const qty = Math.abs(parseFloat(quantity)) || 0;
    if (adjustType === 'set') return qty;
    return qty * selectedMultiplier;
  };

  const getNewQuantity = () => {
    const qty = Math.abs(parseFloat(quantity)) || 0;
    if (adjustType === 'add') return currentQty + qty * selectedMultiplier;
    if (adjustType === 'remove') return currentQty - qty * selectedMultiplier;
    return qty;
  };

  const newQuantity = getNewQuantity();

  const handleNext = () => {
    const qty = parseFloat(quantity);
    if (quantity === '' || isNaN(qty) || qty < 0 || (adjustType !== 'set' && qty <= 0)) {
      setError(adjustType === 'set' ? 'Quantity cannot be negative' : 'Quantity must be greater than 0');
      return;
    }
    if (adjustType === 'set' && soldUnit !== item.base_unit) {
      setError('"Set Exact" only works with the Base Unit. Use Add/Remove for packs.');
      return;
    }
    if (adjustType === 'remove') {
      const baseToRemove = qty * selectedMultiplier;
      if (baseToRemove > currentQty) {
        setError(`Cannot remove ${qty} ${soldUnit} (= ${baseToRemove} ${item.base_unit}). Only ${currentQty} ${item.base_unit} available.`);
        return;
      }
    }
    setError('');
    setStep(2);
  };

  const handleBack = () => {
    setError('');
    setStep(1);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canWrite) return;
    setLoading(true);
    setError('');
    try {
      const qty = Math.abs(parseFloat(quantity));
      let adjustment = 0;

      if (adjustType === 'add') {
        adjustment = qty;
      } else if (adjustType === 'remove') {
        adjustment = -qty;
      } else if (adjustType === 'set') {
        if (soldUnit !== item.base_unit) {
          throw new Error('"Set Exact" only works with the Base Unit. Use Add/Remove for packs.');
        }
        adjustment = qty - currentQty;
      }

      await onSubmit(item.id, {
        adjustment,
        adjustType,
        targetQty: adjustType === 'set' ? qty : undefined,
        soldUnit,
        reason: `Manual adjustment: ${adjustType} ${qty} ${soldUnit}`
      });
    } catch (err) {
      setError(err.message || 'Failed to adjust');
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setAdjustType('add');
    setQuantity('');
    setSoldUnit(item?.base_unit || 'Piece');
    setStep(1);
    setError('');
    onClose();
  };

  if (step === 1) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
        <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md">
          <div className="sticky top-0 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-6 py-4 flex items-center justify-between z-10">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Adjust Stock: {item.item_name}</h2>
            <button onClick={handleClose} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition">
              <X className="w-5 h-5 text-gray-500 dark:text-gray-400" />
            </button>
          </div>

          <div className="p-6 space-y-4">
            <ReadOnlyBanner />

            <p className="text-sm text-gray-600 dark:text-gray-400 tabular-nums">Current Quantity: <span className="font-bold">{item.quantity || 0} {item.base_unit || 'units'}</span></p>

            {error && (
              <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400 text-sm tabular-nums">
                {error}
              </div>
            )}

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-2">Adjustment Type</label>
              <div className="grid grid-cols-3 gap-2">
                {['add', 'remove', 'set'].map((type) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => { setAdjustType(type); setError(''); }}
                    className={`px-3 py-2 text-sm font-medium rounded-lg transition ${
                      adjustType === type
                        ? 'bg-primary-600 text-white'
                        : 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-200 dark:hover:bg-gray-600'
                    }`}
                  >
                    {type === 'add' ? 'Add' : type === 'remove' ? 'Remove' : 'Set Exact'}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                {adjustType === 'set' ? 'Set quantity to' : 'Quantity'}
              </label>
              <input
                type="number"
                value={quantity}
                onChange={(e) => { setQuantity(e.target.value); setError(''); }}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent tabular-nums"
                min="0"
                step="any"
                placeholder="0"
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Unit</label>
              <select
                value={soldUnit}
                onChange={(e) => { setSoldUnit(e.target.value); setError(''); }}
                className="w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
              >
                {unitOptions.map((opt) => (
                  <option key={opt.name} value={opt.name}>{opt.label}</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">Backend converts packs to base units. You don’t need to do math.</p>
            </div>

            <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-gray-700">
              <button
                type="button"
                onClick={handleClose}
                className="flex-1 px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleNext}
                className="flex-1 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
      <div className="bg-white dark:bg-gray-800 rounded-xl shadow-xl w-full max-w-md">
        <div className="sticky top-0 bg-white dark:bg-gray-800 border-b border-gray-200 dark:border-gray-700 px-6 py-4 flex items-center justify-between z-10">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Confirm Adjustment</h2>
          <button onClick={handleClose} className="p-1.5 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition">
            <X className="w-5 h-5 text-gray-500 dark:text-gray-400" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          <ReadOnlyBanner />

          {error && (
            <div className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-400 text-sm tabular-nums">
              {error}
            </div>
          )}

          <div className="bg-gray-50 dark:bg-gray-700/50 rounded-lg p-4 space-y-2">
            <p className="text-sm text-gray-600 dark:text-gray-400">Confirm stock adjustment:</p>
            <div className="space-y-1 text-sm tabular-nums">
              <p><span className="font-medium text-gray-700 dark:text-gray-300">Item:</span> {item.item_name}</p>
              <p><span className="font-medium text-gray-700 dark:text-gray-300">Current Quantity:</span> {item.quantity || 0} {item.base_unit || 'units'}</p>
              <p><span className="font-medium text-gray-700 dark:text-gray-300">Action:</span> {adjustType === 'add' ? 'Add' : adjustType === 'remove' ? 'Remove' : 'Set to'} {Math.abs(parseFloat(quantity)) || 0} {soldUnit}</p>
              {soldUnit !== item.base_unit && (
                <p><span className="font-medium text-gray-700 dark:text-gray-300">In base units:</span> {getBaseQty()} {item.base_unit}</p>
              )}
              <p><span className="font-medium text-gray-700 dark:text-gray-300">New Quantity:</span> <span className="font-bold text-blue-600 dark:text-blue-400">{newQuantity} {item.base_unit}</span></p>
            </div>
          </div>

          <div className="flex space-x-3 pt-4 border-t border-gray-200 dark:border-gray-700">
            <button
              type="button"
              onClick={handleBack}
              className="flex-1 px-4 py-2 border border-gray-300 dark:border-gray-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition"
            >
              Back
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={loading || !canWrite}
              title={guardMessage}
              className={`flex-1 px-4 py-2 rounded-lg transition ${
                loading || !canWrite
                  ? 'bg-gray-300 dark:bg-slate-600 text-gray-500 dark:text-gray-400 cursor-not-allowed'
                  : 'bg-green-600 hover:bg-green-700 text-white'
              }`}
            >
              {loading ? 'Adjusting...' : 'Confirm Adjustment'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default AdjustStockModal;