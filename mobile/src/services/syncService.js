// mobile/src/services/syncService.js
// v2.1.7 — M7: pending_debtor_payments queue sync.
//          - Push order: customers → inventory → sales → debtors (payments) → expenses.
//            Debtor must come after sales: a debtor may be created by an offline sale,
//            so sale → debtor → payment must sync in that sequence.
//          - syncDebtorPaymentRecord: dynamic endpoint POST /debtors/:id/payment
//            (NOT generic api.post) with { amount, notes, paymentMethod, clientId }.
//            On success upserts data.debtor into the replica. 200 isDuplicate →
//            mark synced (server deduped, no double balance change).
//          - Debtor-payment errors: 409 → classify409 (duplicate → synced),
//            400 → failed, 404 (debtor gone) → failed, 401 → stop sync.
//          Preserves v2.1.6: offline DELETE after CREATE (unconditional server_id
//          rewrite), SET + pending-sale exact via fresh GET + pending sale base qty,
//          ADJUST/RESTOCK replica upsert, re-read before sync, op routing,
//          temp-row delete, stripLocalFields, 401/409/400/404 handling, isSyncing lock.

import api from './api';
import {
  getUnsyncedRecords,
  getPendingInventoryRecordById,
  markAsSynced,
  markAsSyncFailed,
  removeSyncedRecords,
} from '../db/localDB';
import { getDb } from '../db/sqlite';
import { upsertDebtorIntoReplica } from '../db/replicaRepository';

const SYNC_ENDPOINTS = {
  pending_customers: '/customers',
  pending_inventory: '/inventory',
  pending_sales:     '/sales',
  pending_expenses:  '/expenses',
};

// ★ M7: explicit push order — debtors (payments) AFTER sales, BEFORE expenses.
// Object.keys() order is not a contract; this list is.
const PUSH_ORDER = [
  'pending_customers',
  'pending_inventory',
  'pending_sales',
  'pending_debtor_payments',
  'pending_expenses',
];

let isSyncing = false;

const stripLocalFields = (record) => {
  const payload = record.data && typeof record.data === 'object' ? record.data : record;
  const cleaned = {};
  for (const [key, value] of Object.entries(payload)) {
    if (key === 'synced' || key === 'syncError' || key === 'id') continue;
    if (key.startsWith('_')) continue;
    if (key === 'op' || key === 'localId' || key === 'serverId') continue;
    cleaned[key] = value;
  }
  const clientId = payload.clientId || record.clientId || record.id;
  return { ...cleaned, clientId };
};

const classify409 = (errorCode, message) => {
  if (errorCode === 'INSUFFICIENT_STOCK') return 'failed';
  if (/insufficient stock|out of stock/i.test(message || '')) return 'failed';
  return 'synced';
};

async function upsertInventoryReplica(item) {
  if (!item || item.id == null) return;
  const db = await getDb();
  if (item.deleted_at) {
    await db.runAsync('DELETE FROM inventory WHERE id = ?', [item.id]);
    return;
  }
  await db.runAsync(
    `INSERT INTO inventory
       (id, business_id, item_name, base_unit, quantity, cost_price,
        selling_price, reorder_level, packs, client_id, updated_at, deleted_at, synced)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 1)
     ON CONFLICT(id) DO UPDATE SET
       business_id = excluded.business_id,
       item_name = excluded.item_name,
       base_unit = excluded.base_unit,
       quantity = excluded.quantity,
       cost_price = excluded.cost_price,
       selling_price = excluded.selling_price,
       reorder_level = excluded.reorder_level,
       packs = excluded.packs,
       client_id = excluded.client_id,
       updated_at = excluded.updated_at,
       deleted_at = NULL,
       synced = 1`,
    [
      item.id,
      item.business_id ?? null,
      item.item_name ?? '',
      item.base_unit ?? 'Piece',
      Number(item.quantity) || 0,
      Number(item.cost_price) || 0,
      Number(item.selling_price) || 0,
      Number(item.reorder_level ?? 5) || 0,
      JSON.stringify(item.packs || []),
      item.client_id ?? item.clientId ?? null,
      item.updated_at ?? new Date().toISOString(),
    ]
  );
  const cid = item.client_id ?? item.clientId ?? null;
  if (cid) {
    await db.runAsync('DELETE FROM inventory WHERE id < 0 AND client_id = ?', [cid]);
  }
}

async function deleteInventoryReplica(serverId) {
  if (serverId == null) return;
  const db = await getDb();
  await db.runAsync('DELETE FROM inventory WHERE id = ?', [serverId]);
}

export async function rewriteLocalId(localId, serverId) {
  if (!localId || serverId == null) return;
  const db = await getDb();
  const localStr = String(localId);
  const serverNum = Number(serverId);

  for (const table of ['pending_sales', 'pending_inventory']) {
    const rows = await db.getAllAsync(
      `SELECT id, payload FROM ${table} WHERE synced = 0`
    );
    for (const row of rows) {
      let data;
      try { data = JSON.parse(row.payload || '{}'); } catch { continue; }
      let changed = false;

      if (data.inventoryId === localStr || data.inventory_id === localStr) {
        data.inventoryId = serverNum;
        data.inventory_id = serverNum;
        changed = true;
      }
      if (Array.isArray(data.items)) {
        for (const it of data.items) {
          if (it?.inventoryId === localStr || it?.inventory_id === localStr) {
            it.inventoryId = serverNum;
            it.inventory_id = serverNum;
            changed = true;
          }
        }
      }
      if (table === 'pending_inventory' && (data.localId === localStr || data.local_id === localStr)) {
        data.serverId = serverNum;
        data.server_id = serverNum;
        changed = true;
      }

      if (changed) {
        await db.runAsync(
          `UPDATE ${table} SET payload = ? WHERE id = ?`,
          [JSON.stringify(data), row.id]
        );
      }
    }

    // ★ v2.1.6 FIX: unconditionally set server_id column for ALL queued pending_inventory
    // rows with this local_id — covers DELETE/EDIT/ADJUST rows whose payload is {}
    // (localId lives in the column, not the body — changed=false so the per-row block
    // above skipped them → server_id stayed null → DELETE hit _localDrop → item came back).
    if (table === 'pending_inventory') {
      await db.runAsync(
        `UPDATE pending_inventory SET server_id = ? WHERE local_id = ? AND synced = 0`,
        [serverNum, localStr]
      );
    }
  }
}

async function getPendingSaleBaseQty(serverId, localId) {
  try {
    const db = await getDb();
    const localStr = localId ? String(localId) : null;

    let replicaRow = null;
    try {
      if (serverId != null) {
        const rows = await db.getAllAsync('SELECT base_unit, packs FROM inventory WHERE id = ? LIMIT 1', [serverId]);
        replicaRow = rows?.[0] || null;
      }
      if (!replicaRow && localStr) {
        const cid = localStr.startsWith('local_') ? localStr.slice(6) : localStr;
        const rows = await db.getAllAsync('SELECT base_unit, packs FROM inventory WHERE client_id = ? LIMIT 1', [cid]);
        replicaRow = rows?.[0] || null;
      }
    } catch { /* replica lookup optional */ }

    const baseUnit = replicaRow?.base_unit || 'Piece';
    let packs = [];
    try { packs = JSON.parse(replicaRow?.packs || '[]'); } catch { packs = []; }
    if (!Array.isArray(packs)) packs = [];

    const rows = await db.getAllAsync(`SELECT payload FROM pending_sales WHERE synced = 0`);
    let total = 0;
    for (const r of rows) {
      let d;
      try { d = JSON.parse(r.payload || '{}'); } catch { continue; }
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

async function syncInventoryRecord(record) {
  const op = (record.op || record.data?.op || 'CREATE').toUpperCase();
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

// ★ M7: debtor payment sync — dynamic endpoint, NOT generic api.post.
// debtorId comes from the queue column (record.debtorId) or the payload.
// clientId is the idempotency key — same value the offline queue created.
async function syncDebtorPaymentRecord(record) {
  const data = record.data && typeof record.data === 'object' ? record.data : record;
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

  // Server returns { data: { debtor, payment, remainingBalance }, isDuplicate? }.
  // Upsert the debtor so the replica balance is correct without waiting for a pull.
  // isDuplicate (200) is still a success — caller marks synced.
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

export const syncPendingData = async () => {
  if (isSyncing) {
    console.log('[Sync] Sync already in progress. Skipping duplicate run.');
    return;
  }

  isSyncing = true;
  console.log('[Sync] Starting sync process...');

  try {
    for (const tableName of PUSH_ORDER) {
      const endpoint = SYNC_ENDPOINTS[tableName];

      try {
        const unsyncedRecords = await getUnsyncedRecords(tableName);
        if (unsyncedRecords.length === 0) continue;

        console.log(`[Sync] Found ${unsyncedRecords.length} unsynced records for ${tableName}. Syncing...`);

        for (const record of unsyncedRecords) {
          try {
            if (tableName === 'pending_inventory') {
              const fresh = await getPendingInventoryRecordById(record.id);
              const res = await syncInventoryRecord(fresh || record);
              await markAsSynced(tableName, record.id);
              if (res?._localDrop) console.log(`[Sync] Dropped local-only inventory ${record.id}`);
              else console.log(`[Sync] Synced ${tableName} record: ${record.id}`);
            } else if (tableName === 'pending_debtor_payments') {
              await syncDebtorPaymentRecord(record);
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
                console.warn(`[Sync] ${tableName} ${record.id} insufficient stock — keeping in queue.`);
                await markAsSyncFailed(tableName, record.id, errorMessage);
              } else {
                console.warn(`[Sync] ${tableName} ${record.id} duplicate on server — marking synced.`);
                await markAsSynced(tableName, record.id);
              }
              continue;
            }

            if (status === 400) {
              console.warn(`[Sync] Validation failed for ${tableName} ${record.id}: ${errorMessage}`);
              await markAsSyncFailed(tableName, record.id, errorMessage);
            } else if (status === 404 && tableName === 'pending_inventory') {
              console.warn(`[Sync] ${tableName} ${record.id} 404 — already gone on server, marking synced.`);
              await markAsSynced(tableName, record.id);
            } else if (status === 404 && tableName === 'pending_debtor_payments') {
              console.warn(`[Sync] ${tableName} ${record.id} 404 — debtor gone on server, marking failed.`);
              await markAsSyncFailed(tableName, record.id, errorMessage);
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

    console.log('[Sync] Sync process finished.');
  } finally {
    isSyncing = false;
  }
};