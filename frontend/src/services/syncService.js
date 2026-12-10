// frontend/src/services/syncService.js
// v1.1.0 — Adds strip of local-only fields, stops on 401, adds isSyncing lock to prevent double-sync.
// v1.0.0 — Core sync engine. Queries local Dexie DB and pushes unsynced data to the backend.

import { getUnsyncedRecords, markAsSynced, markAsSyncFailed } from '../db/localDB';
import api from './api'; // Reusing your existing axios instance

// Configuration: Map local table names to their respective backend API endpoints
// NOTE: These endpoints are placeholders. When we build the POS, we will update this mapping.
const SYNC_ENDPOINTS = {
  pendingSales: '/sales',
  pendingExpenses: '/expenses',
  offlineCustomers: '/customers',
};

// Prevent two syncs running at the same time (e.g. 'online' event + interval firing together)
// Without this, the same offline sale could be POSTed twice.
let isSyncing = false;

/**
 * Strip local-only Dexie fields before sending to backend.
 * Backend should never receive synced / syncError — they are local sync metadata.
 */
const stripLocalFields = (record) => {
  const { synced, syncError, ...cleanRecord } = record;
  return cleanRecord;
};

/**
 * Main Sync Function
 * Iterates through all defined tables, finds unsynced records, and pushes them to the cloud.
 */
export const syncPendingData = async () => {
  // 1. Check internet connection
  if (!navigator.onLine) {
    console.log('[Sync] Browser is offline. Skipping sync.');
    return;
  }

  // 2. Prevent double-sync
  if (isSyncing) {
    console.log('[Sync] Sync already in progress. Skipping duplicate run.');
    return;
  }

  isSyncing = true;
  console.log('[Sync] Starting sync process...');

  try {
    // 3. Iterate through each table in our mapping
    for (const tableName of Object.keys(SYNC_ENDPOINTS)) {
      const endpoint = SYNC_ENDPOINTS[tableName];

      try {
        // 4. Get all unsynced records from this specific table
        const unsyncedRecords = await getUnsyncedRecords(tableName);

        if (unsyncedRecords.length === 0) {
          continue; // Move to the next table if this one is empty
        }

        console.log(`[Sync] Found ${unsyncedRecords.length} unsynced records for ${tableName}. Syncing...`);

        // 5. Loop through the records and push them one by one
        for (const record of unsyncedRecords) {
          try {
            // We use POST here, but the backend will use the UUID to Upsert.
            // Strip local-only fields so backend only gets real business data.
            await api.post(endpoint, stripLocalFields(record));

            // If backend returns 200/201, mark as synced locally
            await markAsSynced(tableName, record.id);
            console.log(`[Sync] Successfully synced ${tableName} record: ${record.id}`);

          } catch (error) {
            // Handle specific server rejections (e.g., 409 Conflict for Out-of-Stock)
            const status = error.response?.status;
            const errorMessage = error.response?.data?.message || error.message;

            if (status === 401) {
              // Token expired / invalid. api.js already cleared token + triggered logout.
              // Stop the ENTIRE sync — don't keep looping, user is being logged out.
              console.warn('[Sync] 401 Unauthorized — stopping sync. User will need to log in again.');
              return;
            }

            if (status === 409 || status === 400) {
              // The backend rejected it (e.g., "Item out of stock").
              // We mark it as failed with the reason, so the user can review it later.
              console.warn(`[Sync] Conflict detected for ${tableName} ${record.id}: ${errorMessage}`);
              await markAsSyncFailed(tableName, record.id, errorMessage);
            } else {
              // Network error (e.g., Wi-Fi dropped mid-sync).
              // We leave it as synced: 0 so it tries again next time.
              console.error(`[Sync] Network error for ${tableName} ${record.id}:`, errorMessage);
            }
          }
        }
      } catch (err) {
        console.error(`[Sync] Failed to process table ${tableName}:`, err);
      }
    }

    console.log('[Sync] Sync process finished.');
  } finally {
    // Always release the lock, even if something threw
    isSyncing = false;
  }
};