// src/application/services/reports/DailyReportService.js
// v2.5.0 — Sale void/reversal aware (migration 045): reversal clones
//          (is_reversal, negative amounts) net in top customers/products,
//          salesCount is net (+1 sale, -1 reversal), key transactions
//          label reversals SALE_REVERSAL. VOIDED sales never reach here
//          (SaleRepository.findByDateRange is effective).
// v2.4.0-prod — Adds cashReceivedToday / cashPaidToday.
//               Revenue and other-income come from RevenueCalculator.
//               Business-scoped throughout. No silent swallows.

const RevenueCalculator = require('./calculators/RevenueCalculator');
const CogsCalculator = require('./calculators/CogsCalculator');
const ProfitCalculator = require('./calculators/ProfitCalculator');
const CashCalculator = require('./calculators/CashCalculator');
const ARCalculator = require('./calculators/ARCalculator');
const APCalculator = require('./calculators/APCalculator');
const InventoryCalculator = require('./calculators/InventoryCalculator');
const ComparisonCalculator = require('./calculators/ComparisonCalculator');

class DailyReportService {
    constructor({
        saleRepository,
        purchaseRepository,
        expenseRepository,
        incomeRepository,
        debtorRepository,
        creditorRepository,
        inventoryRepository,
        paymentRepository,
        revenueCalculator = null,
        cogsCalculator = null,
        profitCalculator = null,
        cashCalculator = null,
        arCalculator = null,
        apCalculator = null,
        inventoryCalculator = null,
        comparisonCalculator = null,
    }) {
        this.saleRepository = saleRepository;
        this.purchaseRepository = purchaseRepository;
        this.expenseRepository = expenseRepository;
        this.incomeRepository = incomeRepository;
        this.debtorRepository = debtorRepository;
        this.creditorRepository = creditorRepository;
        this.inventoryRepository = inventoryRepository;
        this.paymentRepository = paymentRepository;

        this.revenueCalculator = revenueCalculator || new RevenueCalculator({
            saleRepository: this.saleRepository,
            incomeRepository: this.incomeRepository,
        });
        this.cogsCalculator = cogsCalculator || new CogsCalculator({ saleRepository: this.saleRepository });
        this.profitCalculator = profitCalculator || new ProfitCalculator({
            saleRepository: this.saleRepository,
            expenseRepository: this.expenseRepository,
            incomeRepository: this.incomeRepository,
        });
        this.cashCalculator = cashCalculator || new CashCalculator({ paymentRepository: this.paymentRepository });
        this.arCalculator = arCalculator || new ARCalculator({ debtorRepository: this.debtorRepository });
        this.apCalculator = apCalculator || new APCalculator({ creditorRepository: this.creditorRepository });
        this.inventoryCalculator = inventoryCalculator || new InventoryCalculator({ inventoryRepository: this.inventoryRepository });
        this.comparisonCalculator = comparisonCalculator || new ComparisonCalculator();
    }

    _safeArray(result) {
        return Array.isArray(result) ? result : [];
    }

    _safeNumber(value) {
        const num = Number(value);
        return isNaN(num) ? 0 : num;
    }

    /**
     * Aggregate Top 5 Customers by revenue from sales
     */
    _getTopCustomers(sales, limit = 5) {
        const map = {};

        for (const sale of sales) {
            const name = (sale.customer_name || 'Walk-in Customer').trim();
            if (!map[name]) {
                map[name] = {
                    name,
                    totalRevenue: 0,
                    totalQuantity: 0,
                    salesCount: 0,
                };
            }
            map[name].totalRevenue += this._safeNumber(sale.total_price);
            map[name].totalQuantity += this._safeNumber(sale.quantity);
            map[name].salesCount += sale.is_reversal ? -1 : 1;
        }

        return Object.values(map)
            .sort((a, b) => b.totalRevenue - a.totalRevenue)
            .slice(0, limit)
            .map((c, index) => ({
                rank: index + 1,
                name: c.name,
                totalRevenue: Math.round(c.totalRevenue * 100) / 100,
                totalQuantity: c.totalQuantity,
                salesCount: c.salesCount,
            }));
    }

    /**
     * Aggregate Top 5 Products by quantity sold (and revenue)
     */
    _getTopProducts(sales, limit = 5) {
        const map = {};

        for (const sale of sales) {
            if (sale.items && Array.isArray(sale.items) && sale.items.length > 0) {
                for (const item of sale.items) {
                    const name = (item.name || item.itemName || 'Unknown Product').trim();
                    if (!map[name]) {
                        map[name] = {
                            name,
                            quantitySold: 0,
                            totalRevenue: 0,
                            salesCount: 0,
                        };
                    }
                    const qty = this._safeNumber(item.quantity);
                    const price = this._safeNumber(item.sellingPrice || item.unitPrice || item.unit_price);
                    map[name].quantitySold += qty;
                    map[name].totalRevenue += qty * price;
                    map[name].salesCount += sale.is_reversal ? -1 : 1;
                }
            } else {
                const name = (sale.item_name || 'Unknown Product').trim();
                if (!map[name]) {
                    map[name] = {
                        name,
                        quantitySold: 0,
                        totalRevenue: 0,
                        salesCount: 0,
                    };
                }
                map[name].quantitySold += this._safeNumber(sale.quantity);
                map[name].totalRevenue += this._safeNumber(sale.total_price);
                map[name].salesCount += sale.is_reversal ? -1 : 1;
            }
        }

        return Object.values(map)
            .sort((a, b) => b.quantitySold - a.quantitySold || b.totalRevenue - a.totalRevenue)
            .slice(0, limit)
            .map((p, index) => ({
                rank: index + 1,
                name: p.name,
                quantitySold: p.quantitySold,
                totalRevenue: Math.round(p.totalRevenue * 100) / 100,
                salesCount: p.salesCount,
            }));
    }

    async generate({ userId, businessId, date }) {
        if (!businessId) throw new Error('DailyReportService: businessId is required');

        const targetDate = date ? new Date(date) : new Date();
        const dateStr = targetDate.toISOString().split('T')[0];

        const prevDate = new Date(targetDate);
        prevDate.setDate(prevDate.getDate() - 1);
        const prevDateStr = prevDate.toISOString().split('T')[0];

        // ===== TODAY =====
        const todayRevenue = await this.revenueCalculator.calculate({
            userId, businessId,
            startDate: dateStr, endDate: dateStr,
        });

        const todayCogs = await this.cogsCalculator.calculate({
            userId, businessId,
            startDate: dateStr, endDate: dateStr,
        });

        // Expenses only — used for the P&L line and key-transactions list.
        const todayExpensesList = this._safeArray(
            await this.expenseRepository.findByDateRange(businessId, dateStr, dateStr)
        );

        const todayTotalExpenses = todayExpensesList.reduce((s, e) => s + this._safeNumber(e.amount), 0);
        const todayPureSales = this._safeNumber(todayRevenue.salesRevenue ?? todayRevenue.totalRevenue);
        const todayOtherIncome = this._safeNumber(todayRevenue.otherRevenue);
        const todayCombinedRevenue = todayPureSales + todayOtherIncome;

        const todayProfit = await this.profitCalculator.calculate({
            userId, businessId,
            startDate: dateStr, endDate: dateStr,
            revenueData: { totalRevenue: todayPureSales },
            cogsData: { totalCogs: todayCogs.totalCogs },
            expenseData: { total: todayTotalExpenses },
            incomeData: { total: todayOtherIncome },
        });

        const todayCash = await this.cashCalculator.calculate({
            userId, businessId,
            startDate: dateStr, endDate: dateStr,
        });

        // NEW: cash received and paid today, from the payments ledger
        const todayCashFlow = await this.paymentRepository.getCashFlowForDate(businessId, dateStr);

        const todayAr = await this.arCalculator.calculate({
            userId, businessId, asAtDate: dateStr,
        });

        const todayAp = await this.apCalculator.calculate({
            userId, businessId, asAtDate: dateStr,
        });

        const todayInventory = await this.inventoryCalculator.calculate({
            userId, businessId,
            includeDetails: false,
            lowStockThreshold: 5,
        });

        // ===== DEBTORS & CREDITORS =====
        const activeDebtors = await this.debtorRepository.findActive(businessId);
        const debtorSummary = await this.debtorRepository.getSummary(businessId);

        const activeCreditors = await this.creditorRepository.findActive(businessId);
        const creditorSummary = await this.creditorRepository.getSummary(businessId);

        const debtorsData = {
            count: debtorSummary.active_count || 0,
            totalAmount: debtorSummary.total_outstanding || 0,
            top5: activeDebtors.slice(0, 5).map(d => ({
                name: d.customer_name || 'Unknown',
                amount: d.balance_remaining || 0,
            })),
        };

        const creditorsData = {
            count: creditorSummary.active_count || 0,
            totalAmount: creditorSummary.total_outstanding || 0,
            top5: activeCreditors.slice(0, 5).map(c => ({
                name: c.supplier_name || 'Unknown',
                amount: c.balance_remaining || 0,
            })),
        };

        // ===== YESTERDAY =====
        const prevRevenue = await this.revenueCalculator.calculate({
            userId, businessId,
            startDate: prevDateStr, endDate: prevDateStr,
        });

        const prevCogs = await this.cogsCalculator.calculate({
            userId, businessId,
            startDate: prevDateStr, endDate: prevDateStr,
        });

        const prevExpensesList = this._safeArray(
            await this.expenseRepository.findByDateRange(businessId, prevDateStr, prevDateStr)
        );

        const prevTotalExpenses = prevExpensesList.reduce((s, e) => s + this._safeNumber(e.amount), 0);
        const prevPureSales = this._safeNumber(prevRevenue.salesRevenue ?? prevRevenue.totalRevenue);
        const prevOtherIncome = this._safeNumber(prevRevenue.otherRevenue);
        const prevCombinedRevenue = prevPureSales + prevOtherIncome;

        const prevProfit = await this.profitCalculator.calculate({
            userId, businessId,
            startDate: prevDateStr, endDate: prevDateStr,
            revenueData: { totalRevenue: prevPureSales },
            cogsData: { totalCogs: prevCogs.totalCogs },
            expenseData: { total: prevTotalExpenses },
            incomeData: { total: prevOtherIncome },
        });

        // ===== COMPARISON =====
        const revenueComparison = this.comparisonCalculator.compareValues(
            todayCombinedRevenue, prevCombinedRevenue, 'Revenue'
        );
        const profitComparison = this.comparisonCalculator.compareValues(
            todayProfit.netProfit || 0, prevProfit.netProfit || 0, 'Net Profit'
        );

        // ===== TRANSACTIONS =====
        const todaySales = this._safeArray(
            await this.saleRepository.findByDateRange(businessId, dateStr, dateStr)
        );
        const todayPurchases = this._safeArray(
            await this.purchaseRepository.findByDateRange(businessId, dateStr, dateStr)
        );

        const keyTransactions = [
            ...todaySales.map(s => ({
                type: s.is_reversal ? 'SALE_REVERSAL' : 'SALE',
                description: s.is_reversal
                    ? `Reversal: ${s.item_name || 'Sale'}`
                    : s.item_name || 'Sale',
                amount: this._safeNumber(s.total_price),
                date: s.sale_date || dateStr,
            })),
            ...todayRevenue.incomes.map(i => ({
                type: 'INCOME',
                description: i.source || 'Income',
                amount: this._safeNumber(i.amount),
                date: i.created_at || dateStr,
            })),
            ...todayExpensesList.map(e => ({
                type: 'EXPENSE',
                description: e.category || 'Expense',
                amount: this._safeNumber(e.amount),
                date: e.created_at || dateStr,
            })),
            ...todayPurchases.map(p => ({
                type: 'PURCHASE',
                description: p.item_name || 'Purchase',
                amount: this._safeNumber(p.total_cost),
                date: p.purchase_date || dateStr,
            })),
        ].sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 10);

        const todayPurchasesTotal = todayPurchases.reduce(
            (s, p) => s + this._safeNumber(p.total_cost), 0
        );

        // ===== TOP 5 =====
        const topCustomers = this._getTopCustomers(todaySales, 5);
        const topProducts = this._getTopProducts(todaySales, 5);

        return {
            date: dateStr,
            previousDate: prevDateStr,
            today: {
                revenue: todayCombinedRevenue,
                salesCount: todaySales.reduce(
                    (n, s) => n + (s.is_reversal ? -1 : 1), 0
                ),
                cogs: todayCogs.totalCogs || 0,
                grossProfit: todayProfit.grossProfit || 0,
                grossMargin: todayProfit.grossMargin || 0,
                expenses: todayTotalExpenses,
                netProfit: todayProfit.netProfit || 0,
                netMargin: todayProfit.netMargin || 0,
                purchases: todayPurchasesTotal,
                income: todayOtherIncome,
                cashReceivedToday: todayCashFlow.cashIn || 0,
                cashPaidToday: todayCashFlow.cashOut || 0,
                cash: {
                    opening: todayCash.openingCash || 0,
                    closing: todayCash.closingCash || 0,
                },
                receivables: {
                    outstanding: todayAr.totalOutstanding || 0,
                    overdue: todayAr.overdueAmount || 0,
                },
                payables: {
                    outstanding: todayAp.totalOutstanding || 0,
                    overdue: todayAp.overdueAmount || 0,
                },
                inventory: {
                    totalItems: todayInventory.totalItems || 0,
                    totalValue: todayInventory.totalCostValue || 0,
                    lowStockCount: todayInventory.lowStockCount || 0,
                    lowStockItems: todayInventory.lowStockItems || [],
                },
            },
            comparison: {
                revenueChange: revenueComparison.percentageChange,
                netProfitChange: profitComparison.percentageChange,
                revenueAbsoluteChange: revenueComparison.absoluteChange,
                netProfitAbsoluteChange: profitComparison.absoluteChange,
                previousDay: {
                    revenue: prevCombinedRevenue,
                    grossProfit: prevProfit.grossProfit || 0,
                    netProfit: prevProfit.netProfit || 0,
                    expenses: prevTotalExpenses,
                    purchases: 0,
                },
            },
            alerts: {
                lowStock: (todayInventory.lowStockCount || 0) > 0,
                overdueReceivables: (todayAr.overdueAmount || 0) > 0,
                negativeProfit: (todayProfit.netProfit || 0) < 0,
            },
            transactions: keyTransactions,
            debtors: debtorsData,
            creditors: creditorsData,
            topCustomers,
            topProducts,
        };
    }
}

module.exports = DailyReportService;