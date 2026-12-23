// mobile/src/db/sqlite.js
// v2.0.0 — M7: schema v2 — adds debtors replica + pending_debtor_payments queue.
//          - SCHEMA_VERSION = 2.
//          - migrate(): if current < 2 → CREATE debtors + pending_debtor_payments + indexes.
//          - Preserves v1.0.1: SCHEMA_VERSION guard, all existing tables, getSyncMeta,
//            setSyncMeta, generateUUID, WAL + foreign_keys.

import * as SQLite from 'expo-sqlite';

const DB_NAME = 'aicfo_offline.db';

let _db = null;
let _initPromise = null;

export const getDb = async () => {
  if (_db) return _db;
  if (_initPromise) return _initPromise;

  _initPromise = (async () => {
    const db = await SQLite.openDatabaseAsync(DB_NAME);
    await db.execAsync('PRAGMA journal_mode = WAL;');
    await db.execAsync('PRAGMA foreign_keys = ON;');
    await migrate(db);
    _db = db;
    return db;
  })();

  return _initPromise;
};

// ---------------------------------------------------------------------------
// Schema + migrations. Bump SCHEMA_VERSION when adding tables/columns.
// ---------------------------------------------------------------------------
const SCHEMA_VERSION = 2;

async function migrate(db) {
  const row = await db.getFirstAsync('PRAGMA user_version');
  const current = row?.user_version || 0;

  if (current < 1) {
    await db.execAsync(`
      -- ============ REPLICA ============
      CREATE TABLE IF NOT EXISTS inventory (
        id INTEGER PRIMARY KEY,
        business_id INTEGER,
        item_name TEXT,
        base_unit TEXT DEFAULT 'Piece',
        quantity REAL DEFAULT 0,
        cost_price REAL DEFAULT 0,
        selling_price REAL DEFAULT 0,
        reorder_level REAL DEFAULT 5,
        packs TEXT,
        client_id TEXT,
        updated_at TEXT,
        deleted_at TEXT,
        synced INTEGER DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_inventory_updated_at ON inventory(updated_at);
      CREATE INDEX IF NOT EXISTS idx_inventory_client_id ON inventory(client_id);

      CREATE TABLE IF NOT EXISTS customers (
        id INTEGER PRIMARY KEY,
        business_id INTEGER,
        name TEXT,
        phone TEXT,
        email TEXT,
        address TEXT,
        type TEXT DEFAULT 'CUSTOMER',
        notes TEXT,
        metadata TEXT,
        client_id TEXT,
        updated_at TEXT,
        deleted_at TEXT,
        synced INTEGER DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_customers_updated_at ON customers(updated_at);
      CREATE INDEX IF NOT EXISTS idx_customers_client_id ON customers(client_id);

      CREATE TABLE IF NOT EXISTS sales_history (
        id INTEGER PRIMARY KEY,
        client_id TEXT,
        business_id INTEGER,
        customer_name TEXT,
        customer_id INTEGER,
        customer_type TEXT,
        item_name TEXT,
        items TEXT,
        quantity REAL DEFAULT 0,
        unit_price REAL DEFAULT 0,
        total_price REAL DEFAULT 0,
        unit_cost REAL DEFAULT 0,
        cogs REAL DEFAULT 0,
        gross_profit REAL DEFAULT 0,
        margin_percentage REAL DEFAULT 0,
        amount_paid REAL DEFAULT 0,
        balance_remaining REAL DEFAULT 0,
        payment_status TEXT DEFAULT 'UNPAID',
        sale_date TEXT,
        invoice_no TEXT,
        notes TEXT,
        base_qty REAL DEFAULT 0,
        sold_unit TEXT DEFAULT 'Piece',
        unit_multiplier REAL DEFAULT 1,
        updated_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sales_updated_at ON sales_history(updated_at);
      CREATE INDEX IF NOT EXISTS idx_sales_client_id ON sales_history(client_id);

      -- ============ QUEUES ============
      CREATE TABLE IF NOT EXISTS pending_sales (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at TEXT,
        synced INTEGER DEFAULT 0,
        sync_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pending_sales_synced ON pending_sales(synced);

      CREATE TABLE IF NOT EXISTS pending_inventory (
        id TEXT PRIMARY KEY,
        op TEXT NOT NULL,
        local_id TEXT,
        server_id INTEGER,
        payload TEXT NOT NULL,
        created_at TEXT,
        synced INTEGER DEFAULT 0,
        sync_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pending_inventory_synced ON pending_inventory(synced);

      CREATE TABLE IF NOT EXISTS pending_customers (
        id TEXT PRIMARY KEY,
        client_id TEXT,
        payload TEXT NOT NULL,
        created_at TEXT,
        synced INTEGER DEFAULT 0,
        sync_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pending_customers_synced ON pending_customers(synced);

      CREATE TABLE IF NOT EXISTS pending_expenses (
        id TEXT PRIMARY KEY,
        payload TEXT NOT NULL,
        created_at TEXT,
        synced INTEGER DEFAULT 0,
        sync_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pending_expenses_synced ON pending_expenses(synced);

      -- ============ META ============
      CREATE TABLE IF NOT EXISTS sync_meta (
        table_name TEXT PRIMARY KEY,
        last_pull_at TEXT,
        last_push_at TEXT
      );
    `);
  }

  // ★ M7: schema v2 — debtors replica + pending_debtor_payments queue
  if (current < 2) {
    await db.execAsync(`
      -- ============ DEBTORS REPLICA ============
      CREATE TABLE IF NOT EXISTS debtors (
        id INTEGER PRIMARY KEY,
        business_id INTEGER,
        customer_name TEXT,
        customer_id INTEGER,
        customer_type TEXT DEFAULT 'CUSTOMER',
        total_owed REAL DEFAULT 0,
        amount_paid REAL DEFAULT 0,
        balance_remaining REAL DEFAULT 0,
        status TEXT DEFAULT 'ACTIVE',
        due_date TEXT,
        last_payment_date TEXT,
        reference_type TEXT,
        reference_id INTEGER,
        notes TEXT,
        client_id TEXT,
        updated_at TEXT,
        deleted_at TEXT,
        synced INTEGER DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_debtors_updated_at ON debtors(updated_at);
      CREATE INDEX IF NOT EXISTS idx_debtors_client_id ON debtors(client_id);

      -- ============ DEBTOR PAYMENT QUEUE ============
      CREATE TABLE IF NOT EXISTS pending_debtor_payments (
        id TEXT PRIMARY KEY,
        debtor_id INTEGER,
        client_id TEXT,
        payload TEXT NOT NULL,
        created_at TEXT,
        synced INTEGER DEFAULT 0,
        sync_error TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_pending_debtor_payments_synced ON pending_debtor_payments(synced);
    `);
  }

  if (current < SCHEMA_VERSION) {
    await db.execAsync(`PRAGMA user_version = ${SCHEMA_VERSION};`);
  }
}

// ---------------------------------------------------------------------------
// Small helpers used across the app
// ---------------------------------------------------------------------------
export const getSyncMeta = async (tableName) => {
  const db = await getDb();
  const row = await db.getFirstAsync(
    'SELECT table_name, last_pull_at, last_push_at FROM sync_meta WHERE table_name = ?',
    [tableName]
  );
  return row || { table_name: tableName, last_pull_at: null, last_push_at: null };
};

export const setSyncMeta = async (tableName, patch = {}) => {
  const db = await getDb();
  const existing = await getSyncMeta(tableName);
  const last_pull_at = patch.last_pull_at !== undefined ? patch.last_pull_at : existing.last_pull_at;
  const last_push_at = patch.last_push_at !== undefined ? patch.last_push_at : existing.last_push_at;
  await db.runAsync(
    `INSERT INTO sync_meta (table_name, last_pull_at, last_push_at)
     VALUES (?, ?, ?)
     ON CONFLICT(table_name) DO UPDATE SET
       last_pull_at = excluded.last_pull_at,
       last_push_at = excluded.last_push_at`,
    [tableName, last_pull_at, last_push_at]
  );
  return { table_name: tableName, last_pull_at, last_push_at };
};

export const generateUUID = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};