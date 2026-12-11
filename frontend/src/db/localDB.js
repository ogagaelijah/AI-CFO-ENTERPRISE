// frontend/src/db/localDB.js
// v1.1.0 — Adds updatedAt, randomUUID fallback, markAsSynced + getUnsynced helpers. Schema unchanged from v1.0.0.
// v1.0.0 — Initial Dexie database with UUID primary keys and sync flags for offline-first architecture.

import Dexie from 'dexie';

// Initialize the database
export const db = new Dexie('AICFO_OfflineDB');

// Define the schema
// Note: The first field is the Primary Key. We use 'id' (UUID) for all tables.
// We index 'synced' so the sync engine can instantly query unsynced records.
// DO NOT edit version(1) after users have it installed — use db.version(2) for new tables.
db.version(1).stores({
  pendingSales: 'id, synced, createdAt',
  pendingExpenses: 'id, synced, createdAt',
  offlineCustomers: 'id, synced, createdAt'
});

/**
 * UUID generator with fallback.
 * crypto.randomUUID() is undefined on old Android browsers and on HTTP (non-HTTPS).
 * Without this fallback, offline save would crash on those devices.
 */
export const generateUUID = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  // Fallback: RFC4122 v4 UUID using Math.random
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};

/**
 * Utility function to generate a standardized offline payload.
 * Ensures every offline record has a UUID, timestamps, and default sync flags.
 */
export const createOfflineRecord = (data) => {
  const now = new Date().toISOString();
  return {
    ...data,
    id: generateUUID(), // Industry-standard UUID generation with fallback
    createdAt: now,
    updatedAt: now, // Needed for conflict resolution when 2 devices edit offline
    synced: 0, // Using 0 and 1 instead of boolean for better IndexedDB indexing
    syncError: null, // Will hold error messages if the backend rejects it (e.g., oversell)
  };
};

/**
 * Utility function to add a record to a specific table safely.
 * Example usage: await addLocalRecord('pendingSales', { amount: 500, item: 'Consulting' });
 */
export const addLocalRecord = async (tableName, data) => {
  try {
    const record = createOfflineRecord(data);
    await db[tableName].add(record);
    console.log(`[Dexie] Saved ${tableName} locally with ID: ${record.id}`);
    return record;
  } catch (error) {
    console.error(`[Dexie] Failed to save to ${tableName}:`, error);
    throw error;
  }
};

/**
 * Get all unsynced records from a table.
 * This is what the sync engine will call to push to Supabase.
 * Example: const unsynced = await getUnsyncedRecords('pendingSales');
 */
export const getUnsyncedRecords = async (tableName) => {
  try {
    return await db[tableName].where('synced').equals(0).toArray();
  } catch (error) {
    console.error(`[Dexie] Failed to fetch unsynced ${tableName}:`, error);
    throw error;
  }
};

/**
 * Mark a record as synced after successful push to Supabase.
 * Keeps updatedAt in sync so conflict resolution stays accurate.
 * Example: await markAsSynced('pendingSales', recordId);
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
 * Mark a record as failed to sync, with the server error message.
 * Sync engine can retry these later without losing the error reason.
 * Example: await markAsSyncFailed('pendingSales', recordId, 'Insufficient stock');
 */
export const markAsSyncFailed = async (tableName, id, errorMessage) => {
  try {
    await db[tableName].update(id, {
      synced: 0,
      syncError: errorMessage || 'Unknown sync error',
      updatedAt: new Date().toISOString(),
    });
  } catch (error) {
    console.error(`[Dexie] Failed to mark ${tableName} ${id} as failed:`, error);
    throw error;
  }
};