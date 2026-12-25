// mobile/src/db/localDB.js
// v3.1.0 — removePendingRecords(table, ids): cancels PENDING (synced=0)
//          queue records only. Mirrors web localDB v2.1.0. Used by
//          delete item + pending sales. Synced/failed never removed.
// v3.0.3 — M7.2: REAL FAILED STATE — fixes stuck banner.
//          - markAsSyncFailed: synced = 2 (FAILED), NOT 0.
//            BEFORE: failed stayed synced=0 → refreshQueue kept showing it
//            in the banner, and sync kept retrying it forever silently.
//            AFTER: 0 = PENDING (retry), 1 = SYNCED (deleted by cleanup),
//            2 = FAILED (terminal — no retry, no banner, kept for audit).
//          - getUnsyncedRecords already WHERE synced = 0 → failed auto-excluded.
//          - OfflineContext refreshQueue already filters synced === 0 →
//            failed auto-drops out of banner.
//          Preserves v3.0.2: pending_debtor_payments queue support.
//          Preserves v3.0.1: sqlite queue layer, pending_inventory columns,
//          getPendingInventoryRecordById, legacy migration, markAsSynced,
//          removeSyncedRecords.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { getDb, generateUUID } from './sqlite';

const VALID_TABLES = ['pending_sales', 'pending_expenses', 'pending_customers', 'pending_inventory', 'pending_debtor_payments'];

const assertTable = (table) => {
  if (!VALID_TABLES.includes(table)) throw new Error(`Unknown offline table: ${table}`);
  return table;
};

const rowToRecord = (row) => {
  if (!row) return null;
  let data = null;
  try { data = row.payload ? JSON.parse(row.payload) : null; } catch { data = null; }
  const flat = (data && typeof data === 'object') ? data : {};
  return {
    ...flat,
    id: row.id,
    data,
    clientId: row.client_id || flat.clientId || undefined,
    createdAt: row.created_at,
    synced: Number(row.synced) || 0,
    syncError: row.sync_error || null,
    ...(row.op !== undefined ? { op: row.op, localId: row.local_id, serverId: row.server_id } : {}),
    ...(row.debtor_id !== undefined ? { debtorId: row.debtor_id } : {}),
  };
};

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

let legacyMigrationDone = false;
export const migrateLegacyQueue = async () => {
  if (legacyMigrationDone) return;
  try {
    const db = await getDb();
    const legacyKeys = {
      '@offline_pendingSales': 'pending_sales',
      '@offline_pendingExpenses': 'pending_expenses',
      '@offline_offlineCustomers': 'pending_customers',
      '@offline_sales_queue': 'pending_sales',
    };
    for (const [storageKey, sqliteTable] of Object.entries(legacyKeys)) {
      const raw = await AsyncStorage.getItem(storageKey);
      if (!raw) continue;
      let records = [];
      try { records = JSON.parse(raw); } catch { records = []; }
      if (!Array.isArray(records) || records.length === 0) {
        await AsyncStorage.removeItem(storageKey);
        continue;
      }
      for (const rec of records) {
        const id = rec.id || rec.offlineId || generateUUID();
        const createdAt = rec.createdAt || new Date().toISOString();
        const synced = Number(rec.synced) === 1 ? 1 : 0;
        const syncError = rec.syncError || null;
        if (sqliteTable === 'pending_customers') {
          await db.runAsync(
            `INSERT OR IGNORE INTO pending_customers (id, client_id, payload, created_at, synced, sync_error)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [id, rec.clientId || rec.client_id || null, JSON.stringify(rec), createdAt, synced, syncError]
          );
        } else {
          await db.runAsync(
            `INSERT OR IGNORE INTO ${sqliteTable} (id, payload, created_at, synced, sync_error)
             VALUES (?, ?, ?, ?, ?)`,
            [id, JSON.stringify(rec), createdAt, synced, syncError]
          );
        }
      }
      await AsyncStorage.removeItem(storageKey);
      console.log(`[localDB] Migrated ${records.length} legacy record(s) → ${sqliteTable}`);
    }
    legacyMigrationDone = true;
  } catch (e) {
    console.error('[localDB] legacy migration failed:', e.message);
  }
};

export const addLocalRecord = async (tableName, data, meta = {}) => {
  await migrateLegacyQueue();
  const db = await getDb();
  const table = assertTable(tableName);
  const record = createOfflineRecord(data);

  if (table === 'pending_inventory') {
    await db.runAsync(
      `INSERT INTO pending_inventory (id, op, local_id, server_id, payload, created_at, synced, sync_error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        meta.op || data.op || 'CREATE',
        meta.localId || data.localId || null,
        meta.serverId || data.serverId || null,
        JSON.stringify(data),
        record.createdAt,
        0,
        null,
      ]
    );
  } else if (table === 'pending_customers') {
    await db.runAsync(
      `INSERT INTO pending_customers (id, client_id, payload, created_at, synced, sync_error)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [record.id, data.clientId || data.client_id || null, JSON.stringify(data), record.createdAt, 0, null]
    );
  } else if (table === 'pending_debtor_payments') {
    await db.runAsync(
      `INSERT INTO pending_debtor_payments (id, debtor_id, client_id, payload, created_at, synced, sync_error)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        record.id,
        meta.debtorId || data.debtorId || null,
        meta.clientId || data.clientId || data.client_id || null,
        JSON.stringify(data),
        record.createdAt,
        0,
        null,
      ]
    );
  } else {
    await db.runAsync(
      `INSERT INTO ${table} (id, payload, created_at, synced, sync_error)
       VALUES (?, ?, ?, ?, ?)`,
      [record.id, JSON.stringify(data), record.createdAt, 0, null]
    );
  }
  return record;
};

export const getAllRecords = async (tableName) => {
  await migrateLegacyQueue();
  const db = await getDb();
  const table = assertTable(tableName);
  const rows = await db.getAllAsync(`SELECT * FROM ${table} ORDER BY created_at ASC`);
  return rows.map(rowToRecord);
};

export const getUnsyncedRecords = async (tableName) => {
  await migrateLegacyQueue();
  const db = await getDb();
  const table = assertTable(tableName);
  const rows = await db.getAllAsync(
    `SELECT * FROM ${table} WHERE synced = 0 ORDER BY created_at ASC`
  );
  return rows.map(rowToRecord);
};

export const getPendingInventoryRecordById = async (id) => {
  const db = await getDb();
  const row = await db.getFirstAsync(
    'SELECT * FROM pending_inventory WHERE id = ?',
    [id]
  );
  if (!row) return null;
  return rowToRecord(row);
};

export const markAsSynced = async (tableName, id) => {
  const db = await getDb();
  const table = assertTable(tableName);
  await db.runAsync(`UPDATE ${table} SET synced = 1, sync_error = NULL WHERE id = ?`, [id]);
};

// ★ M7.2 — THE ONLY FUNCTIONAL CHANGE IN THIS FILE.
// BEFORE: SET synced = 0 → failed record stayed in pending queue forever,
// banner never cleared, sync retried it silently every 30s.
// AFTER: SET synced = 2 → FAILED is terminal. No retry, no banner.
// Record is NOT deleted — it stays in DB with sync_error for audit,
// and the sale itself stays in local sales history.
export const markAsSyncFailed = async (tableName, id, errorMessage) => {
  const db = await getDb();
  const table = assertTable(tableName);
  await db.runAsync(
    `UPDATE ${table} SET synced = 2, sync_error = ? WHERE id = ?`,
    [errorMessage || 'Unknown sync error', id]
  );
};

export const removeSyncedRecords = async (tableName) => {
  const db = await getDb();
  const table = assertTable(tableName);
  await db.runAsync(`DELETE FROM ${table} WHERE synced = 1`);
};

/**
 * Cancel PENDING (synced = 0) records by id. Returns count removed.
 * Synced (1) and failed (2) records are never touched.
 * Mirrors web localDB removePendingRecords.
 */
export const removePendingRecords = async (tableName, ids = []) => {
  const wanted = [...new Set((ids || []).filter((id) => id != null))];
  if (wanted.length === 0) return 0;
  const db = await getDb();
  const table = assertTable(tableName);
  const placeholders = wanted.map(() => '?').join(', ');
  const result = await db.runAsync(
    `DELETE FROM ${table} WHERE synced = 0 AND id IN (${placeholders})`,
    wanted
  );
  const removed = result?.changes ?? 0;
  console.log(`[localDB] Cancelled ${removed} pending ${table} record(s)`);
  return removed;
};

export { generateUUID };