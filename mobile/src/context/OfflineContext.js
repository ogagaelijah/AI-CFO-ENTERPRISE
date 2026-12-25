// mobile/src/context/OfflineContext.js
// v4.2.0 — cancelPendingRecords({ table: [ids] }): cancels PENDING
//          queue records (synced=0 only, enforced in localDB) and
//          refreshes queue. Mirrors web OfflineContext v1.1.0.
//          For delete item + pending sales flow.
// v4.1.2 — M7: pending_debtor_payments queue + pullDebtors.
//          - PENDING_TABLES += 'pending_debtor_payments' (queue aggregate / banner / retry).
//          - addDebtorPaymentToQueue(data, meta) — like addSaleToQueue, for offline
//            debtor payments (debtorId + clientId in data or meta).
//          - pullAllReplicas += pullDebtors() LAST (customers → inventory → sales →
//            debtors — debtors may be created by a sale, so pull sales first).
//          Preserves v4.1.1: aggregate queue across all pending tables,
//          addSaleToQueue / addInventoryToQueue / addCustomerToQueue, NetInfo,
//          800ms reconnect, 30s retry, foreground sync, single-flight lock,
//          syncQueue push-then-pull.

import React, { createContext, useState, useContext, useEffect, useCallback, useRef } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { addLocalRecord, getAllRecords, migrateLegacyQueue, removePendingRecords } from '../db/localDB';
import { syncPendingData } from '../services/syncService';
import { pullInventory, pullCustomers, pullSales, pullDebtors } from '../db/replicaRepository';

const OfflineContext = createContext({});

const RETRY_INTERVAL_MS = 30000;
const RECONNECT_DELAY_MS = 800;
const PENDING_TABLES = ['pending_sales', 'pending_inventory', 'pending_customers', 'pending_expenses', 'pending_debtor_payments'];

// Pull all replica tables — order matters: customers → inventory → sales → debtors
// (sales reference customers and inventory; debtors may be created by a sale, so
//  pull sales before debtors so the debtor list is complete when it renders).
const pullAllReplicas = async () => {
  try { await pullCustomers(); } catch (e) { console.error('[Offline] pullCustomers failed:', e.message); }
  try { await pullInventory(); } catch (e) { console.error('[Offline] pullInventory failed:', e.message); }
  try { await pullSales(); } catch (e) { console.error('[Offline] pullSales failed:', e.message); }
  try { await pullDebtors(); } catch (e) { console.error('[Offline] pullDebtors failed:', e.message); }
};

export const OfflineProvider = ({ children }) => {
  const [isOnline, setIsOnline] = useState(true);
  const [queue, setQueue] = useState([]);

  const prevOnlineRef = useRef(true);
  const isOnlineRef = useRef(true);
  const queueRef = useRef([]);
  const syncTimeoutRef = useRef(null);
  const appStateRef = useRef(AppState.currentState);
  const syncInFlightRef = useRef(false);

  const setOnlineBoth = (online) => {
    prevOnlineRef.current = online;
    isOnlineRef.current = online;
    setIsOnline(online);
  };

  const refreshQueue = useCallback(async () => {
    try {
      await migrateLegacyQueue();
      const all = [];
      for (const table of PENDING_TABLES) {
        try {
          const rows = await getAllRecords(table);
          for (const r of rows) {
            if (Number(r.synced) === 0) all.push({ ...r, _table: table });
          }
        } catch (e) {
          console.error(`[Offline] refreshQueue ${table} failed:`, e.message);
        }
      }
      all.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
      queueRef.current = all;
      setQueue(all);
      return all;
    } catch (e) {
      console.error('[Offline] refreshQueue failed:', e.message);
      return [];
    }
  }, []);

  useEffect(() => {
    refreshQueue();
  }, [refreshQueue]);

  const addSaleToQueue = async (saleData) => {
    const record = await addLocalRecord('pending_sales', saleData);
    await refreshQueue();
    return record;
  };

  const addInventoryToQueue = async (data, meta = {}) => {
    const record = await addLocalRecord('pending_inventory', data, meta);
    await refreshQueue();
    return record;
  };

  const addCustomerToQueue = async (data) => {
    const record = await addLocalRecord('pending_customers', data);
    await refreshQueue();
    return record;
  };

  // ★ M7: queue an offline debtor payment. data = { debtorId, amount, notes,
  // paymentMethod, clientId }. meta may also carry debtorId / clientId —
  // localDB falls back to data when meta is empty, so either shape works.
  const addDebtorPaymentToQueue = async (data, meta = {}) => {
    const record = await addLocalRecord('pending_debtor_payments', data, meta);
    await refreshQueue();
    return record;
  };

  /**
   * Cancel not-yet-synced queue records.
   * Usage: cancelPendingRecords({ pending_sales: [id1],
   *                               pending_inventory: [id2] })
   * localDB enforces synced=0. Returns total removed.
   */
  const cancelPendingRecords = useCallback(async (byTable = {}) => {
    let removed = 0;
    for (const [table, ids] of Object.entries(byTable || {})) {
      if (!PENDING_TABLES.includes(table)) continue;
      if (!Array.isArray(ids) || ids.length === 0) continue;
      removed += await removePendingRecords(table, ids);
    }
    await refreshQueue();
    return removed;
  }, [refreshQueue]);

  // ★ v4.1.1: push then pull ALL replicas (now incl. debtors).
  const syncQueue = useCallback(async () => {
    if (!isOnlineRef.current) return;
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    try {
      await syncPendingData();
      await pullAllReplicas();
    } catch (e) {
      console.error('[Offline] syncQueue failed (will retry):', e.message);
    } finally {
      syncInFlightRef.current = false;
      await refreshQueue();
    }
  }, [refreshQueue]);

  // NetInfo listener
  useEffect(() => {
    NetInfo.fetch()
      .then(state => {
        const online = state.isInternetReachable ?? !!state.isConnected;
        prevOnlineRef.current = online;
        setOnlineBoth(online);
        if (online) {
          refreshQueue().then(pending => {
            if (pending.length > 0) syncQueue();
            else {
              // No pending push — still pull all replicas (web may have changed data).
              pullAllReplicas();
            }
          });
        }
      })
      .catch(e => {
        console.error('[Offline] NetInfo.fetch failed, assuming online:', e.message);
        prevOnlineRef.current = true;
        setOnlineBoth(true);
      });

    const unsubscribe = NetInfo.addEventListener(state => {
      const online = state.isInternetReachable ?? !!state.isConnected;
      const wasOnline = prevOnlineRef.current;
      prevOnlineRef.current = online;
      setOnlineBoth(online);

      if (!wasOnline && online) {
        console.log('[Offline] Network back — auto-syncing in 800ms...');
        if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = setTimeout(() => {
          syncQueue();
        }, RECONNECT_DELAY_MS);
      }
    });

    return () => {
      unsubscribe();
      if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    };
  }, [syncQueue, refreshQueue]);

  // Retry while staying online + pending
  useEffect(() => {
    if (!isOnline || queue.length === 0) return;

    const id = setInterval(() => {
      if (isOnlineRef.current && queueRef.current.length > 0) {
        console.log('[Offline] Retry timer — pending:', queueRef.current.length, '— retrying sync...');
        syncQueue();
      }
    }, RETRY_INTERVAL_MS);

    return () => clearInterval(id);
  }, [isOnline, queue.length, syncQueue]);

  // Sync on app foreground
  useEffect(() => {
    const sub = AppState.addEventListener('change', nextState => {
      const wasBackground = appStateRef.current.match(/inactive|background/);
      appStateRef.current = nextState;
      if (wasBackground && nextState === 'active') {
        if (isOnlineRef.current) {
          console.log('[Offline] App foregrounded — syncing pending + pulling...');
          syncQueue();
        }
      }
    });
    return () => sub.remove();
  }, [syncQueue]);

  return (
    <OfflineContext.Provider value={{
      isOnline,
      setIsOnline: setOnlineBoth,
      queue,
      addSaleToQueue,
      addInventoryToQueue,
      addCustomerToQueue,
      addDebtorPaymentToQueue,
      cancelPendingRecords,
      syncQueue,
      refreshQueue,
    }}>
      {children}
    </OfflineContext.Provider>
  );
};

export const useOffline = () => useContext(OfflineContext);