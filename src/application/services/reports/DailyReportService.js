// src/application/services/reports/DailyReportService.js
// v2.5.1 — Reversal correction: salesCount counts non-reversal
//          sales only (was net -1 per reversal), reversals shown
//          separately: reversalsCount, reversalAmount.
//          Revenue nets reversal via RevenueCalculator v2.2.0.
//          Date string preserved, no UTC shift.
// v2.5.0 — Sale void/reversal aware (migration 045).
// v2.4.0-prod — Adds cashReceivedToday / cashPaidToday.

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

    _isReversal(sale) {
        return Boolean(sale?.is_reversal) || this._safeNumber(sale?.total_price) < 0;
    }

    _dateStr(date) {
        if (!date) {
            const now = new Date();
            return [
                now.getFullYear(),
                String(now.getMonth() + 1).padStart(2, '0'),
                String(now.getDate()).padStart(2, '0'),
            ].join('-');
        }
        if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date)) {
            return date.slice(0, 10);
        }
        const d = new Date(date);
        return [
            d.getFullYear(),
            String(d.getMonth() + 1).padStart(2, '0'),
            String(d.getDate()).padStart(2, '0'),
        ].join('-');
    }

    _prevDateStr(dateStr) {
        const [y, m, d] = dateStr.split('-').map(Number);
        const prev = new Date(y, m - 1, d - 1);
        return [
            prev.getFullYear(),
            String(prev.getMonth() + 1).padStart(2, '0'),
            String(prev.getDate()).padStart(2, '0'),
        ].join('-');
    }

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
                    reversalsCount: 0,
                };
            }
            map[name].totalRevenue += this._safeNumber(sale.total_price);
            map[name].totalQuantity += this._safeNumber(sale.quantity);
            if (this._isReversal(sale)) map[name].reversalsCount += 1;
            else map[name].salesCount += 1;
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
                reversalsCount: c.reversalsCount,
            }));
    }

    _getTopProducts(sales, limit = 5) {
        const map = {};

        for (const sale of sales) {
            const isReversal = this._isReversal(sale);
            if (sale.items && Array.isArray(sale.items) && sale.items.length > 0) {
                for (const item of sale.items) {
                    const name = (item.name || item.itemName || 'Unknown Product').trim();
                    if (!map[name]) {
                        map[name] = {
                            name,
                            quantitySold: 0,
                            totalRevenue: 0,
                            salesCount: 0,
                            reversalsCount: 0,
                        };
                    }
                    const qty = this._safeNumber(item.quantity);
                    const price = this._safeNumber(item.sellingPrice || item.unitPrice || item.unit_price);
                    map[name].quantitySold += qty;
                    map[name].totalRevenue += qty * price;
                    if (isReversal) map[name].reversalsCount += 1;
                    else map[name].salesCount += 1;
                }
            } else {
                const name = (sale.item_name || 'Unknown Product').trim();
                if (!map[name]) {
                    map[name] = {
                        name,
                        quantitySold: 0,
                        totalRevenue: 0,
                        salesCount: 0,
                        reversalsCount: 0,
                    };
                }
                map[name].quantitySold += this._safeNumber(sale.quantity);
                map[name].totalRevenue += this._safeNumber(sale.total_price);
                if (isReversal) map[name].reversalsCount += 1;
                else map[name].salesCount += 1;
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
                reversalsCount: p.reversalsCount,
            }));
    }

    async generate({ userId, businessId, date }) {
        if (!businessId) throw new Error('DailyReportService: businessId is required');

        const dateStr = this._dateStr(date);
        const prevDateStr = this._prevDateStr(dateStr);

        // ===== TODAY =====
        const todayRevenue = await this.revenueCalculator.calculate({
            userId, businessId,
            startDate: dateStr, endDate: dateStr,
        });

        const todayCogs = await this.cogsCalculator.calculate({
            userId, businessId,
            startDate: dateStr, endDate: dateStr,
        });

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

        const salesCount = todaySales.filter(s => !this._isReversal(s)).length;
        const reversalsCount = todaySales.filter(s => this._isReversal(s)).length;
        const reversalAmount = Math.round(
            todaySales
                .filter(s => this._isReversal(s))
                .reduce((sum, s) => sum + this._safeNumber(s.total_price), 0) * 100
        ) / 100;

        const keyTransactions = [
            ...todaySales.map(s => ({
                type: this._isReversal(s) ? 'SALE_REVERSAL' : 'SALE',
                description: this._isReversal(s)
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

        const topCustomers = this._getTopCustomers(todaySales, 5);
        const topProducts = this._getTopProducts(todaySales, 5);

        return {
            date: dateStr,
            previousDate: prevDateStr,
            today: {
                revenue: todayCombinedRevenue,
                salesRevenue: todayPureSales,
                grossSalesRevenue: this._safeNumber(todayRevenue.grossSalesRevenue),
                reversalAmount,
                salesCount,
                reversalsCount,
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