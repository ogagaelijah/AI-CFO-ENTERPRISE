// frontend/src/db/localDB.js
// v4.0.0 — Expenses replica (offline read):
//          - db.version(4): new expenses table
//            (id, client_id, updated_at, date, deleted_at).
//            Populated by replicaRepository.pullExpenses().
//          v1/v2/v3 schemas untouched; Dexie upgrades automatically,
//          existing data kept.
// v3.0.0 — Sale void/reversal (migration 045):
//          - db.version(3): salesHistory gains lifecycle_status index
//            (VOIDED/REVERSED filtering); new pendingVoidRequests queue
//            (offline void requests, synced on reconnect).
//          - addLocalRecord branch for pendingVoidRequests
//            ({ saleId, clientId, payload }).
//          v1/v2 schemas untouched; Dexie upgrades automatically,
//          existing data kept. Non-indexed lifecycle fields
//          (void_reason, voided_at, reversed_at, ...) store as-is.
// v2.1.0 — removePendingRecords(table, ids): cancels PENDING (synced=0)
//          queue records only. Used by delete-item-with-pending-sales:
//          cancel item + its pending sales before they ever sync.
//          Synced/failed records are never removed by this helper.
// v2.0.0 — Phase M6-W: Dexie v2 schema + queue helpers mirroring mobile localDB v3.0.3.
//          - db.version(2): adds replica tables (inventory, customers, salesHistory,
//            debtors, syncMeta) + new queues (pendingInventory, pendingDebtorPayments).
//            v1 stores (pendingSales, pendingExpenses, offlineCustomers) kept intact.
//          - Tri-state synced: 0 = PENDING (retry), 1 = SYNCED (cleanup),
//            2 = FAILED (terminal — no retry, no banner, kept for audit).
//          - markAsSyncFailed now sets synced: 2 (mobile v3.0.3 stuck-banner fix).
//          - addLocalRecord branches for pendingInventory + pendingDebtorPayments.
//          - getAllRecords, removeSyncedRecords, getPendingInventoryRecordById,
//            getSyncMeta, setSyncMeta, migrateLegacyQueue (no-op on web).
//          Preserves v1.1.0: generateUUID fallback, createOfflineRecord,
//          getUnsyncedRecords, markAsSynced, db export.

import Dexie from 'dexie';

// Initialize the database
export const db = new Dexie('AICFO_OfflineDB');

// v1 schema — DO NOT edit after users have it installed.
db.version(1).stores({
  pendingSales: 'id, synced, createdAt',
  pendingExpenses: 'id, synced, createdAt',
  offlineCustomers: 'id, synced, createdAt',
});

// v2 schema — additive. Dexie upgrades v1 → v2 automatically; existing data kept.
db.version(2).stores({
  pendingSales: 'id, synced, createdAt',
  pendingExpenses: 'id, synced, createdAt',
  offlineCustomers: 'id, synced, createdAt',
  inventory: 'id, updated_at, client_id, deleted_at, synced',
  customers: 'id, updated_at, client_id, deleted_at, synced',
  salesHistory: 'id, client_id, updated_at, sale_date',
  debtors: 'id, updated_at, client_id, deleted_at, synced',
  syncMeta: 'table_name',
  pendingInventory: 'id, synced, createdAt, op, localId',
  pendingDebtorPayments: 'id, synced, createdAt, debtorId',
});

// v3 schema — sale void/reversal. Only changed/new tables declared;
// all other v2 tables carry over unchanged.
db.version(3).stores({
  salesHistory: 'id, client_id, updated_at, sale_date, lifecycle_status',
  pendingVoidRequests: 'id, synced, createdAt, saleId',
});

// v4 schema — expenses replica (offline read). Only new table declared;
// all other tables carry over unchanged.
db.version(4).stores({
  expenses: 'id, client_id, updated_at, date, deleted_at',
});

/**
 * UUID generator with fallback.
 * crypto.randomUUID() is undefined on old Android browsers and on HTTP (non-HTTPS).
 */
export const generateUUID = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

/**
 * Standardized offline record. Mirrors mobile createOfflineRecord.
 */
export const createOfflineRecord = (data) => {
  const now = new Date().toISOString();
  return {
    ...data,
    id: generateUUID(),
    createdAt: now,
    updatedAt: now,
    synced: 0,
    syncError: null,
  };
};

/**
 * Legacy migration — mobile migrates from AsyncStorage; the web has no legacy
 * storage. Exported as a no-op so OfflineContext.refreshQueue can call it
 * uniformly (parity with mobile).
 */
let legacyMigrationDone = false;
export const migrateLegacyQueue = async () => {
  if (legacyMigrationDone) return;
  legacyMigrationDone = true;
};

/**
 * Add a record to a queue table.
 * v1 tables (pendingSales, pendingExpenses, offlineCustomers) keep the generic
 * spread behavior. New tables get explicit fields for their indexed columns.
 *
 * Usage:
 *   addLocalRecord('pendingSales', saleData)
 *   addLocalRecord('pendingInventory', data, { op, localId, serverId })
 *   addLocalRecord('pendingDebtorPayments', data, { debtorId, clientId })
 *   addLocalRecord('pendingVoidRequests', data, { saleId, clientId })
 */
export const addLocalRecord = async (tableName, data, meta = {}) => {
  try {
    const record = createOfflineRecord(data);
    let toStore = record;

    if (tableName === 'pendingInventory') {
      toStore = {
        ...record,
        op: meta.op || data.op || 'CREATE',
        localId: meta.localId || data.localId || null,
        serverId: meta.serverId || data.serverId || null,
        payload: data,
      };
    } else if (tableName === 'pendingDebtorPayments') {
      toStore = {
        ...record,
        debtorId: meta.debtorId || data.debtorId || null,
        clientId: meta.clientId || data.clientId || data.client_id || null,
        payload: data,
      };
    } else if (tableName === 'pendingVoidRequests') {
      toStore = {
        ...record,
        saleId: meta.saleId || data.saleId || data.sale_id || null,
        clientId: meta.clientId || data.clientId || data.client_id || record.id,
        payload: data,
      };
    } else if (tableName === 'offlineCustomers') {
      toStore = {
        ...record,
        clientId: data.clientId || data.client_id || null,
      };
    }

    await db[tableName].add(toStore);
    console.log(`[Dexie] Saved ${tableName} locally with ID: ${toStore.id}`);
    return toStore;
  } catch (error) {
    console.error(`[Dexie] Failed to save to ${tableName}:`, error);
    throw error;
  }
};

/**
 * Normalize a stored queue record for consumers (syncService, OfflineContext).
 * Exposes `data` = the payload object and flat fields on top — mirrors mobile
 * rowToRecord so `record.data || record` and `record.op || record.data?.op`
 * behave identically.
 */
const normalizeQueueRecord = (row) => {
  if (!row) return null;
  if (row.payload && typeof row.payload === 'object') {
    return {
      ...row,
      data: row.payload,
    };
  }
  return row;
};

/**
 * Get all records from a table, ordered by createdAt ASC.
 */
export const getAllRecords = async (tableName) => {
  try {
    const rows = await db[tableName].toArray();
    const sorted = rows.sort((a, b) =>
      String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    );
    return sorted.map(normalizeQueueRecord);
  } catch (error) {
    console.error(`[Dexie] Failed to fetch all ${tableName}:`, error);
    throw error;
  }
};

/**
 * Get all PENDING (synced = 0) records from a table.
 * Failed records (synced = 2) are excluded automatically.
 */
export const getUnsyncedRecords = async (tableName) => {
  try {
    const rows = await db[tableName].where('synced').equals(0).toArray();
    const sorted = rows.sort((a, b) =>
      String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    );
    return sorted.map(normalizeQueueRecord);
  } catch (error) {
    console.error(`[Dexie] Failed to fetch unsynced ${tableName}:`, error);
    throw error;
  }
};

/**
 * Re-read a pendingInventory record by id before sync (mirror mobile).
 */
export const getPendingInventoryRecordById = async (id) => {
  try {
    const row = await db.pendingInventory.get(id);
    return normalizeQueueRecord(row);
  } catch (error) {
    console.error(`[Dexie] Failed to get pendingInventory ${id}:`, error);
    throw error;
  }
};

/**
 * Mark a record as synced (synced = 1).
 */
export const markAsSynced = async (tableName, id) => {
  try {
    await db[tableName].update(id, {
      synced: 1,
      syncError: null,
      updatedAt: new Date().toISOString(),
    });
    console.log(`[Dexie] Marked ${tableName} ${id} as synced`);
  } catch (error) {
    console.error(`[Dexie] Failed to mark ${tableName} ${id} as synced:`, error);
    throw error;
  }
};

/**
 * Mark a record as FAILED (synced = 2 — terminal).
 * Mobile v3.0.3 fix: failed records must NOT stay in the pending queue,
 * otherwise the banner never clears and sync retries them forever.
 * Record is kept for audit with syncError.
 */
export const markAsSyncFailed = async (tableName, id, errorMessage) => {
  try {
    await db[tableName].update(id, {
      synced: 2,
      syncError: errorMessage || 'Unknown sync error',
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error(`[Dexie] Failed to mark ${tableName} ${id} as failed:`, error);
    throw error;
  }
};

/**
 * Remove synced (synced = 1) records from a table. Called after each sync phase.
 */
export const removeSyncedRecords = async (tableName) => {
  try {
    await db[tableName].where('synced').equals(1).delete();
  } catch (error) {
    console.error(`[Dexie] Failed to remove synced ${tableName}:`, error);
    throw error;
  }
};

/**
 * Cancel PENDING (synced = 0) records by id. Returns count removed.
 * Safety: synced (1) and failed (2) records are never touched, even
 * if their ids are passed in. Used only for user-confirmed cancellation
 * of not-yet-synced work (delete item + its pending sales).
 */
export const removePendingRecords = async (tableName, ids = []) => {
  const wanted = [...new Set((ids || []).filter((id) => id != null))];
  if (wanted.length === 0) return 0;
  try {
    const removed = await db[tableName]
      .where('id')
      .anyOf(wanted)
      .and((row) => row.synced === 0)
      .delete();
    console.log(`[Dexie] Cancelled ${removed} pending ${tableName} record(s)`);
    return removed;
  } catch (error) {
    console.error(`[Dexie] Failed to cancel pending ${tableName}:`, error);
    throw error;
  }
};

/**
 * Sync metadata (watermarks). Mirrors mobile sqlite getSyncMeta/setSyncMeta.
 */
export const getSyncMeta = async (tableName) => {
  try {
    const row = await db.syncMeta.get(tableName);
    return row || { table_name: tableName, last_pull_at: null, last_push_at: null };
  } catch (error) {
    console.error(`[Dexie] Failed to get syncMeta ${tableName}:`, error);
    return { table_name: tableName, last_pull_at: null, last_push_at: null };
  }
};

export const setSyncMeta = async (tableName, patch = {}) => {
  try {
    const existing = await getSyncMeta(tableName);
    const last_pull_at =
      patch.last_pull_at !== undefined ? patch.last_pull_at : existing.last_pull_at;
    const last_push_at =
      patch.last_push_at !== undefined ? patch.last_push_at : existing.last_push_at;
    const next = { table_name: tableName, last_pull_at, last_push_at };
    await db.syncMeta.put(next);
    return next;
  } catch (error) {
    console.error(`[Dexie] Failed to set syncMeta ${tableName}:`, error);
    throw error;
  }
};