// frontend/src/hooks/useDashboardData.js
// v2.1.0 - Cache last successful summary per business; offline reload
//          shows saved totals (isStale + lastUpdatedAt), no error.
// v2.0.3 - Clear retryTimerRef to null; stale timer id kept isLoading
//          true forever after reconnect/manual Retry success.
// v2.0.2 - Refetch on reconnect (online event); failed offline load
//          no longer stays zeroed until manual Retry/reload.
// v2.0.1 — Hardened: retry loading flash fixed, abort race fixed,
//          refresh error keeps last good data.
// v2.0.0-prod — Plan-aware fetch with retry + abort + read-only bail.

import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { usePlan } from './usePlan';
import { dashboardApi } from '../services/api';
import { reportError } from '../services/telemetry';

const RETRY_DELAY_MS = 1500;

// v2.1.0: last-good summary cache, keyed by business to avoid
// showing another business totals after account switch.
const cacheKeyFor = (businessId) => `aicfo:dashboard:${businessId}`;
const readCache = (businessId) => {
  try {
    if (!businessId) return null;
    const raw = localStorage.getItem(cacheKeyFor(businessId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.data?.kpis ? parsed : null;
  } catch { return null; }
};
const writeCache = (businessId, data) => {
  try {
    if (businessId && data?.kpis) {
      localStorage.setItem(cacheKeyFor(businessId), JSON.stringify({ data, savedAt: Date.now() }));
    }
  } catch {}
};
const clearCache = (businessId) => {
  try { if (businessId) localStorage.removeItem(cacheKeyFor(businessId)); } catch {}
};

const EMPTY_DASHBOARD = {
  kpis: {
    revenue: { today: 0, month: 0, growth: 0, reversalAmountToday: 0, formatted: '₦0.00' },
    profit: { today: 0, month: 0, margin: 0, formatted: '₦0.00' },
    cash: { current: 0, flow: 0, formatted: '₦0.00' },
    receivables: { total: 0, overdue: 0, formatted: '₦0.00' },
    payables: { total: 0, overdue: 0, formatted: '₦0.00' },
    inventory: { total: 0, lowStock: 0, formatted: '₦0.00' },
    expenses: { today: 0, month: 0, formatted: '₦0.00' },
    sales: { today: 0, reversalsToday: 0, reversalAmountToday: 0, month: 0, growth: 0 },
  },
  healthScore: { score: 0, status: 'NEUTRAL', label: 'No Data' },
  topRisks: [],
  topDecisions: [],
  forecast: {
    revenue: { forecast: 0, confidence: 0 },
    profit: { forecast: 0, confidence: 0 },
    cashFlow: { forecast: 0, confidence: 0 },
  },
  period: null,
  metadata: null,
};

export const useDashboardData = () => {
  const { user } = useAuth();
  const { isReadOnly } = usePlan();

  const [data, setData] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isStale, setIsStale] = useState(false); // v2.1.0
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null); // v2.1.0

  const abortRef = useRef(null);
  const retryTimerRef = useRef(null);
  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const hasDataRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (abortRef.current) abortRef.current.abort();
      if (retryTimerRef.current) clearTimeout(retryTimerRef.current);
    };
  }, []);

  const fetchDashboard = useCallback(
    async (isRetry = false) => {
      if (abortRef.current) abortRef.current.abort();
      if (retryTimerRef.current) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null; // v2.0.3
      }

      const controller = new AbortController();
      abortRef.current = controller;
      const requestId = ++requestIdRef.current;
      const isCurrent = () =>
        mountedRef.current && requestId === requestIdRef.current;

      if (!user?.businessId || isReadOnly) {
        if (isCurrent()) {
          setData(EMPTY_DASHBOARD);
          hasDataRef.current = false;
          setIsLoading(false);
          setError(null);
        }
        return;
      }

      try {
        if (isCurrent()) {
          // Only show full loading on first load, not refresh
          if (!hasDataRef.current) setIsLoading(true);
          setError(null);
        }

        const response = await dashboardApi.getSummary(controller.signal);
        if (!isCurrent()) return;

        if (response.data?.success) {
          const fresh = response.data.data || EMPTY_DASHBOARD;
          setData(fresh);
          hasDataRef.current = true;
          writeCache(user?.businessId, fresh); // v2.1.0
          setIsStale(false);
          setLastUpdatedAt(Date.now());
        } else if (!hasDataRef.current) {
          setData(EMPTY_DASHBOARD);
          setError('Failed to load dashboard');
        } else {
          setError(null); // v2.1.0: keep saved totals, mark stale
          setIsStale(true);
        }
      } catch (err) {
        if (err.name === 'AbortError' || err.name === 'CanceledError') return;
        if (!isCurrent()) return;

        const status = err.response?.status;

        if (status === 403) {
          setData(EMPTY_DASHBOARD);
          hasDataRef.current = false;
          clearCache(user?.businessId); // v2.1.0
          setIsStale(false);
          setError(null);
          return;
        }

        const shouldRetry =
          !isRetry && (!err.response || (status && status >= 500));

        if (shouldRetry) {
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null; // v2.0.3
            if (mountedRef.current) fetchDashboard(true);
          }, RETRY_DELAY_MS);
          return;
        }

        reportError(err, { scope: 'useDashboardData' });
        if (hasDataRef.current) {
          setError(null); // v2.1.0: saved totals shown, stale banner instead
          setIsStale(true);
        } else {
          setError(err.message || 'Failed to load dashboard');
          setData(EMPTY_DASHBOARD);
        }
        // else keep last good data
      } finally {
        if (isCurrent()) {
          // Do not clear loading if retry is scheduled
          if (!retryTimerRef.current) setIsLoading(false);
          else if (isRetry) setIsLoading(false);
        }
      }
    },
    [user?.businessId, isReadOnly]
  );

  // v2.1.0: seed from cache before first fetch so offline reload
  // shows saved totals immediately instead of zeros.
  useEffect(() => {
    const cached = readCache(user?.businessId);
    if (cached && !hasDataRef.current) {
      setData(cached.data);
      hasDataRef.current = true;
      setIsStale(true);
      setLastUpdatedAt(cached.savedAt || null);
      setIsLoading(false);
    }
  }, [user?.businessId]);

  useEffect(() => {
    fetchDashboard();
  }, [fetchDashboard]);

  // v2.0.2: KPIs are server-only, so a load that failed offline must
  // refetch when connectivity returns.
  useEffect(() => {
    const handleOnline = () => fetchDashboard();
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [fetchDashboard]);

  const refresh = useCallback(() => fetchDashboard(), [fetchDashboard]);

  return {
    data: data || EMPTY_DASHBOARD,
    kpis: data?.kpis || EMPTY_DASHBOARD.kpis,
    healthScore: data?.healthScore || EMPTY_DASHBOARD.healthScore,
    topRisks: data?.topRisks || [],
    topDecisions: data?.topDecisions || [],
    forecast: data?.forecast || EMPTY_DASHBOARD.forecast,
    isLoading,
    error,
    isStale, // v2.1.0
    lastUpdatedAt, // v2.1.0
    refresh,
  };
};

export default useDashboardData;