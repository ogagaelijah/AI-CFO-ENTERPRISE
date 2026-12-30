// frontend/src/pages/Dashboard.jsx
// v2.6.4 — Failed sync banner (red) with Retry/Discard per record.
//          Surfaces synced=2 records from OfflineContext v1.4.0.
// v2.6.3 — Pending offline sales + expenses included in KPIs
//          (revenue, sales count, profit, cash, cash_in/out,
//          debtors) until they sync.
// v2.6.2 — Pending offline expenses included in KPIs (expenses,
//          profit, cash, cash_out) until they sync.
// v2.6.1 — Phase M6-W hardened: refresh KPIs when queue drains,
//          unknown queue tables counted, Sync now lock.
// v2.6.0 — Phase M6-W: pending-sync banner (per-table counts).
// v2.5.0-prod — Uses getSidebarItems to inject Platform Admin links.

import { useState, useMemo, useEffect, useRef } from 'react';
import { Home } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useOffline } from '../context/OfflineContext';
import { usePlan } from '../hooks/usePlan';
import useRole from '../hooks/useRole';
import { INDUSTRY_CONFIGS, getSidebarItems } from '../config/industryConfig';
import { useDashboardData } from '../hooks/useDashboardData';

import DashboardSidebar from '../components/dashboard/DashboardSidebar';
import DashboardHeader from '../components/dashboard/DashboardHeader';
import WelcomeBanner from '../components/dashboard/WelcomeBanner';
import StatsGrid from '../components/dashboard/StatsGrid';
import HealthScoreCard from '../components/dashboard/HealthScoreCard';
import TopRisksCard from '../components/dashboard/TopRisksCard';
import TopDecisionsCard from '../components/dashboard/TopDecisionsCard';
import QuickActions from '../components/dashboard/QuickActions';
import IndustryFeatures from '../components/dashboard/IndustryFeatures';
import WelcomeMessage from '../components/dashboard/WelcomeMessage';
import TrialBanner from '../components/subscription/TrialBanner';
import ReadOnlyBanner from '../components/subscription/ReadOnlyBanner';
import VerifyEmailBanner from '../components/dashboard/VerifyEmailBanner';

const normalizeIndustry = (industry) => {
  if (!industry) return 'RETAIL';
  const upper = industry.toUpperCase().replace(/[-\s/]+/g, '_');
  const map = {
    RETAIL: 'RETAIL',
    RETAIL_WHOLESALE: 'RETAIL',
    MANUFACTURING: 'MANUFACTURING',
    CONSTRUCTION: 'CONSTRUCTION',
    HEALTHCARE: 'HEALTHCARE',
    CONSULTANCY: 'CONSULTANCY',
    CONSULTANCY_SERVICES: 'CONSULTANCY',
    CONSULTING: 'CONSULTANCY',
    SERVICES: 'CONSULTANCY',
    REAL_ESTATE: 'REAL_ESTATE',
    EDUCATION: 'EDUCATION',
    LOGISTICS: 'LOGISTICS',
    NGO: 'NGO',
    NGO_NON_PROFIT: 'NGO',
    NON_PROFIT: 'NGO',
  };
  return map[upper] || 'RETAIL';
};

const pendingLabel = (counts) => {
  const parts = [];
  if (counts.pendingSales > 0) {
    parts.push(`${counts.pendingSales} sale${counts.pendingSales > 1 ? 's' : ''}`);
  }
  if (counts.pendingInventory > 0) {
    parts.push(
      `${counts.pendingInventory} inventory change${counts.pendingInventory > 1 ? 's' : ''}`
    );
  }
  if (counts.offlineCustomers > 0) {
    parts.push(`${counts.offlineCustomers} customer${counts.offlineCustomers > 1 ? 's' : ''}`);
  }
  if (counts.pendingDebtorPayments > 0) {
    parts.push(
      `${counts.pendingDebtorPayments} debtor payment${counts.pendingDebtorPayments > 1 ? 's' : ''}`
    );
  }
  if (counts.pendingExpenses > 0) {
    parts.push(`${counts.pendingExpenses} expense${counts.pendingExpenses > 1 ? 's' : ''}`);
  }
  if (counts.other > 0) {
    parts.push(`${counts.other} other change${counts.other > 1 ? 's' : ''}`);
  }
  return parts.join(', ');
};

const FAILED_LABELS = {
  pendingSales: 'Sale',
  pendingInventory: 'Inventory change',
  offlineCustomers: 'Customer',
  pendingExpenses: 'Expense',
  pendingDebtorPayments: 'Debtor payment',
  pendingVoidRequests: 'Void request',
};

const Dashboard = () => {
  const { user, logout } = useAuth();
  const { isOnline, queue, failedQueue, retryFailedRecord, discardFailedRecord, syncQueue } = useOffline();
  const { can, isTrial, isReadOnly, daysRemaining, planName } = usePlan();
  const { canViewFinancialWidgets } = useRole();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);

  const userIndustry = normalizeIndustry(user?.industry || 'RETAIL');
  const industryConfig =
    INDUSTRY_CONFIGS[userIndustry] || INDUSTRY_CONFIGS.RETAIL;
  const IndustryIcon = industryConfig.icon;

  const {
    kpis,
    healthScore,
    topRisks,
    topDecisions,
    isLoading,
    error,
    isStale,
    lastUpdatedAt,
    refresh,
  } = useDashboardData();

  const queueCounts = useMemo(() => {
    const counts = {
      pendingSales: 0,
      pendingInventory: 0,
      offlineCustomers: 0,
      pendingDebtorPayments: 0,
      pendingExpenses: 0,
      other: 0,
    };
    for (const q of queue || []) {
      if (!q) continue;
      if (counts[q._table] !== undefined) counts[q._table] += 1;
      else counts.other += 1;
    }
    return counts;
  }, [queue]);

  const pendingTotal = useMemo(
    () => Object.values(queueCounts).reduce((a, b) => a + b, 0),
    [queueCounts]
  );

  // v2.6.3: pending offline sales + expenses are not in server KPIs yet.
  const adjustedKpis = useMemo(() => {
    if (!kpis) return kpis;
    const pendingExp = (queue || []).filter((q) => q?._table === 'pendingExpenses');
    const pendingSales = (queue || []).filter((q) => q?._table === 'pendingSales');
    if (!pendingExp.length && !pendingSales.length) return kpis;

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const todayStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const monthStr = todayStr.slice(0, 7);

    let expToday = 0, expMonth = 0;
    for (const q of pendingExp) {
      const d = q.data && typeof q.data === 'object' ? q.data : q;
      const amt = Number(d.amount) || 0;
      const date = String(d.date || q.createdAt || todayStr).slice(0, 10);
      if (date === todayStr) expToday += amt;
      if (date.startsWith(monthStr)) expMonth += amt;
    }

    let revToday = 0, revMonth = 0, profToday = 0, profMonth = 0;
    let paidToday = 0, paidMonth = 0, owed = 0, cntToday = 0, cntMonth = 0;
    for (const q of pendingSales) {
      const d = q.data && typeof q.data === 'object' ? q.data : q;
      const total = Number(d._displayTotal ?? d.totalRevenue) || 0;
      const profit = Number(d._displayProfit ?? d.totalProfit) || 0;
      let paid = Number(d.amountPaid) || 0;
      if (!paid && d.paymentStatus === 'PAID') paid = total;
      if (d.paymentStatus === 'UNPAID') paid = 0;
      const date = String(d.saleDate || d.date || q.createdAt || todayStr).slice(0, 10);
      owed += Math.max(total - paid, 0);
      if (date === todayStr) { revToday += total; profToday += profit; paidToday += paid; cntToday += 1; }
      if (date.startsWith(monthStr)) { revMonth += total; profMonth += profit; paidMonth += paid; cntMonth += 1; }
    }

    const next = { ...kpis };
    const bump = (key, today, month) => {
      if (!kpis[key]) return;
      next[key] = { ...kpis[key],
        today: (Number(kpis[key].today) || 0) + today,
        month: (Number(kpis[key].month) || 0) + month };
    };
    bump('revenue', revToday, revMonth);
    bump('sales', cntToday, cntMonth);
    bump('expenses', expToday, expMonth);
    bump('profit', profToday - expToday, profMonth - expMonth);
    bump('cash_in', paidToday, paidMonth);
    bump('cash_out', expToday, expMonth);
    if (kpis.cash_out) next.cash_out.total = (Number(kpis.cash_out.total) || 0) + expMonth;
    if (kpis.cash) next.cash = { ...kpis.cash,
      current: (Number(kpis.cash.current) || 0) + paidMonth - expMonth,
      flow: (Number(kpis.cash.flow) || 0) + paidMonth - expMonth };
    for (const key of ['debtors', 'receivables']) {
      if (!kpis[key] || !owed) continue;
      next[key] = { ...kpis[key] };
      if (kpis[key].current != null) next[key].current = (Number(kpis[key].current) || 0) + owed;
      if (kpis[key].total != null) next[key].total = (Number(kpis[key].total) || 0) + owed;
      if (kpis[key].current == null && kpis[key].total == null)
        next[key].current = owed;
    }
    return next;
  }, [kpis, queue]);

  const prevPendingRef = useRef(pendingTotal);
  useEffect(() => {
    if (prevPendingRef.current > 0 && pendingTotal === 0 && isOnline) {
      refresh();
    }
    prevPendingRef.current = pendingTotal;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingTotal, isOnline]);

  const handleSyncNow = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      await syncQueue();
    } catch (e) {
      console.error('[Dashboard] sync failed:', e?.message);
    } finally {
      setIsSyncing(false);
    }
  };

  const baseNavItems = [
    { icon: Home, label: 'Dashboard', href: '/dashboard', active: true },
    ...(industryConfig.sidebar || []),
  ];
  const navItems = getSidebarItems(baseNavItems, user);

  const handleLogout = () => {
    logout();
    window.location.href = '/';
  };

  const closeMenu = () => setIsMobileMenuOpen(false);
  const showIntelligenceWidgets = can('analytics') && canViewFinancialWidgets;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-slate-900 transition-colors duration-300 flex overflow-x-hidden">
      <DashboardSidebar
        navItems={navItems}
        isMobileOpen={isMobileMenuOpen}
        onMobileClose={closeMenu}
        onLogout={handleLogout}
      />

      <div className="flex-1 flex flex-col min-h-screen md:ml-64 min-w-0">
        <DashboardHeader
          user={user}
          industryConfig={industryConfig}
          IndustryIcon={IndustryIcon}
          isMobileMenuOpen={isMobileMenuOpen}
          onMenuToggle={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
        />

        <main className="flex-1 p-4 sm:p-6 space-y-4 sm:space-y-6 min-w-0">
          {isReadOnly ? (
            <ReadOnlyBanner />
          ) : isTrial ? (
            <TrialBanner daysRemaining={daysRemaining} planName={planName} />
          ) : null}

          <VerifyEmailBanner />

          {(failedQueue?.length > 0) && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 px-4 py-3 rounded-lg space-y-2">
              <p className="text-sm font-medium">
                {failedQueue.length} change{failedQueue.length > 1 ? 's' : ''} failed to sync and need your attention:
              </p>
              {failedQueue.map((f) => {
                const d = f.data && typeof f.data === 'object' ? f.data : f;
                const amt = Number(d._displayTotal ?? d.amount) || 0;
                return (
                  <div key={`${f._table}-${f.id}`} className="flex items-center justify-between gap-3 text-sm">
                    <span>
                      {FAILED_LABELS[f._table] || f._table}
                      {amt ? ` ₦${amt.toLocaleString()}` : ''}
                      {d.customerName ? ` (${d.customerName})` : ''}: {f.syncError || 'Sync failed'}
                    </span>
                    <span className="flex shrink-0 gap-2">
                      <button
                        onClick={() => retryFailedRecord(f._table, f.id)}
                        className="px-3 py-1 font-medium bg-red-600 hover:bg-red-700 text-white rounded-lg"
                      >
                        Retry
                      </button>
                      <button
                        onClick={() => { if (window.confirm('Discard this failed change permanently?')) discardFailedRecord(f._table, f.id); }}
                        className="px-3 py-1 font-medium border border-red-300 dark:border-red-700 rounded-lg"
                      >
                        Discard
                      </button>
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {(!isOnline || pendingTotal > 0 || isStale) && (
            <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300 px-4 py-3 rounded-lg flex items-center justify-between gap-3">
              <span className="text-sm">
                {!isOnline ? 'Offline — ' : ''}
                {pendingTotal > 0
                  ? `Pending sync: ${pendingLabel(queueCounts)}.`
                  : isStale
                    ? `Showing last saved totals${lastUpdatedAt ? ` from ${new Date(lastUpdatedAt).toLocaleString()}` : ''}.`
                    : 'Changes will sync when back online.'}
              </span>
              {isOnline && pendingTotal > 0 && (
                <button
                  onClick={handleSyncNow}
                  disabled={isSyncing}
                  className="shrink-0 px-3 py-1 text-sm font-medium bg-amber-600 hover:bg-amber-700 disabled:bg-amber-400 disabled:cursor-not-allowed text-white rounded-lg"
                >
                  {isSyncing ? 'Syncing...' : 'Sync now'}
                </button>
              )}
            </div>
          )}

          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-red-700 dark:text-red-400 px-4 py-3 rounded-lg flex items-center justify-between">
              <span className="text-sm">{error}</span>
              <button
                onClick={refresh}
                className="text-xs font-medium underline hover:no-underline"
              >
                Retry
              </button>
            </div>
          )}

          <WelcomeBanner
            user={user}
            industryConfig={industryConfig}
            IndustryIcon={IndustryIcon}
          />

          {isLoading ? (
            <div className="flex items-center justify-center py-16">
              <div className="w-8 h-8 border-4 border-primary-600 border-t-transparent rounded-full animate-spin" />
            </div>
          ) : (
            <>
              <StatsGrid industryConfig={industryConfig} kpis={adjustedKpis} />

              {showIntelligenceWidgets && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 sm:gap-6">
                  <HealthScoreCard healthScore={healthScore} />
                  <TopRisksCard risks={topRisks} />
                  <TopDecisionsCard decisions={topDecisions} />
                </div>
              )}

              <QuickActions industryConfig={industryConfig} />
              <IndustryFeatures industryConfig={industryConfig} />
              <WelcomeMessage industryConfig={industryConfig} />
            </>
          )}
        </main>
      </div>
    </div>
  );
};

export default Dashboard;