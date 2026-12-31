// frontend/src/context/OfflineContext.jsx
// v1.7.0 - Debtors offline delete queue: pendingDebtorDeletes in
//          PENDING_TABLES, addDebtorDeleteToQueue. Failed/retry/
//          discard/cancel cover it automatically via PENDING_TABLES.
// v1.6.0 - Debtors offline create queue: pendingDebtors in
//          PENDING_TABLES, addDebtorToQueue. Failed/retry/discard/
//          cancel cover it automatically via PENDING_TABLES.
// v1.5.0 - Income offline queue: pendingIncome in PENDING_TABLES,
//          addIncomeToQueue. Failed/retry/discard/cancel cover it
//          automatically via PENDING_TABLES.
// v1.4.0 - Failed sync records (synced=2) surfaced: failedQueue,
//          retryFailedRecord (reset to pending + sync),
//          discardFailedRecord (delete). Fixes silent 409 drop:
//          failed records were terminal with no UI.
// v1.3.1 - Reconcile navigator.onLine every 5s in case online/offline
//          event is missed (e.g. DevTools offline toggle).
// v1.3.0 - Login transition fix: listen aicfo:auth-changed
//          (dispatched by AuthContext v4.7+) and run boot sync
//          after login. Was mount-only, so login from logged-out
//          never pulled replicas until reconnect/foreground.
//          Shared runBootSync with catch (was unhandled rejection).
// v1.2.0 - Sale void/reversal: pendingVoidRequests queue
//          (addVoidRequestToQueue, counted in aggregate queue,
//          cancelable via cancelPendingRecords).
// v1.1.0 - cancelPendingRecords({ table: [ids] }): cancels PENDING
//          queue records (synced=0 only, enforced in localDB) and
//          refreshes queue. For delete item + pending sales flow.
// v1.0.3 - Phase M6-W: web offline context. Mirrors mobile OfflineContext v4.1.2.
//          - v1.0.1: token guard on every sync trigger (getStoredToken).
//          - v1.0.2: addExpenseToQueue added (merge).
//          - v1.0.3: foreground sync throttled 20s (industry staleTime
//            pattern). Bypassed if queue pending. Boot/reconnect/retry/
//            manual syncQueue are NOT throttled.
//          - Aggregate queue, add*ToQueue, syncQueue push-then-pull,
//            online/offline, 800ms reconnect, 30s retry, visibility sync.
//          - Boot (online + token): pending, syncQueue, else pullAllReplicas.

import React, {
  createContext,
  useState,
  useContext,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import {
  db,
  addLocalRecord,
  getAllRecords,
  migrateLegacyQueue,
  removePendingRecords,
} from '../db/localDB';
import { syncAll, pullAllReplicas } from '../db/replicaSync';
import { getStoredToken } from '../services/api';

const OfflineContext = createContext({});

const RETRY_INTERVAL_MS = 30000;
const RECONNECT_DELAY_MS = 800;
const FOREGROUND_COOLDOWN_MS = 20000;
const PENDING_TABLES = [
  'pendingSales',
  'pendingInventory',
  'offlineCustomers',
  'pendingExpenses',
  'pendingIncome',
  'pendingDebtors',
  'pendingDebtorPayments',
  'pendingDebtorDeletes',
  'pendingVoidRequests',
];

const getInitialOnline = () =>
  typeof navigator !== 'undefined' ? navigator.onLine !== false : true;

const canSync = () => {
  try {
    return !!getStoredToken();
  } catch {
    return false;
  }
};

export const OfflineProvider = ({ children }) => {
  const [isOnline, setIsOnline] = useState(getInitialOnline);
  const [queue, setQueue] = useState([]);
  const [failedQueue, setFailedQueue] = useState([]);

  const prevOnlineRef = useRef(getInitialOnline());
  const isOnlineRef = useRef(getInitialOnline());
  const queueRef = useRef([]);
  const syncTimeoutRef = useRef(null);
  const syncInFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const lastSyncAtRef = useRef(0);

  const setOnlineBoth = useCallback((online) => {
    prevOnlineRef.current = online;
    isOnlineRef.current = online;
    if (mountedRef.current) setIsOnline(online);
  }, []);

  const refreshQueue = useCallback(async () => {
    try {
      await migrateLegacyQueue();
      const all = [];
      const failed = [];
      for (const table of PENDING_TABLES) {
        try {
          const rows = await getAllRecords(table);
          for (const r of rows) {
            if (Number(r.synced) === 0) all.push({ ...r, _table: table });
            else if (Number(r.synced) === 2) failed.push({ ...r, _table: table });
          }
        } catch (e) {
          console.error(`[Offline] refreshQueue ${table} failed:`, e.message);
        }
      }
      const byCreated = (a, b) =>
        String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
      all.sort(byCreated);
      failed.sort(byCreated);
      queueRef.current = all;
      if (mountedRef.current) {
        setQueue(all);
        setFailedQueue(failed);
      }
      return all;
    } catch (e) {
      console.error('[Offline] refreshQueue failed:', e.message);
      return [];
    }
  }, []);

  useEffect(() => {
    refreshQueue();
  }, [refreshQueue]);

  const addSaleToQueue = useCallback(async (saleData) => {
    const record = await addLocalRecord('pendingSales', saleData);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const addInventoryToQueue = useCallback(async (data, meta = {}) => {
    const record = await addLocalRecord('pendingInventory', data, meta);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const addCustomerToQueue = useCallback(async (data) => {
    const record = await addLocalRecord('offlineCustomers', data);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const addExpenseToQueue = useCallback(async (data) => {
    const record = await addLocalRecord('pendingExpenses', data);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const addIncomeToQueue = useCallback(async (data) => {
    const record = await addLocalRecord('pendingIncome', data);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const addDebtorToQueue = useCallback(async (data, meta = {}) => {
    const record = await addLocalRecord('pendingDebtors', data, meta);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const addDebtorPaymentToQueue = useCallback(async (data, meta = {}) => {
    const record = await addLocalRecord('pendingDebtorPayments', data, meta);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const addDebtorDeleteToQueue = useCallback(async (data, meta = {}) => {
    const record = await addLocalRecord('pendingDebtorDeletes', data, meta);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const addVoidRequestToQueue = useCallback(async (data, meta = {}) => {
    const record = await addLocalRecord('pendingVoidRequests', data, meta);
    await refreshQueue();
    return record;
  }, [refreshQueue]);

  const cancelPendingRecords = useCallback(
    async (byTable = {}) => {
      let removed = 0;
      for (const [table, ids] of Object.entries(byTable || {})) {
        if (!PENDING_TABLES.includes(table)) continue;
        if (!Array.isArray(ids) || ids.length === 0) continue;
        removed += await removePendingRecords(table, ids);
      }
      await refreshQueue();
      return removed;
    },
    [refreshQueue]
  );

  const syncQueue = useCallback(async () => {
    if (!isOnlineRef.current) return;
    if (!canSync()) return;
    if (syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    try {
      await syncAll();
    } catch (e) {
      console.error('[Offline] syncQueue failed (will retry):', e.message);
    } finally {
      lastSyncAtRef.current = Date.now();
      syncInFlightRef.current = false;
      await refreshQueue();
    }
  }, [refreshQueue]);

  const retryFailedRecord = useCallback(
    async (table, id) => {
      if (!PENDING_TABLES.includes(table) || id == null) return false;
      const row = await db[table].get(id);
      if (!row || Number(row.synced) !== 2) return false;
      await db[table].update(id, {
        synced: 0,
        syncError: null,
        updatedAt: new Date().toISOString(),
      });
      await refreshQueue();
      if (isOnlineRef.current && canSync()) await syncQueue();
      return true;
    },
    [refreshQueue, syncQueue]
  );

  const discardFailedRecord = useCallback(
    async (table, id) => {
      if (!PENDING_TABLES.includes(table) || id == null) return false;
      const row = await db[table].get(id);
      if (!row || Number(row.synced) !== 2) return false;
      await db[table].delete(id);
      await refreshQueue();
      return true;
    },
    [refreshQueue]
  );

  const runBootSync = useCallback(async () => {
    if (!isOnlineRef.current || !canSync()) return;
    try {
      const pending = await refreshQueue();
      if (!canSync()) return;
      if (pending.length > 0) {
        syncQueue();
      } else {
        await pullAllReplicas();
        lastSyncAtRef.current = Date.now();
      }
    } catch (e) {
      console.error('[Offline] boot sync failed (will retry):', e.message);
    }
  }, [refreshQueue, syncQueue]);

  useEffect(() => {
    mountedRef.current = true;
    const online = getInitialOnline();
    prevOnlineRef.current = online;
    setOnlineBoth(online);

    if (online && canSync()) {
      runBootSync();
    }

    const handleOnline = () => {
      const wasOnline = prevOnlineRef.current;
      setOnlineBoth(true);
      if (!wasOnline && canSync()) {
        console.log('[Offline] Network back, auto-syncing in 800ms...');
        if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
        syncTimeoutRef.current = setTimeout(() => {
          if (canSync()) syncQueue();
        }, RECONNECT_DELAY_MS);
      }
    };

    const handleOffline = () => {
      setOnlineBoth(false);
      if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    };

    const handleAuthChanged = () => {
      console.log('[Offline] Auth changed, running boot sync...');
      runBootSync();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('aicfo:auth-changed', handleAuthChanged);

    const reconcileId = setInterval(() => {
      const actual = getInitialOnline();
      if (actual === isOnlineRef.current) return;
      if (actual) handleOnline();
      else handleOffline();
    }, 5000);

    return () => {
      clearInterval(reconcileId);
      mountedRef.current = false;
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('aicfo:auth-changed', handleAuthChanged);
      if (syncTimeoutRef.current) clearTimeout(syncTimeoutRef.current);
    };
  }, [syncQueue, refreshQueue, setOnlineBoth, runBootSync]);

  useEffect(() => {
    if (!isOnline || queue.length === 0) return;
    const id = setInterval(() => {
      if (isOnlineRef.current && queueRef.current.length > 0 && canSync()) {
        console.log('[Offline] Retry timer, pending:', queueRef.current.length, 'retrying sync...');
        syncQueue();
      }
    }, RETRY_INTERVAL_MS);
    return () => clearInterval(id);
  }, [isOnline, queue.length, syncQueue]);

  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (!isOnlineRef.current || !canSync()) return;
      const sinceLast = Date.now() - lastSyncAtRef.current;
      if (queueRef.current.length === 0 && sinceLast < FOREGROUND_COOLDOWN_MS) {
        console.log('[Offline] Tab foregrounded, sync throttled, last sync', Math.round(sinceLast / 1000), 's ago');
        return;
      }
      console.log('[Offline] Tab foregrounded, syncing pending + pulling...');
      syncQueue();
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [syncQueue]);

  return (
    <OfflineContext.Provider value={{
      isOnline,
      setIsOnline: setOnlineBoth,
      queue,
      failedQueue,
      addSaleToQueue,
      addInventoryToQueue,
      addCustomerToQueue,
      addExpenseToQueue,
      addIncomeToQueue,
      addDebtorToQueue,
      addDebtorPaymentToQueue,
      addDebtorDeleteToQueue,
      addVoidRequestToQueue,
      cancelPendingRecords,
      retryFailedRecord,
      discardFailedRecord,
      syncQueue,
      refreshQueue,
    }}>
      {children}
    </OfflineContext.Provider>
  );
};

export const useOffline = () => useContext(OfflineContext);