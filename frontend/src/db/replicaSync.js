// frontend/src/db/replicaSync.js
// v1.2.0 - Income replica: pullIncome added after expenses
//          (no dependencies, standalone table).
// v1.1.0 - Expenses replica: pullExpenses added after debtors
//          (no dependencies, standalone table).
// v1.0.1 - Phase M6-W: replica sync orchestration.
//          - pullAllReplicas(): customers, inventory, sales, debtors,
//            expenses, income (dependency order, sales reference
//            customers & inventory; debtors may be created by a sale,
//            so sales before debtors; expenses/income standalone, last).
//            Each pull is isolated in try/catch, one failure doesn't stop
//            the rest, EXCEPT 401 which aborts the whole pull (mobile rule).
//          - syncAll(): push (syncPendingData) then pull (pullAllReplicas).
//            Push-before-pull: server-authoritative deltas (stock, COGS,
//            debtor balance) land in the replica right after our writes sync.
//          - v1.0.1: offline guard (navigator.onLine, no telemetry spam),
//            401 abort, single-flight lock for pull + syncAll.
//          Mirrors mobile OfflineContext v4.1.2 pullAllReplicas + syncQueue order.

import { syncPendingData } from '../services/syncService';
import {
  pullCustomers,
  pullInventory,
  pullSales,
  pullDebtors,
  pullExpenses,
  pullIncome,
} from './replicaRepository';

const isOffline = () =>
  typeof navigator !== 'undefined' && navigator.onLine === false;

const is401 = (e) => e?.response?.status === 401 || e?.status === 401;

let pullPromise = null;
let syncAllPromise = null;

async function pullAllInternal() {
  if (isOffline()) {
    return { skipped: true, reason: 'offline' };
  }

  const steps = [
    ['pullCustomers', pullCustomers],
    ['pullInventory', pullInventory],
    ['pullSales', pullSales],
    ['pullDebtors', pullDebtors],
    ['pullExpenses', pullExpenses],
    ['pullIncome', pullIncome],
  ];

  const results = {};
  for (const [name, fn] of steps) {
    if (isOffline()) {
      results[name] = { skipped: true, reason: 'offline' };
      break;
    }
    try {
      results[name] = await fn();
    } catch (e) {
      console.error(`[ReplicaSync] ${name} failed:`, e.message);
      results[name] = { error: e.message };
      if (is401(e)) {
        // Mobile rule: 401 = stop entire sync, do not try remaining tables.
        results.aborted = 'unauthorized';
        break;
      }
    }
  }
  return results;
}

/**
 * Pull all replica tables in dependency order.
 * customers, inventory, sales, debtors, expenses, income.
 * Each pull isolated: one failure never blocks the others (except 401).
 * Single-flight: concurrent callers share the same promise.
 */
export const pullAllReplicas = async () => {
  if (pullPromise) return pullPromise;
  pullPromise = pullAllInternal().finally(() => {
    pullPromise = null;
  });
  return pullPromise;
};

/**
 * Full sync: push pending queue, then pull server deltas into the replica.
 * Returns { pushed, pulled } or { skipped, reason } when offline.
 * Single-flight: concurrent callers share the same promise.
 */
export const syncAll = async () => {
  if (syncAllPromise) return syncAllPromise;

  syncAllPromise = (async () => {
    if (isOffline()) {
      return { skipped: true, reason: 'offline', pushed: false, pulled: false };
    }
    await syncPendingData();
    const pulled = await pullAllReplicas();
    return { pushed: true, pulled };
  })().finally(() => {
    syncAllPromise = null;
  });

  return syncAllPromise;
};