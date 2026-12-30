// src/interfaces/http/routes/dashboardRoutes.js
// v2.9.5 — Reversal KPI fields, Africa/Lagos today date,
//          cache key v15, money formatted with decimals.
// v2.9.4-prod — Fixes inventoryTotal to pull Cost Value.
//               Restores Promise.allSettled for critical KPIs.
//               Keeps lowStockItems normalizer for web/mobile parity.

'use strict';

const express = require('express');
const router = express.Router();

const { authMiddleware } = require('../middleware/authMiddleware');
const { cacheService } = require('../../../infrastructure/services/cache/CacheService');

// ===== Risk Core =====
const RiskOrchestrator = require('../../../application/services/risk/RiskOrchestrator');
const RiskDataProvider = require('../../../application/services/risk/integration/RiskDataProvider');

// ===== Forecast =====
const ForecastOrchestrator = require('../../../application/services/forecast/ForecastOrchestrator');
const ForecastDataProvider = require('../../../application/services/forecast/integration/ForecastDataProvider');
const ProjectionEngine = require('../../../application/services/forecast/core/ProjectionEngine');

// ===== Analytics =====
const AnalyticsProvider = require('../../../application/services/analytics/integration/AnalyticsProvider');
const ReportEngineAdapter = require('../../../application/services/analytics/integration/ReportEngineAdapter');

// ===== Report Services =====
const ProfitLossService = require('../../../application/services/reports/ProfitLossService');
const CashFlowService = require('../../../application/services/reports/CashFlowService');
const BalanceSheetService = require('../../../application/services/reports/BalanceSheetService');
const MonthlyReportService = require('../../../application/services/reports/MonthlyReportService');
const ExecutiveReportService = require('../../../application/services/reports/ExecutiveReportService');
const DailyReportService = require('../../../application/services/reports/DailyReportService');
const WeeklyReportService = require('../../../application/services/reports/WeeklyReportService');
const YearlyReportService = require('../../../application/services/reports/YearlyReportService');
const AgingService = require('../../../application/services/reports/AgingService');
const InventoryReportService = require('../../../application/services/reports/InventoryReportService');

// ===== Repositories =====
const SaleRepository = require('../../../infrastructure/database/sqlite/repositories/SaleRepository');
const PurchaseRepository = require('../../../infrastructure/database/sqlite/repositories/PurchaseRepository');
const ExpenseRepository = require('../../../infrastructure/database/sqlite/repositories/ExpenseRepository');
const IncomeRepository = require('../../../infrastructure/database/sqlite/repositories/IncomeRepository');
const DebtorRepository = require('../../../infrastructure/database/sqlite/repositories/DebtorRepository');
const CreditorRepository = require('../../../infrastructure/database/sqlite/repositories/CreditorRepository');
const InventoryRepository = require('../../../infrastructure/database/sqlite/repositories/InventoryRepository');
const ReportRepository = require('../../../infrastructure/database/sqlite/repositories/ReportRepository');
const PaymentRepository = require('../../../infrastructure/database/sqlite/repositories/PaymentRepository');
const ProjectRepository = require('../../../infrastructure/database/sqlite/repositories/ProjectRepository');
const InvoiceRepository = require('../../../infrastructure/database/sqlite/repositories/InvoiceRepository');
const StudentRepository = require('../../../infrastructure/database/sqlite/repositories/StudentRepository');

// ===== Initialize Repositories =====
const saleRepo = new SaleRepository();
const purchaseRepo = new PurchaseRepository();
const expenseRepo = new ExpenseRepository();
const incomeRepo = new IncomeRepository();
const debtorRepo = new DebtorRepository();
const creditorRepo = new CreditorRepository();
const inventoryRepo = new InventoryRepository();
const reportRepo = new ReportRepository();
const paymentRepo = new PaymentRepository();
const projectRepo = new ProjectRepository();
const invoiceRepo = new InvoiceRepository();
const studentRepo = new StudentRepository();

// ===== Initialize Report Services =====
const profitLossService = new ProfitLossService({
  saleRepository: saleRepo,
  expenseRepository: expenseRepo,
  incomeRepository: incomeRepo,
  reportRepository: reportRepo,
});

const cashFlowService = new CashFlowService({
  paymentRepository: paymentRepo,
  saleRepository: saleRepo,
  expenseRepository: expenseRepo,
  incomeRepository: incomeRepo,
  debtorRepository: debtorRepo,
  creditorRepository: creditorRepo,
  reportRepository: reportRepo,
});

const balanceSheetService = new BalanceSheetService({
  saleRepository: saleRepo,
  expenseRepository: expenseRepo,
  incomeRepository: incomeRepo,
  debtorRepository: debtorRepo,
  creditorRepository: creditorRepo,
  inventoryRepository: inventoryRepo,
  paymentRepository: paymentRepo,
  reportRepository: reportRepo,
});

const dailyReportService = new DailyReportService({
  saleRepository: saleRepo,
  purchaseRepository: purchaseRepo,
  expenseRepository: expenseRepo,
  incomeRepository: incomeRepo,
  debtorRepository: debtorRepo,
  creditorRepository: creditorRepo,
  inventoryRepository: inventoryRepo,
  paymentRepository: paymentRepo,
  reportRepository: reportRepo,
});

const weeklyReportService = new WeeklyReportService({
  saleRepository: saleRepo,
  purchaseRepository: purchaseRepo,
  expenseRepository: expenseRepo,
  incomeRepository: incomeRepo,
  debtorRepository: debtorRepo,
  creditorRepository: creditorRepo,
  inventoryRepository: inventoryRepo,
  paymentRepository: paymentRepo,
  reportRepository: reportRepo,
});

const monthlyReportService = new MonthlyReportService({
  saleRepository: saleRepo,
  purchaseRepository: purchaseRepo,
  expenseRepository: expenseRepo,
  incomeRepository: incomeRepo,
  debtorRepository: debtorRepo,
  creditorRepository: creditorRepo,
  inventoryRepository: inventoryRepo,
  paymentRepository: paymentRepo,
  reportRepository: reportRepo,
});

const yearlyReportService = new YearlyReportService({
  saleRepository: saleRepo,
  purchaseRepository: purchaseRepo,
  expenseRepository: expenseRepo,
  incomeRepository: incomeRepo,
  debtorRepository: debtorRepo,
  creditorRepository: creditorRepo,
  inventoryRepository: inventoryRepo,
  paymentRepository: paymentRepo,
  reportRepository: reportRepo,
});

const executiveReportService = new ExecutiveReportService({
  saleRepository: saleRepo,
  purchaseRepository: purchaseRepo,
  expenseRepository: expenseRepo,
  incomeRepository: incomeRepo,
  debtorRepository: debtorRepo,
  creditorRepository: creditorRepo,
  inventoryRepository: inventoryRepo,
  paymentRepository: paymentRepo,
  reportRepository: reportRepo,
});

const agingService = new AgingService({
  debtorRepository: debtorRepo,
  creditorRepository: creditorRepo,
  saleRepository: saleRepo,
  purchaseRepository: purchaseRepo,
});

const inventoryReportService = new InventoryReportService({
  inventoryRepository: inventoryRepo,
  saleRepository: saleRepo,
  purchaseRepository: purchaseRepo,
  reportRepository: reportRepo,
});

const reportEngineAdapter = new ReportEngineAdapter({
  profitLossService,
  cashFlowService,
  balanceSheetService,
  dailyReportService,
  weeklyReportService,
  monthlyReportService,
  yearlyReportService,
  executiveReportService,
  agingService,
  inventoryReportService,
});

const analyticsProvider = new AnalyticsProvider({
  reportEngineAdapter,
});

const forecastDataProvider = new ForecastDataProvider({
  analyticsProvider,
});

const forecastOrchestrator = new ForecastOrchestrator({
  forecastDataProvider,
  projectionEngine: new ProjectionEngine(),
});

const riskDataProvider = new RiskDataProvider({
  forecastProvider: forecastOrchestrator,
});

const riskOrchestrator = new RiskOrchestrator({
  riskDataProvider,
});

// ── Cache TTLs ────────────────────────────────────────────────────
const DASHBOARD_CACHE_TTL_MS = 2 * 60 * 1000;
const DAILY_CACHE_TTL_MS = 60 * 1000;
const CASHFLOW_CACHE_TTL_MS = 60 * 1000;
const RISK_CACHE_TTL_MS = 60 * 1000;

// Africa/Lagos today YYYY-MM-DD, not UTC
function lagosTodayStr() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Lagos',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

function daysAgoStr(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d - days);
  return [
    dt.getFullYear(),
    String(dt.getMonth() + 1).padStart(2, '0'),
    String(dt.getDate()).padStart(2, '0'),
  ].join('-');
}

function formatMoney(value) {
  const num = Number(value) || 0;
  const sign = num < 0 ? '-' : '';
  return `${sign}₦${Math.abs(num).toLocaleString('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

// ★ Canonical normalizer — makes both sources emit the same shape.
function normalizeLowStockItems(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .map(item => {
      if (!item) return null;
      const itemName = item.item_name ?? item.name ?? null;
      if (!itemName) return null;
      return {
        id: item.id ?? null,
        item_name: itemName,
        name: itemName,
        quantity: Number(item.quantity) || 0,
        reorder_level: Number(item.reorder_level ?? item.reorderLevel) || 5,
        base_unit: item.base_unit ?? item.baseUnit ?? 'units',
      };
    })
    .filter(Boolean);
}

router.use(authMiddleware);

router.get('/summary', async (req, res) => {
  try {
    const userId = req.user.id;
    const businessId = req.user.businessId;
    const role = req.user.role;

    if (!userId || !businessId) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required',
      });
    }

    // v15: reversal KPI fix, discard v14 cache
    const cacheKey = `aicfo:dashboard:${businessId}:daily:v15`;

    const data = await cacheService.getOrSet(
      cacheKey,
      () => fetchDashboardData({ userId, businessId, role }),
      DASHBOARD_CACHE_TTL_MS
    );

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    res.json({
      success: true,
      data,
      cached: cacheService.get(cacheKey, { allowStale: true })?.isStale === false,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    console.error('❌ [Dashboard] Error:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to load dashboard',
      stack: process.env.NODE_ENV === 'development' ? error.stack : undefined,
    });
  }
});

router.post('/health-check', (req, res) => {
  const stats = cacheService.getStats();
  res.json({
    success: true,
    message: 'Dashboard service is running',
    cacheStats: stats,
    timestamp: new Date().toISOString(),
  });
});

async function fetchDashboardData({ userId, businessId, role }) {
  const todayStr = lagosTodayStr();
  const startDateStr = daysAgoStr(todayStr, 30);

  const dailyKey = `aicfo:daily:${businessId}:${todayStr}:v2`;
  const cashFlowKey = `aicfo:cashflow:${businessId}:${todayStr}`;
  const riskKey = `aicfo:risk:${businessId}`;

  const [
    dailyResult,
    analyticsResult,
    riskResult,
    debtorsTotalRaw,
    creditorsTotalRaw,
    inventorySummary,
    cashFlowResult,
    activeProjectsRaw,
    todayInvoicesRaw,
    cashFlowTodayRaw,
    studentsActiveRaw,
  ] = await Promise.allSettled([
    cacheService.getOrSet(
      dailyKey,
      () => dailyReportService.generate({ userId, businessId, date: todayStr }),
      DAILY_CACHE_TTL_MS
    ),
    analyticsProvider.generateAnalytics({
      userId,
      businessId,
      startDate: startDateStr,
      endDate: todayStr,
      periodType: 'monthly',
    }),
    cacheService.getOrSet(
      riskKey,
      () => riskOrchestrator.assess({ userId, businessId, data: {} }),
      RISK_CACHE_TTL_MS
    ),
    debtorRepo.getTotalOutstanding(businessId),
    creditorRepo.getTotalOutstanding(businessId),
    inventoryRepo.getSummary(businessId),
    cacheService.getOrSet(
      cashFlowKey,
      () => cashFlowService.generate({
        userId,
        businessId,
        startDate: '2000-01-01',
        endDate: todayStr,
      }),
      CASHFLOW_CACHE_TTL_MS
    ),
    projectRepo.countByBusinessId(businessId, { status: 'ACTIVE' }),
    invoiceRepo.countByBusinessId(businessId, { fromDate: todayStr, toDate: todayStr }),
    paymentRepo.getCashFlowForDate(businessId, todayStr),
    studentRepo.countActive(businessId),
  ]);

  const daily = dailyResult.status === 'fulfilled' ? dailyResult.value : null;
  const analytics = analyticsResult.status === 'fulfilled' ? analyticsResult.value : null;
  const risk = riskResult.status === 'fulfilled' ? riskResult.value : null;
  const cashFlow = cashFlowResult.status === 'fulfilled' ? cashFlowResult.value : null;

  const debtorsTotal = debtorsTotalRaw.status === 'fulfilled' ? Number(debtorsTotalRaw.value) || 0 : 0;
  const creditorsTotal = creditorsTotalRaw.status === 'fulfilled' ? Number(creditorsTotalRaw.value) || 0 : 0;
  const inventorySummaryData = inventorySummary.status === 'fulfilled' ? inventorySummary.value || {} : {};
  const activeProjects = activeProjectsRaw.status === 'fulfilled' ? Number(activeProjectsRaw.value) || 0 : 0;
  const todayInvoices = todayInvoicesRaw.status === 'fulfilled' ? Number(todayInvoicesRaw.value) || 0 : 0;
  const cashFlowToday = cashFlowTodayRaw.status === 'fulfilled' ? cashFlowTodayRaw.value || { cashIn: 0, cashOut: 0 } : { cashIn: 0, cashOut: 0 };
  const studentsActive = studentsActiveRaw.status === 'fulfilled' ? Number(studentsActiveRaw.value) || 0 : 0;

  const snapshot = analytics?.snapshot || {};
  const reportData = analytics?.reportData || {};
  const report = reportData?.report || {};
  const monthly = report?.monthly || {};
  const metrics = reportData?.metrics || {};

  const today = daily?.today || {};

  const todayRevenue = Number(today.revenue ?? 0);
  const todaySalesCount = Number(today.salesCount ?? 0);
  const todayReversalsCount = Number(today.reversalsCount ?? 0);
  const todayReversalAmount = Number(today.reversalAmount ?? 0);
  const todayExpenses = Number(today.expenses ?? 0);
  const todayProfit = Number(today.netProfit ?? 0);
  const todayNetMargin = Number(today.netMargin ?? 0);

  const inventoryTotal = Number(
    inventorySummaryData.total_cost_value ??
    inventorySummaryData.totalCostValue ??
    inventorySummaryData.totalValue ??
    metrics.inventory ?? 0
  );

  const lowStockCount = Number(
    inventorySummaryData.lowStockCount ??
    inventorySummaryData.low_stock_count ??
    today.inventory?.lowStockCount ?? 0
  );

  const fromRepo = normalizeLowStockItems(inventorySummaryData.lowStockItems);
  const fromDaily = normalizeLowStockItems(today.inventory?.lowStockItems);

  const seenNames = new Set();
  const lowStockItems = [];
  for (const item of [...fromRepo, ...fromDaily]) {
    const key = item.item_name.toLowerCase();
    if (seenNames.has(key)) continue;
    seenNames.add(key);
    lowStockItems.push(item);
  }

  const cashCurrent = Number(cashFlow?.closingCash ?? cashFlow?.summary?.closingCash ?? 0);

  const healthObj = analytics?.health || snapshot?.health || {};
  const healthScore = Number(healthObj.score ?? healthObj.overallScore ?? 0);
  const healthStatus = healthObj.status || healthObj.overallStatus || 'NEUTRAL';

  const topRisks = (risk?.risks?.all || [])
    .filter((r) => r.severity === 'CRITICAL' || r.severity === 'HIGH')
    .slice(0, 3)
    .map((r) => ({
      type: r.type,
      title: r.title,
      severity: r.severity,
      score: r.score,
      description: r.description,
      recommendation: r.recommendation,
    }));

  const topDecisions = [];

  const forecast = {
    revenue: { forecast: 0, confidence: 0 },
    profit: { forecast: 0, confidence: 0 },
    cashFlow: { forecast: 0, confidence: 0 },
  };

  const kpiResponse = {
    revenue: {
      today: todayRevenue,
      month: Number(monthly.revenue ?? 0),
      growth: 0,
      reversalAmountToday: todayReversalAmount,
      formatted: formatMoney(todayRevenue),
      label: 'Revenue Today',
    },
    profit: {
      today: todayProfit,
      month: Number(monthly.netProfit ?? 0),
      margin: Math.round(todayNetMargin * 100) / 100,
      formatted: formatMoney(todayProfit),
      label: 'Profit Today',
    },
    cash: {
      current: cashCurrent,
      flow: cashCurrent,
      formatted: formatMoney(cashCurrent),
      label: 'Cash Position',
    },
    cash_in: {
      today: Number(cashFlowToday.cashIn) || 0,
      formatted: formatMoney(cashFlowToday.cashIn || 0),
      label: 'Cash Received Today',
    },
    cash_out: {
      today: Number(cashFlowToday.cashOut) || 0,
      formatted: formatMoney(cashFlowToday.cashOut || 0),
      label: 'Cash Paid Today',
    },
    receivables: {
      total: debtorsTotal,
      overdue: 0,
      formatted: formatMoney(debtorsTotal),
      label: 'Debtors Owed',
    },
    payables: {
      total: creditorsTotal,
      overdue: 0,
      formatted: formatMoney(creditorsTotal),
      label: 'You Owe',
    },
    debtors: {
      total: debtorsTotal,
      overdue: 0,
      formatted: formatMoney(debtorsTotal),
      label: 'Debtors Owed',
    },
    creditors: {
      total: creditorsTotal,
      overdue: 0,
      formatted: formatMoney(creditorsTotal),
      label: 'You Owe',
    },
    inventory: {
      total: inventoryTotal,
      lowStock: lowStockCount,
      lowStockItems,
      formatted: formatMoney(inventoryTotal),
      label: 'Inventory Value',
    },
    expenses: {
      today: todayExpenses,
      month: Number(monthly.expenses ?? 0),
      formatted: formatMoney(todayExpenses),
      label: 'Expenses Today',
    },
    sales: {
      today: todaySalesCount,
      reversalsToday: todayReversalsCount,
      reversalAmountToday: todayReversalAmount,
      month: null,
      growth: 0,
      label: 'Sales Today',
    },
    projects: {
      active: activeProjects,
      formatted: String(activeProjects),
      label: 'Active Projects',
    },
    invoices: {
      today: todayInvoices,
      month: null,
      growth: 0,
      formatted: String(todayInvoices),
      label: 'Invoices Today',
    },
    students: {
      total: studentsActive,
      formatted: String(studentsActive),
      label: 'Total Students',
    },
  };

  if (role === 'CASHIER') {
    kpiResponse.revenue = { today: 0, month: 0, growth: 0, reversalAmountToday: 0, formatted: '₦0.00', label: 'Revenue Today' };
    kpiResponse.profit = { today: 0, month: 0, margin: 0, formatted: '₦0.00', label: 'Profit Today' };
    kpiResponse.cash_out = { today: 0, formatted: '₦0.00', label: 'Cash Paid Today' };
    kpiResponse.expenses = { today: 0, month: 0, formatted: '₦0.00', label: 'Expenses Today' };
    kpiResponse.cash = { current: 0, flow: 0, formatted: '₦0.00', label: 'Cash Position' };
    kpiResponse.payables = { total: 0, overdue: 0, formatted: '₦0.00', label: 'You Owe' };
    kpiResponse.creditors = { total: 0, overdue: 0, formatted: '₦0.00', label: 'You Owe' };
  }

  return {
    kpis: kpiResponse,
    healthScore: {
      score: healthScore,
      status: healthStatus,
      label: healthStatus,
    },
    topRisks,
    topDecisions,
    forecast,
    period: {
      startDate: todayStr,
      endDate: todayStr,
      label: 'Today',
    },
    metadata: {
      userId,
      businessId,
      generatedAt: new Date().toISOString(),
      source: 'cashflow+daily+analytics+risk+repos+projects+invoices+cashinout+students',
      version: '2.9.5',
    },
  };
}

module.exports = router;