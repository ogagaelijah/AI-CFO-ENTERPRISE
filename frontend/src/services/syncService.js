// frontend/src/services/syncService.js
// v2.2.0 — Expenses replica: pendingExpenses POST response upserted
//          into expenses replica; 409 duplicate upserts server row
//          from error body; pullExpenses() after push phases
//          (failure logged, never breaks sync). clientId already
//          sent via stripLocalFields (record.id) — expenseRoutes
//          v1.3.0 makes replay idempotent.
// v2.1.0 — Sale void/reversal: pendingVoidRequests phase after
//          pendingSales (sale must exist server-side before a void
//          request can reference it). syncVoidRequestRecord posts
//          /sales/:saleId/void-request { reason, clientId } — clientId
//          makes replay idempotent, 409 duplicate marks synced.
//          404 (sale gone) / 403 (role) are terminal failed, no retry.
// v2.0.1 — Phase M6-W: full web sync engine. Mirrors mobile syncService v2.1.8.
//          - Phase order (M7.1): offlineCustomers → pendingInventory (non-delete)
//            → pendingSales → pendingDebtorPayments → pendingExpenses
//            → pendingInventory (delete only).
//          - Inventory op routing, debtor payment, stripLocalFields,
//            error handling as v2.0.0.
//          - v2.0.1 fixes: rewriteLocalId handles flat pendingSales rows
//            (web addLocalRecord stores items at top level, no payload);
//            DELETE local-drop only if no pending CREATE for that localId
//            (else delete would be lost); packs string-JSON parse +
//            id-type coercion in replica delete.
//          Preserves v1.1.0: existing 3-table POST, isSyncing, 401 stop.

import api from './api';
import {
  db,
  getUnsyncedRecords,
  getPendingInventoryRecordById,
  markAsSynced,
  markAsSyncFailed,
  removeSyncedRecords,
} from '../db/localDB';
import {
  upsertDebtorIntoReplica,
  pullExpenses,
  upsertExpenseIntoReplica,
} from '../db/replicaRepository';

const SYNC_ENDPOINTS = {
  offlineCustomers: '/customers',
  pendingInventory: '/inventory',
  pendingSales: '/sales',
  pendingExpenses: '/expenses',
};

const PHASES = [
  'offlineCustomers',
  'pendingInventory_non_delete',
  'pendingSales',
  'pendingVoidRequests',
  'pendingDebtorPayments',
  'pendingExpenses',
  'pendingInventory_delete_only',
];

let isSyncing = false;

const stripLocalFields = (record) => {
  const payload = record?.data && typeof record.data === 'object' ? record.data : record;
  const cleaned = {};
  for (const [key, value] of Object.entries(payload || {})) {
    if (key === 'synced' || key === 'syncError' || key === 'id') continue;
    if (key.startsWith('_')) continue;
    if (key === 'op' || key === 'localId' || key === 'serverId') continue;
    cleaned[key] = value;
  }
  const clientId = payload?.clientId || record?.clientId || record?.id;
  return { ...cleaned, clientId };
};

const classify409 = (errorCode, message) => {
  if (errorCode === 'INSUFFICIENT_STOCK') return 'failed';
  if (/insufficient stock|out of stock/i.test(message || '')) return 'failed';
  return 'synced';
};

const getInventoryOp = (record) => {
  return (record.op || record.data?.op || 'CREATE').toUpperCase();
};

function parseJsonArray(value) {
  try {
    const v = typeof value === 'string' ? JSON.parse(value) : value;
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

// ─────────────────────────── Replica upserts ───────────────────────────
async function upsertInventoryReplica(item) {
  if (!item || item.id == null) return;
  if (item.deleted_at) {
    await db.inventory.delete(item.id);
    if (!Number.isNaN(Number(item.id))) await db.inventory.delete(Number(item.id));
    return;
  }
  await db.inventory.put({
    id: item.id,
    business_id: item.business_id ?? null,
    item_name: item.item_name ?? '',
    base_unit: item.base_unit ?? 'Piece',
    quantity: Number(item.quantity) || 0,
    cost_price: Number(item.cost_price) || 0,
    selling_price: Number(item.selling_price) || 0,
    reorder_level: Number(item.reorder_level ?? 5) || 0,
    packs: parseJsonArray(item.packs),
    client_id: item.client_id ?? item.clientId ?? null,
    updated_at: item.updated_at ?? new Date().toISOString(),
    deleted_at: null,
    synced: 1,
  });
  const cid = item.client_id ?? item.clientId ?? null;
  if (cid) {
    const rows = await db.inventory.where('client_id').equals(cid).toArray();
    for (const r of rows) {
      if (Number(r.id) < 0) await db.inventory.delete(r.id);
    }
  }
}

async function deleteInventoryReplica(serverId) {
  if (serverId == null) return;
  await db.inventory.delete(serverId);
  if (!Number.isNaN(Number(serverId))) await db.inventory.delete(Number(serverId));
  await db.inventory.delete(String(serverId));
}

// ─────────────────────────── rewriteLocalId ───────────────────────────
export async function rewriteLocalId(localId, serverId) {
  if (!localId || serverId == null) return;
  const localStr = String(localId);
  const serverNum = Number(serverId);
  const serverVal = Number.isNaN(serverNum) ? serverId : serverNum;

  const rewriteItems = (items) => {
    let changed = false;
    if (Array.isArray(items)) {
      for (const it of items) {
        if (it?.inventoryId === localStr || it?.inventory_id === localStr) {
          it.inventoryId = serverVal;
          it.inventory_id = serverVal;
          changed = true;
        }
      }
    }
    return changed;
  };

  for (const tableName of ['pendingSales', 'pendingInventory']) {
    const rows = await db[tableName].where('synced').equals(0).toArray();
    for (const row of rows) {
      const patch = {};

      // Payload shape (pendingInventory, and any payload-style sale)
      if (row.payload && typeof row.payload === 'object') {
        const data = { ...row.payload };
        let changed = false;
        if (data.inventoryId === localStr || data.inventory_id === localStr) {
          data.inventoryId = serverVal;
          data.inventory_id = serverVal;
          changed = true;
        }
        if (Array.isArray(data.items)) {
          data.items = data.items.map(it => ({ ...it }));
          if (rewriteItems(data.items)) changed = true;
        }
        if (tableName === 'pendingInventory' && (data.localId === localStr || data.local_id === localStr)) {
          data.serverId = serverVal;
          data.server_id = serverVal;
          changed = true;
        }
        if (changed) patch.payload = data;
      }

      // Flat shape (web pendingSales: items / inventoryId at top level)
      if (row.inventoryId === localStr || row.inventory_id === localStr) {
        patch.inventoryId = serverVal;
        patch.inventory_id = serverVal;
      }
      if (Array.isArray(row.items)) {
        const items = row.items.map(it => ({ ...it }));
        if (rewriteItems(items)) patch.items = items;
      }

      if (Object.keys(patch).length > 0) {
        await db[tableName].update(row.id, patch);
      }
    }

    if (tableName === 'pendingInventory') {
      const invRows = await db.pendingInventory
        .where('localId').equals(localStr)
        .and(r => r.synced === 0)
        .toArray();
      for (const r of invRows) {
        const patch = { serverId: serverVal };
        if (r.payload && typeof r.payload === 'object') {
          patch.payload = { ...r.payload, serverId: serverVal, server_id: serverVal };
        }
        await db.pendingInventory.update(r.id, patch);
      }
    }
  }
}

// ─────────────────────────── getPendingSaleBaseQty ───────────────────────────
export async function getPendingSaleBaseQty(serverId, localId) {
  try {
    const localStr = localId ? String(localId) : null;
    let replicaRow = null;
    try {
      if (serverId != null) {
        replicaRow = await db.inventory.get(Number(serverId) || serverId)
          || await db.inventory.get(String(serverId)) || null;
      }
      if (!replicaRow && localStr) {
        const cid = localStr.startsWith('local_') ? localStr.slice(6) : localStr;
        const rows = await db.inventory.where('client_id').equals(cid).toArray();
        replicaRow = rows?.[0] || null;
      }
    } catch { /* replica lookup optional */ }

    const baseUnit = replicaRow?.base_unit || 'Piece';
    const packs = parseJsonArray(replicaRow?.packs);

    const rows = await db.pendingSales.where('synced').equals(0).toArray();
    let total = 0;
    for (const r of rows) {
      const d = r.payload && typeof r.payload === 'object' ? r.payload : r;
      for (const it of (d.items || [])) {
        const ref = it?.inventoryId ?? it?.inventory_id;
        if (ref == null) continue;
        const matchesServer = serverId != null && String(ref) === String(serverId);
        const matchesLocal = localStr && String(ref) === localStr;
        if (!matchesServer && !matchesLocal) continue;
        const soldUnit = it.soldUnit || it.sold_unit || baseUnit;
        let mult = Number(it.unitMultiplier ?? it.unit_multiplier ?? it.multiplier ?? NaN);
        if (!Number.isFinite(mult) || mult <= 0) {
          if (soldUnit === baseUnit) mult = 1;
          else {
            const pack = packs.find(p => (p.pack_name || p.packName) === soldUnit);
            mult = Number(pack?.multiplier) || 1;
          }
        }
        total += (Number(it.quantity) || 0) * mult;
      }
    }
    return total;
  } catch (e) {
    console.log('[Sync] pending sale qty lookup failed, using 0:', e.message);
    return 0;
  }
}

// ─────────────────────────── syncInventoryRecord ───────────────────────────
export async function syncInventoryRecord(record) {
  const op = getInventoryOp(record);
  const payload = stripLocalFields(record);
  const serverId = record.serverId ?? record.data?.serverId ?? record.data?.server_id ?? null;
  const localId = record.localId ?? record.data?.localId ?? record.data?.local_id ?? null;

  let response;
  if (op === 'CREATE') {
    response = await api.post('/inventory', payload);
    const saved = response?.data?.data;
    if (saved?.id != null) {
      if (localId) await rewriteLocalId(localId, saved.id);
      await upsertInventoryReplica(saved);
    }
    return response;
  }
  if (op === 'EDIT') {
    if (serverId == null) throw new Error('EDIT needs serverId — CREATE must sync first');
    response = await api.put(`/inventory/${serverId}`, payload);
    const saved = response?.data?.data;
    if (saved?.id != null) await upsertInventoryReplica(saved);
    return response;
  }
  if (op === 'DELETE') {
    if (serverId == null) {
      // Only drop locally if CREATE is not still pending. Otherwise the
      // CREATE could succeed later and the delete would be lost.
      if (localId) {
        const pendingCreate = await db.pendingInventory
          .where('localId').equals(String(localId))
          .and(r => r.synced === 0 && getInventoryOp(r) === 'CREATE' && r.id !== record.id)
          .first();
        if (pendingCreate) {
          throw new Error('DELETE waiting for CREATE to sync first');
        }
      }
      return { data: { success: true, message: 'Local-only item dropped' }, _localDrop: true };
    }
    response = await api.delete(`/inventory/${serverId}`);
    await deleteInventoryReplica(serverId);
    return response;
  }
  if (op === 'ADJUST') {
    if (serverId == null) throw new Error('ADJUST needs serverId — CREATE must sync first');
    let adjustment = payload.adjustment;
    const isSet = payload.adjustType === 'set' || payload.targetQty != null;
    if (isSet) {
      const targetQty = Number(payload.targetQty);
      if (!Number.isFinite(targetQty) || targetQty < 0) throw new Error('SET needs valid targetQty');
      const freshRes = await api.get(`/inventory/${serverId}`);
      const fresh = freshRes?.data?.data;
      if (fresh == null || fresh.quantity == null) throw new Error('SET needs fresh qty — refetch failed');
      const pendingSaleBaseQty = await getPendingSaleBaseQty(serverId, localId);
      adjustment = (targetQty + pendingSaleBaseQty) - Number(fresh.quantity);
    }
    response = await api.patch(`/inventory/${serverId}/stock`, {
      adjustment,
      soldUnit: payload.soldUnit ?? payload.sold_unit ?? null,
      reason: payload.reason || '',
    });
    try {
      const refresh = await api.get(`/inventory/${serverId}`);
      const saved = refresh?.data?.data;
      if (saved?.id != null) await upsertInventoryReplica(saved);
    } catch (e) {
      console.log('[Sync] ADJUST replica refresh failed (pull will correct):', e.message);
    }
    return response;
  }
  if (op === 'RESTOCK') {
    if (serverId == null) throw new Error('RESTOCK needs serverId — CREATE must sync first');
    response = await api.post(`/inventory/${serverId}/add-stock`, {
      quantity: payload.quantity,
      soldUnit: payload.soldUnit ?? payload.sold_unit ?? null,
      costPrice: payload.costPrice ?? payload.cost_price ?? null,
      sellingPrice: payload.sellingPrice ?? payload.selling_price ?? null,
      reason: payload.reason || '',
      notes: payload.notes || '',
    });
    try {
      const raw = response?.data?.data;
      const saved = raw?.inventoryItem || raw;
      if (saved?.id != null) {
        await upsertInventoryReplica(saved);
      } else {
        const refresh = await api.get(`/inventory/${serverId}`);
        const fresh = refresh?.data?.data;
        if (fresh?.id != null) await upsertInventoryReplica(fresh);
      }
    } catch (e) {
      console.log('[Sync] RESTOCK replica refresh failed (pull will correct):', e.message);
    }
    return response;
  }
  throw new Error(`Unknown inventory op: ${op}`);
}

// ─────────────────────────── syncDebtorPaymentRecord ───────────────────────────
async function syncDebtorPaymentRecord(record) {
  const data = record?.data && typeof record.data === 'object' ? record.data : record;
  const debtorId = record.debtorId ?? data.debtorId ?? data.debtor_id ?? null;
  if (debtorId == null) throw new Error('Debtor payment needs debtorId — queue record corrupt');
  const amount = Number(data.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('Debtor payment needs amount > 0');
  const clientId = data.clientId || data.client_id || record.clientId || record.id;
  const response = await api.post(`/debtors/${debtorId}/payment`, {
    amount,
    notes: data.notes || '',
    paymentMethod: data.paymentMethod || data.payment_method || 'CASH',
    clientId,
  });
  const debtor = response?.data?.data?.debtor;
  if (debtor?.id != null) {
    try {
      await upsertDebtorIntoReplica(debtor);
    } catch (e) {
      console.log('[Sync] Debtor payment replica upsert failed (pull will correct):', e.message);
    }
  }
  return response;
}

// ─────────────────────────── syncVoidRequestRecord ───────────────────────────
async function syncVoidRequestRecord(record) {
  const data = record?.data && typeof record.data === 'object' ? record.data : record;
  const saleId = record.saleId ?? data.saleId ?? data.sale_id ?? null;
  if (saleId == null) throw new Error('Void request needs saleId — queue record corrupt');
  const reason = String(data.reason || '').trim();
  if (!reason) throw new Error('Void request needs a reason');
  const clientId = data.clientId || data.client_id || record.clientId || record.id;
  return api.post(`/sales/${saleId}/void-request`, { reason, clientId });
}

// ─────────────────────────── syncExpenseRecord (v2.2.0) ───────────────────────────
async function syncExpenseRecord(record) {
  const response = await api.post('/expenses', stripLocalFields(record));
  const saved = response?.data?.data;
  if (saved?.id != null) {
    try {
      await upsertExpenseIntoReplica(saved);
    } catch (e) {
      console.log('[Sync] Expense replica upsert failed (pull will correct):', e.message);
    }
  }
  return response;
}

// ─────────────────────────── Main: syncPendingData ───────────────────────────
export const syncPendingData = async () => {
  if (!navigator.onLine) {
    console.log('[Sync] Browser is offline. Skipping sync.');
    return;
  }
  if (isSyncing) {
    console.log('[Sync] Sync already in progress. Skipping duplicate run.');
    return;
  }
  isSyncing = true;
  console.log('[Sync] Starting sync process...');
  try {
    for (const phase of PHASES) {
      const tableName =
        phase === 'pendingInventory_non_delete' || phase === 'pendingInventory_delete_only'
          ? 'pendingInventory'
          : phase;
      const endpoint = SYNC_ENDPOINTS[tableName];
      try {
        let unsyncedRecords = await getUnsyncedRecords(tableName);
        if (unsyncedRecords.length === 0) continue;
        if (phase === 'pendingInventory_non_delete') {
          unsyncedRecords = unsyncedRecords.filter((r) => getInventoryOp(r) !== 'DELETE');
        } else if (phase === 'pendingInventory_delete_only') {
          unsyncedRecords = unsyncedRecords.filter((r) => getInventoryOp(r) === 'DELETE');
        }
        if (unsyncedRecords.length === 0) continue;
        console.log(`[Sync] Found ${unsyncedRecords.length} unsynced records for ${phase}. Syncing...`);
        for (const record of unsyncedRecords) {
          try {
            if (tableName === 'pendingInventory') {
              const fresh = await getPendingInventoryRecordById(record.id);
              const res = await syncInventoryRecord(fresh || record);
              await markAsSynced(tableName, record.id);
              if (res?._localDrop) console.log(`[Sync] Dropped local-only inventory ${record.id}`);
              else console.log(`[Sync] Synced ${tableName} record: ${record.id}`);
            } else if (tableName === 'pendingDebtorPayments') {
              await syncDebtorPaymentRecord(record);
              await markAsSynced(tableName, record.id);
              console.log(`[Sync] Synced ${tableName} record: ${record.id}`);
            } else if (tableName === 'pendingVoidRequests') {
              await syncVoidRequestRecord(record);
              await markAsSynced(tableName, record.id);
              console.log(`[Sync] Synced ${tableName} record: ${record.id}`);
            } else if (tableName === 'pendingExpenses') {
              await syncExpenseRecord(record);
              await markAsSynced(tableName, record.id);
              console.log(`[Sync] Synced ${tableName} record: ${record.id}`);
            } else {
              await api.post(endpoint, stripLocalFields(record));
              await markAsSynced(tableName, record.id);
              console.log(`[Sync] Synced ${tableName} record: ${record.id}`);
            }
          } catch (error) {
            const status = error.response?.status;
            const errorMessage = error.response?.data?.message || error.message;
            const errorCode = error.response?.data?.errorCode;
            if (status === 401) {
              console.warn('[Sync] 401 Unauthorized — stopping sync. User needs to log in again.');
              return;
            }
            if (status === 409) {
              const verdict = classify409(errorCode, errorMessage);
              if (verdict === 'failed') {
                console.warn(`[Sync] ${tableName} ${record.id} insufficient stock — marking failed.`);
                await markAsSyncFailed(tableName, record.id, errorMessage);
              } else {
                console.warn(`[Sync] ${tableName} ${record.id} duplicate on server — marking synced.`);
                // v2.2.0: expense duplicate returns existing server row.
                if (tableName === 'pendingExpenses') {
                  const existing = error.response?.data?.data;
                  if (existing?.id != null) {
                    try {
                      await upsertExpenseIntoReplica(existing);
                    } catch (e) {
                      console.log('[Sync] Expense 409 replica upsert failed (pull will correct):', e.message);
                    }
                  }
                }
                await markAsSynced(tableName, record.id);
              }
              continue;
            }
            if (status === 400) {
              console.warn(`[Sync] Validation failed for ${tableName} ${record.id}: ${errorMessage}`);
              await markAsSyncFailed(tableName, record.id, errorMessage);
            } else if (status === 403 && tableName === 'pendingVoidRequests') {
              console.warn(`[Sync] ${tableName} ${record.id} 403 — role cannot request void, marking failed.`);
              await markAsSyncFailed(tableName, record.id, errorMessage);
            } else if (status === 404 && tableName === 'pendingInventory') {
              console.warn(`[Sync] ${tableName} ${record.id} 404 — already gone, marking synced.`);
              await markAsSynced(tableName, record.id);
            } else if (status === 404 && tableName === 'pendingDebtorPayments') {
              console.warn(`[Sync] ${tableName} ${record.id} 404 — debtor gone, marking failed.`);
              await markAsSyncFailed(tableName, record.id, errorMessage);
            } else if (status === 404 && tableName === 'pendingVoidRequests') {
              console.warn(`[Sync] ${tableName} ${record.id} 404 — sale gone, marking failed.`);
              await markAsSyncFailed(tableName, record.id, errorMessage);
            } else if (status === 404 && tableName === 'pendingSales') {
              const msg = /product|inventory|not found/i.test(errorMessage || '')
                ? 'Product deleted before sale synced — sale kept locally, not sent to server'
                : errorMessage || 'Sale target not found on server';
              console.warn(`[Sync] ${tableName} ${record.id} 404 — ${msg}, marking failed.`);
              await markAsSyncFailed(tableName, record.id, msg);
            } else if (status === 404) {
              console.warn(`[Sync] ${tableName} ${record.id} 404 — marking synced.`);
              await markAsSynced(tableName, record.id);
            } else {
              console.error(`[Sync] Network error for ${tableName} ${record.id}:`, errorMessage);
            }
          }
        }
        await removeSyncedRecords(tableName);
      } catch (err) {
        console.error(`[Sync] Failed to process table ${tableName}:`, err);
      }
    }

    // v2.2.0: refresh expenses replica after push so edits/deletes
    // from other devices land. Failure never breaks sync.
    try {
      const { upserted, deleted } = await pullExpenses();
      if (upserted || deleted) {
        console.log(`[Sync] Expenses pull: ${upserted} upserted, ${deleted} deleted.`);
      }
    } catch (e) {
      console.log('[Sync] Expenses pull failed (will retry next sync):', e.message);
    }

    console.log('[Sync] Sync process finished.');
  } finally {
    isSyncing = false;
  }
};