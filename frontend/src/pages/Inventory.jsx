// frontend/src/pages/Inventory.jsx
// v2.1.2 - Cross-client refresh: pull+re-read every 30s and on
//          focus/visibility while open. Queue drain re-reads for
//          any table. Fixes stale list until search (Defect 4).
// v2.1.1 - Offline restock optimistic patch now includes cost_price
//          and selling_price when entered. Blank prices keep old values.
// v2.1.0 - Delete item with pending sales: dialog warns, offers
//          keep sales (existing M7.1 order: sales sync, then delete)
//          or cancel item + pending sales before sync. Cancel only
//          offered when every pending sale contains only this item,
//          so other products in a multi-item sale are never lost.
//          Temp item cancel also removes its pending CREATE/EDIT/
//          RESTOCK/ADJUST queue records, item never reaches server.
// v2.0.5 - parsePacks canonicalizes packs to snake_case
//          (pack_name/selling_price) for replica rows. Offline temp
//          items created with camelCase packs (packName/sellingPrice)
//          now read correctly in RecordSaleModal.
// v2.0.4 - optimistic ADJUST ADD/REMOVE multiplies by pack multiplier.
// v2.0.3 - Phase M6-W: offline-first replica-backed Inventory.
//          - success toast auto-clears after 4s.
//          - Read: replica-first + pullAllReplicas on mount/refresh.
//          - Writes: online -> API + replica; offline/temp -> queue + optimistic.
//          - Preserves v1.6.1-prod: Restock sellingPrice, Add vs Restock,
//            Cashier read-only, URL search debounce, confirm modal.

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import api from '../services/api';
import { db } from '../db/localDB';
import { getInventoryFromReplica } from '../db/replicaRepository';
import { pullAllReplicas } from '../db/replicaSync';
import { Plus, RefreshCw, Search, PackagePlus } from 'lucide-react';
import PageHeader from '../components/common/PageHeader';
import Pagination from '../components/common/Pagination';
import InventorySummary from '../components/Inventory/InventorySummary';
import InventoryTable from '../components/Inventory/InventoryTable';
import AddStockModal from '../components/Inventory/AddStockModal';
import RestockModal from '../components/Inventory/RestockModal';
import EditItemModal from '../components/Inventory/EditItemModal';
import AdjustStockModal from '../components/Inventory/AdjustStockModal';
import ConfirmModal from '../components/Inventory/ConfirmModal';
import LowStockAlert from '../components/Inventory/LowStockAlert';

const DEFAULT_LIMIT = 10;

const readIntParam = (sp, key, fallback) => {
  const n = parseInt(sp.get(key), 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
};

const makeUUID = () =>
  (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });

const parsePacks = (value) => {
  try {
    const v = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(v)) return [];
    return v.map((p) => ({
      ...(p?.id != null ? { id: p.id } : {}),
      pack_name: p?.pack_name ?? p?.packName ?? '',
      multiplier: Number(p?.multiplier) || 1,
      selling_price: Number(p?.selling_price ?? p?.sellingPrice) || 0,
    }));
  } catch { return []; }
};

const packMultiplier = (row, soldUnit) => {
  const base = row?.base_unit || 'Piece';
  if (!soldUnit || soldUnit === base) return 1;
  const p = parsePacks(row?.packs).find(x => (x.pack_name || x.packName) === soldUnit);
  return Number(p?.multiplier) || 1;
};

const deleteReplicaRow = async (id) => {
  await db.inventory.delete(id);
  if (!Number.isNaN(Number(id))) await db.inventory.delete(Number(id));
  await db.inventory.delete(String(id));
};

const putReplicaRow = async (item) => {
  if (!item || item.id == null) return;
  if (item.deleted_at) { await deleteReplicaRow(item.id); return; }
  await db.inventory.put({
    id: item.id,
    business_id: item.business_id ?? null,
    item_name: item.item_name ?? '',
    base_unit: item.base_unit ?? 'Piece',
    quantity: Number(item.quantity) || 0,
    cost_price: Number(item.cost_price) || 0,
    selling_price: Number(item.selling_price) || 0,
    reorder_level: Number(item.reorder_level ?? 5) || 0,
    packs: parsePacks(item.packs),
    client_id: item.client_id ?? item.clientId ?? null,
    updated_at: item.updated_at ?? new Date().toISOString(),
    deleted_at: null,
    synced: item.synced ?? 1,
  });
};

const putTempReplicaRow = async (payload, clientId) => {
  const row = {
    id: -Date.now(),
    business_id: null,
    item_name: payload.itemName ?? payload.item_name ?? '',
    base_unit: payload.base_unit ?? payload.baseUnit ?? 'Piece',
    quantity: Number(payload.quantity) || 0,
    cost_price: Number(payload.cost_price ?? payload.costPrice) || 0,
    selling_price: Number(payload.selling_price ?? payload.sellingPrice) || 0,
    reorder_level: Number(payload.reorder_level ?? payload.reorderLevel ?? 5) || 0,
    packs: parsePacks(payload.packs),
    client_id: clientId,
    updated_at: new Date().toISOString(),
    deleted_at: null,
    synced: 0,
  };
  await db.inventory.put(row);
  return row;
};

const patchReplicaRow = async (id, patch) => {
  const row = await db.inventory.get(id);
  if (!row) return;
  await db.inventory.put({ ...row, ...patch, updated_at: new Date().toISOString() });
};

const computeSummary = (rows) => {
  let total_quantity = 0, total_cost_value = 0, total_selling_value = 0, total_profit = 0, low_stock_count = 0;
  for (const r of rows) {
    const q = Number(r.quantity) || 0;
    const c = Number(r.cost_price) || 0;
    const s = Number(r.selling_price) || 0;
    total_quantity += q;
    total_cost_value += q * c;
    total_selling_value += q * s;
    total_profit += q * (s - c);
    if (q <= Number(r.reorder_level ?? 5)) low_stock_count += 1;
  }
  return { total_items: rows.length, total_quantity, total_cost_value, total_selling_value, total_profit, low_stock_count };
};

const findPendingForItem = (queue, item) => {
  const localId = item?.client_id ? `local_${item.client_id}` : null;
  const matches = (inventoryId) =>
    inventoryId != null &&
    (String(inventoryId) === String(item?.id) ||
      (localId && String(inventoryId) === localId));

  const pendingSales = (queue || []).filter((q) => {
    if (q._table !== 'pendingSales') return false;
    const data = q.data || q;
    const items = Array.isArray(data.items) ? data.items : [];
    return items.some((it) => matches(it?.inventoryId));
  });

  const cancellable =
    pendingSales.length > 0 &&
    pendingSales.every((q) => {
      const data = q.data || q;
      const items = Array.isArray(data.items) ? data.items : [];
      return items.length > 0 && items.every((it) => matches(it?.inventoryId));
    });

  const pendingInventory = (queue || []).filter((q) => {
    if (q._table !== 'pendingInventory') return false;
    const data = q.data || {};
    return (
      (localId && (q.localId === localId || data.localId === localId)) ||
      (item?.client_id && (data.clientId === item.client_id || data.client_id === item.client_id))
    );
  });

  return { pendingSales, cancellable, pendingInventory, localId };
};

const Inventory = () => {
  const { user } = useAuth();
  const { isOnline, queue, syncQueue, addInventoryToQueue, cancelPendingRecords } = useOffline();
  const [searchParams, setSearchParams] = useSearchParams();
  const canEdit = user?.role !== 'CASHIER';

  const urlSearch = searchParams.get('search') || '';
  const urlPage = readIntParam(searchParams, 'page', 1);
  const urlLimit = readIntParam(searchParams, 'limit', DEFAULT_LIMIT);

  const [searchInput, setSearchInput] = useState(urlSearch);
  const [replicaRows, setReplicaRows] = useState([]);
  const [allRows, setAllRows] = useState([]);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showRestockModal, setShowRestockModal] = useState(false);
  const [showEditModal, setShowEditModal] = useState(false);
  const [showAdjustModal, setShowAdjustModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [selectedItem, setSelectedItem] = useState(null);
  const [deleteConfirmData, setDeleteConfirmData] = useState(null);
  const [deletePending, setDeletePending] = useState(null);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const isOnlineRef = useRef(isOnline);
  isOnlineRef.current = isOnline;

  useEffect(() => {
    const t = setTimeout(() => {
      if (searchInput === urlSearch) return;
      setSearchParams((prev) => {
        const sp = new URLSearchParams(prev);
        const v = searchInput.trim();
        if (v) sp.set('search', v); else sp.delete('search');
        sp.delete('page');
        return sp;
      }, { replace: true });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchInput]);

  useEffect(() => {
    if (urlSearch !== searchInput) setSearchInput(urlSearch);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlSearch]);

  useEffect(() => {
    if (!success) return;
    const t = setTimeout(() => setSuccess(''), 4000);
    return () => clearTimeout(t);
  }, [success]);

  const readReplica = useCallback(async () => {
    try {
      const [filtered, all] = await Promise.all([
        getInventoryFromReplica({ search: urlSearch }),
        getInventoryFromReplica({}),
      ]);
      setReplicaRows(filtered);
      setAllRows(all);
      setLoadError('');
      return filtered;
    } catch (e) {
      setLoadError(e?.message || 'Failed to read inventory');
      return [];
    } finally {
      setHasLoadedOnce(true);
    }
  }, [urlSearch]);

  const refresh = useCallback(async () => {
    if (isOnlineRef.current) {
      try { await pullAllReplicas(); } catch (e) { console.error('[Inventory] pull failed:', e?.message); }
    }
    return readReplica();
  }, [readReplica]);

  const mountedRef = useRef(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      await readReplica();
      if (!alive || mountedRef.current) return;
      mountedRef.current = true;
      if (isOnlineRef.current) {
        try { await pullAllReplicas(); } catch (e) { console.error('[Inventory] pull failed:', e?.message); }
        if (alive) await readReplica();
      }
    })();
    return () => { alive = false; };
  }, [readReplica]);

  const prevQueueLenRef = useRef(0);
  useEffect(() => {
    const len = (queue || []).length;
    if (prevQueueLenRef.current > 0 && len === 0) readReplica();
    prevQueueLenRef.current = len;
  }, [queue, readReplica]);

  // v2.1.2 cross-client freshness
  useEffect(() => {
    const tick = () => { if (isOnlineRef.current) refresh(); };
    const id = setInterval(tick, 30000);
    const onVisible = () => { if (document.visibilityState === 'visible') tick(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', tick);
    };
  }, [refresh]);

  const total = replicaRows.length;
  const totalPages = Math.max(1, Math.ceil(total / urlLimit));
  const page = Math.min(urlPage, totalPages);
  const pageRows = replicaRows.slice((page - 1) * urlLimit, page * urlLimit);
  const pagination = { page, limit: urlLimit, total, totalPages, hasNext: page < totalPages, hasPrev: page > 1 };

  const goToPage = useCallback((nextPage) => {
    const safe = Math.max(1, parseInt(nextPage, 10) || 1);
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev);
      if (safe === 1) sp.delete('page'); else sp.set('page', String(safe));
      return sp;
    }, { replace: true });
  }, [setSearchParams]);

  const setLimit = useCallback((newLimit) => {
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev);
      if (newLimit === DEFAULT_LIMIT) sp.delete('limit'); else sp.set('limit', String(newLimit));
      sp.delete('page');
      return sp;
    }, { replace: true });
  }, [setSearchParams]);

  useEffect(() => {
    if (!hasLoadedOnce || urlPage <= totalPages) return;
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev);
      if (totalPages === 1) sp.delete('page'); else sp.set('page', String(totalPages));
      return sp;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlPage, totalPages, hasLoadedOnce]);

  const summary = useMemo(() => computeSummary(allRows), [allRows]);
  const pendingInventoryCount = useMemo(
    () => (queue || []).filter((q) => q._table === 'pendingInventory').length,
    [queue]
  );

  const handleAddStock = async (data) => {
    const clientId = makeUUID();
    const localId = `local_${clientId}`;
    const payload = {
      itemName: data.itemName,
      base_unit: data.baseUnit,
      quantity: data.quantity,
      cost_price: data.costPrice,
      selling_price: data.sellingPrice,
      packs: data.packs || [],
      reorder_level: data.reorderLevel ?? 5,
      userId: user?.id,
      clientId,
    };
    if (isOnline) {
      try {
        const response = await api.post('/inventory', payload);
        if (response.data?.success) {
          const saved = response.data?.data;
          if (saved?.id != null) await putReplicaRow(saved);
          setShowAddModal(false);
          setSuccess('✅ Stock added successfully!');
          await refresh();
          return;
        }
        setError(response.data?.message || 'Failed to add stock');
        return;
      } catch (err) {
        if (err?.response) {
          setError(err.response?.data?.message || 'Failed to add stock');
          return;
        }
      }
    }
    await addInventoryToQueue(payload, { op: 'CREATE', localId });
    await putTempReplicaRow(payload, clientId);
    setShowAddModal(false);
    setSuccess('Saved offline - will sync when online.');
    await readReplica();
  };

  const handleRestock = async (data) => {
    const { inventoryItemId, quantity, soldUnit, costPrice, sellingPrice, reason } = data;
    const item = allRows.find(r => String(r.id) === String(inventoryItemId));
    const isTemp = Number(inventoryItemId) < 0 || item?.synced === 0;
    const localId = item?.client_id ? `local_${item.client_id}` : null;
    const payload = { quantity, soldUnit, costPrice, sellingPrice, reason, userId: user?.id };

    if (isOnline && !isTemp) {
      try {
        const response = await api.post(`/inventory/${inventoryItemId}/add-stock`, payload);
        if (response.data?.success) {
          const raw = response.data?.data;
          const saved = raw?.inventoryItem || raw;
          if (saved?.id != null) await putReplicaRow(saved);
          else {
            try { const r = await api.get(`/inventory/${inventoryItemId}`); if (r?.data?.data?.id != null) await putReplicaRow(r.data.data); } catch {}
          }
          setShowRestockModal(false);
          setSuccess('✅ Stock restocked successfully!');
          await refresh();
          return;
        }
        setError(response.data?.message || 'Failed to restock');
        return;
      } catch (err) {
        if (err?.response) {
          setError(err.response?.data?.message || 'Failed to restock');
          throw err;
        }
      }
    }
    await addInventoryToQueue(payload, { op: 'RESTOCK', serverId: isTemp ? null : inventoryItemId, localId });
    if (item) {
      const mult = packMultiplier(item, soldUnit);
      await patchReplicaRow(item.id, {
        quantity: (Number(item.quantity) || 0) + (Number(quantity) || 0) * mult,
        ...(costPrice != null ? { cost_price: Number(costPrice) } : {}),
        ...(sellingPrice != null ? { selling_price: Number(sellingPrice) } : {}),
      });
    }
    setShowRestockModal(false);
    setSuccess('Saved offline - will sync when online.');
    await readReplica();
  };

  const handleEditItem = async (id, data) => {
    const item = allRows.find(r => String(r.id) === String(id));
    const isTemp = Number(id) < 0 || item?.synced === 0;
    const localId = item?.client_id ? `local_${item.client_id}` : null;
    const payload = { ...data, userId: user?.id };

    if (isOnline && !isTemp) {
      try {
        const response = await api.put(`/inventory/${id}`, payload);
        if (response.data?.success) {
          const saved = response.data?.data;
          if (saved?.id != null) await putReplicaRow(saved);
          setShowEditModal(false);
          setSelectedItem(null);
          setSuccess('✅ Item updated successfully!');
          await refresh();
          return;
        }
        setError(response.data?.message || 'Failed to update item');
        return;
      } catch (err) {
        if (err?.response) {
          setError(err.response?.data?.message || 'Failed to update item');
          return;
        }
      }
    }
    await addInventoryToQueue(payload, { op: 'EDIT', serverId: isTemp ? null : id, localId });
    if (item) {
      await patchReplicaRow(item.id, {
        item_name: data.itemName ?? item.item_name,
        cost_price: Number(data.costPrice ?? item.cost_price) || 0,
        selling_price: Number(data.sellingPrice ?? item.selling_price) || 0,
        reorder_level: Number(data.reorderLevel ?? item.reorder_level) || 0,
        base_unit: data.baseUnit ?? item.base_unit,
        packs: Array.isArray(data.packs) ? parsePacks(data.packs) : item.packs,
      });
    }
    setShowEditModal(false);
    setSelectedItem(null);
    setSuccess('Saved offline - will sync when online.');
    await readReplica();
  };

  const handleAdjustStock = async (id, data) => {
    const item = allRows.find(r => String(r.id) === String(id));
    const isTemp = Number(id) < 0 || item?.synced === 0;
    const localId = item?.client_id ? `local_${item.client_id}` : null;
    const { adjustment, soldUnit, reason, adjustType, targetQty } = data;
    const isSet = adjustType === 'set' || targetQty != null;

    if (isOnline && !isTemp) {
      try {
        let adj = adjustment;
        if (isSet) {
          const freshRes = await api.get(`/inventory/${id}`);
          const fresh = freshRes?.data?.data;
          if (fresh?.quantity == null) throw new Error('SET needs fresh qty');
          adj = Number(targetQty) - Number(fresh.quantity);
        }
        const response = await api.patch(`/inventory/${id}/stock`, { adjustment: adj, soldUnit, reason, userId: user?.id });
        if (response.data?.success) {
          try { const r = await api.get(`/inventory/${id}`); if (r?.data?.data?.id != null) await putReplicaRow(r.data.data); } catch {}
          setShowAdjustModal(false);
          setSelectedItem(null);
          setSuccess('✅ Stock adjusted successfully!');
          await refresh();
          return;
        }
        setError(response.data?.message || 'Failed to adjust stock');
        return;
      } catch (err) {
        if (err?.response) {
          setError(err.response?.data?.message || 'Failed to adjust stock');
          return;
        }
      }
    }
    const payload = isSet
      ? { adjustType: 'set', targetQty: Number(targetQty), soldUnit, reason }
      : { adjustment, soldUnit, reason };
    await addInventoryToQueue(payload, { op: 'ADJUST', serverId: isTemp ? null : id, localId });
    if (item) {
      const mult = isSet ? 1 : packMultiplier(item, soldUnit);
      const nextQty = isSet
        ? (Number(targetQty) || 0)
        : (Number(item.quantity) || 0) + (Number(adjustment) || 0) * mult;
      await patchReplicaRow(item.id, { quantity: nextQty });
    }
    setShowAdjustModal(false);
    setSelectedItem(null);
    setSuccess('Saved offline - will sync when online.');
    await readReplica();
  };

  const closeDeleteModal = () => {
    setShowDeleteModal(false);
    setSelectedItem(null);
    setDeleteConfirmData(null);
    setDeletePending(null);
  };

  const performDeleteItem = async (snapshot) => {
    const id = snapshot.id;
    const item = allRows.find(r => String(r.id) === String(id)) || snapshot;
    const isTemp = Number(id) < 0 || item?.synced === 0;
    const localId = item?.client_id ? `local_${item.client_id}` : null;

    if (isOnline && !isTemp) {
      try {
        const response = await api.delete(`/inventory/${id}`, { params: { userId: user?.id } });
        if (response.data?.success) {
          await deleteReplicaRow(id);
          closeDeleteModal();
          setSuccess('✅ Item deleted successfully!');
          await refresh();
          return;
        }
        setError(response.data?.message || 'Failed to delete item');
        return;
      } catch (err) {
        if (err?.response) {
          setError(err.response?.data?.message || 'Failed to delete item');
          return;
        }
      }
    }
    await addInventoryToQueue({}, { op: 'DELETE', serverId: isTemp ? null : id, localId });
    await deleteReplicaRow(id);
    closeDeleteModal();
    setSuccess('Saved offline - will sync when online.');
    await readReplica();
  };

  const handleDeleteItem = async () => {
    if (!selectedItem || deleteSubmitting) return;
    setDeleteSubmitting(true);
    try {
      await performDeleteItem(selectedItem);
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const handleDeleteCancelSales = async () => {
    if (!selectedItem || deleteSubmitting || !deletePending?.cancellable) return;
    const snapshot = selectedItem;
    const item = allRows.find(r => String(r.id) === String(snapshot.id)) || snapshot;
    const isTemp = Number(snapshot.id) < 0 || item?.synced === 0;
    setDeleteSubmitting(true);
    try {
      await cancelPendingRecords({
        pendingSales: deletePending.pendingSales.map((q) => q.id),
        ...(isTemp
          ? { pendingInventory: deletePending.pendingInventory.map((q) => q.id) }
          : {}),
      });
      if (isTemp) {
        await deleteReplicaRow(snapshot.id);
        closeDeleteModal();
        setSuccess('✅ Item and pending sale(s) cancelled. Nothing will sync.');
        await readReplica();
        return;
      }
      await performDeleteItem(snapshot);
    } catch (err) {
      setError(err?.message || 'Failed to cancel pending sales');
    } finally {
      setDeleteSubmitting(false);
    }
  };

  const openDeleteModal = (item) => {
    setSelectedItem(item);
    setDeleteConfirmData({
      itemName: item.item_name,
      quantity: item.quantity,
      costPrice: item.cost_price,
      sellingPrice: item.selling_price,
    });
    setDeletePending(findPendingForItem(queue, item));
    setShowDeleteModal(true);
  };

  const handleClearSearch = () => {
    setSearchInput('');
    setSearchParams((prev) => {
      const sp = new URLSearchParams(prev);
      sp.delete('search');
      sp.delete('page');
      return sp;
    }, { replace: true });
  };

  if (!hasLoadedOnce) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center">
          <div className="w-12 h-12 border-4 border-primary-600 border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-4 text-gray-600 dark:text-gray-400">Loading inventory...</p>
        </div>
      </div>
    );
  }

  const displayError = error || loadError;
  const pendingBanner = (!isOnline || pendingInventoryCount > 0);
  const pendingSaleCount = deletePending?.pendingSales?.length || 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Inventory"
        subtitle="Stock on hand and valuation"
        actions={
          <div className="flex items-center space-x-2">
            <button onClick={refresh} className="p-2 text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition" title="Refresh">
              <RefreshCw className="w-5 h-5" />
            </button>
            {canEdit && (
              <>
                <button onClick={() => setShowAddModal(true)} className="flex items-center space-x-2 px-4 py-2 bg-primary-600 hover:bg-primary-700 text-white rounded-lg transition">
                  <Plus className="w-5 h-5" />
                  <span>Add New Item</span>
                </button>
                <button onClick={() => setShowRestockModal(true)} className="flex items-center space-x-2 px-4 py-2 bg-green-600 hover:bg-green-700 text-white rounded-lg transition">
                  <PackagePlus className="w-5 h-5" />
                  <span>Restock</span>
                </button>
              </>
            )}
          </div>
        }
      />

      {pendingBanner && (
        <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>
            {!isOnline ? 'Offline - showing saved inventory.' : 'Pending inventory changes waiting to sync.'}
            {pendingInventoryCount > 0 && ` (${pendingInventoryCount} pending)`}
          </span>
          {isOnline && pendingInventoryCount > 0 && (
            <button onClick={() => syncQueue()} className="px-3 py-1 text-sm font-medium bg-amber-600 hover:bg-amber-700 text-white rounded-lg">
              Sync now
            </button>
          )}
        </div>
      )}

      {displayError && (
        <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>{displayError}</span>
          <button onClick={() => setError('')} className="text-red-500 hover:text-red-700">✕</button>
        </div>
      )}
      {success && (
        <div className="bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 text-green-700 dark:text-green-400 px-4 py-3 rounded-lg flex items-center justify-between">
          <span>{success}</span>
          <button onClick={() => setSuccess('')} className="text-green-500 hover:text-green-700">✕</button>
        </div>
      )}

      {summary.low_stock_count > 0 && <LowStockAlert count={summary.low_stock_count} />}
      <InventorySummary summary={summary} />

      <div className="flex flex-col sm:flex-row gap-3">
        <div className="flex-1 flex space-x-2">
          <div className="flex-1 relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search inventory by item name..."
              className="w-full pl-9 pr-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg bg-white dark:bg-slate-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500 focus:border-transparent"
            />
          </div>
          <button onClick={handleClearSearch} className="px-4 py-2 border border-gray-300 dark:border-slate-600 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition" title="Clear search and refresh">
            <RefreshCw className="w-5 h-5" />
          </button>
        </div>
      </div>

      <div className="bg-white dark:bg-slate-800 rounded-xl shadow-sm border border-gray-200 dark:border-slate-700 overflow-hidden">
        <InventoryTable
          items={pageRows}
          onEdit={canEdit ? (item) => { setSelectedItem(item); setShowEditModal(true); } : undefined}
          onAdjust={canEdit ? (item) => { setSelectedItem(item); setShowAdjustModal(true); } : undefined}
          onDelete={canEdit ? openDeleteModal : undefined}
        />
        <Pagination pagination={pagination} onPageChange={goToPage} onLimitChange={setLimit} currentLimit={urlLimit} />
      </div>

      {canEdit && (
        <>
          <AddStockModal isOpen={showAddModal} onClose={() => setShowAddModal(false)} onSubmit={handleAddStock} />
          <RestockModal isOpen={showRestockModal} onClose={() => setShowRestockModal(false)} items={allRows} preselectedId={null} onSubmit={handleRestock} />
          <EditItemModal isOpen={showEditModal} item={selectedItem} onClose={() => { setShowEditModal(false); setSelectedItem(null); }} onSubmit={handleEditItem} />
          <AdjustStockModal isOpen={showAdjustModal} item={selectedItem} onClose={() => { setShowAdjustModal(false); setSelectedItem(null); }} onSubmit={handleAdjustStock} />
          <ConfirmModal
            isOpen={showDeleteModal}
            data={deleteConfirmData}
            title="Delete Inventory Item"
            message={`Are you sure you want to delete "${selectedItem?.item_name}"?`}
            warningText={
              pendingSaleCount > 0
                ? deletePending.cancellable
                  ? `This item has ${pendingSaleCount} pending sale${pendingSaleCount === 1 ? '' : 's'} not yet synced. Keep them and they will sync before the item is deleted, or cancel them with the item.`
                  : `This item is in ${pendingSaleCount} pending sale${pendingSaleCount === 1 ? '' : 's'} with other items, so those sales cannot be cancelled here. They will sync before the item is deleted.`
                : undefined
            }
            confirmLabel={pendingSaleCount > 0 ? 'Delete item, keep sales' : 'Delete'}
            confirmColor="red"
            submitting={deleteSubmitting}
            onConfirm={handleDeleteItem}
            secondaryLabel={
              deletePending?.cancellable
                ? `Delete item + cancel ${pendingSaleCount} pending sale${pendingSaleCount === 1 ? '' : 's'}`
                : undefined
            }
            onSecondary={deletePending?.cancellable ? handleDeleteCancelSales : undefined}
            onCancel={closeDeleteModal}
          />
        </>
      )}
    </div>
  );
};

export default Inventory;