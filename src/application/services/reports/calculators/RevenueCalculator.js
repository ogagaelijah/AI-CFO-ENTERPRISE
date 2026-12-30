// src/application/services/reports/calculators/RevenueCalculator.js
// v2.2.0 — Reversal aware: negative reversal clones net into
//          salesRevenue (was filtered out by total_price > 0).
//          salesCount counts non-reversal sales only, reversals
//          reported separately: reversalsCount, reversalAmount,
//          grossSalesRevenue.
// v2.1.0-prod — Fixed repository method call.

/**
 * RevenueCalculator - Single source of truth for revenue calculations
 *
 * Returns separate buckets so callers can decide how to combine them:
 * - salesRevenue      : sum of sales.total_price, reversals netted
 * - grossSalesRevenue : sum of positive sales only, before reversals
 * - reversalAmount    : sum of reversal total_price (negative)
 * - otherRevenue      : sum of income.amount (non-operating)
 * - totalRevenue      : salesRevenue + otherRevenue
 */
class RevenueCalculator {
    constructor({ saleRepository, incomeRepository = null }) {
        this.saleRepository = saleRepository;
        this.incomeRepository = incomeRepository;
    }

    _safeNumber(value) {
        const num = Number(value);
        return isNaN(num) ? 0 : num;
    }

    _round2(value) {
        return Math.round(this._safeNumber(value) * 100) / 100;
    }

    _isReversal(sale) {
        return Boolean(sale?.is_reversal) || this._safeNumber(sale?.total_price) < 0;
    }

    async calculate({ userId, businessId, startDate, endDate, groupBy = null }) {
        if (!businessId) {
            throw new Error('RevenueCalculator: businessId is required');
        }
        if (!startDate || !endDate) {
            throw new Error('RevenueCalculator: startDate and endDate are required');
        }

        let sales = [];
        try {
            sales = await this.saleRepository.findByDateRange(
                businessId,
                startDate,
                endDate
            );
            sales = Array.isArray(sales) ? sales : [];
        } catch (error) {
            console.warn('⚠️ RevenueCalculator: Could not fetch sales:', error.message);
            sales = [];
        }

        let incomes = [];
        if (this.incomeRepository) {
            const incomesRaw = await this.incomeRepository.findByDateRange(
                businessId,
                startDate,
                endDate
            );
            incomes = Array.isArray(incomesRaw) ? incomesRaw : [];
        }

        const reversalSales = sales.filter((s) => this._isReversal(s));
        const normalSales = sales.filter((s) => !this._isReversal(s));
        const positiveSales = normalSales.filter(
            (s) => this._safeNumber(s.total_price) > 0
        );

        const grossSalesRevenue = this._round2(
            positiveSales.reduce(
                (sum, s) => sum + this._safeNumber(s.total_price),
                0
            )
        );

        const reversalAmount = this._round2(
            reversalSales.reduce(
                (sum, s) => sum + this._safeNumber(s.total_price),
                0
            )
        );

        // Net sales revenue: reversals reduce revenue on reversal date
        const salesRevenue = this._round2(grossSalesRevenue + reversalAmount);

        const otherRevenue = this._round2(
            incomes.reduce((sum, i) => sum + this._safeNumber(i.amount), 0)
        );

        const totalRevenue = this._round2(salesRevenue + otherRevenue);

        // Sale count: non-reversal only, reversals separate
        const salesCount = normalSales.length;
        const reversalsCount = reversalSales.length;
        const validSalesCount = positiveSales.length;

        const totalUnits = sales.reduce(
            (sum, s) => sum + this._safeNumber(s.quantity),
            0
        );

        const averageSaleValue =
            validSalesCount > 0
                ? this._round2(grossSalesRevenue / validSalesCount)
                : 0;

        let breakdown = null;
        if (groupBy === 'product') {
            breakdown = this._groupByProduct(sales);
        } else if (groupBy === 'customer') {
            breakdown = this._groupByCustomer(sales);
        }

        return {
            salesRevenue,
            grossSalesRevenue,
            reversalAmount,
            reversalsCount,
            otherRevenue,
            totalRevenue,
            salesCount,
            validSalesCount,
            totalUnits,
            averageSaleValue,
            breakdown,
            sales,
            incomes,
        };
    }

    _groupByProduct(sales) {
        const productMap = {};
        for (const sale of sales) {
            const key = sale.item_name || 'Unknown';
            const revenue = this._safeNumber(sale.total_price);
            const quantity = this._safeNumber(sale.quantity);
            const isReversal = this._isReversal(sale);

            if (!productMap[key]) {
                productMap[key] = {
                    revenue: 0,
                    units: 0,
                    count: 0,
                    reversalsCount: 0,
                };
            }
            productMap[key].revenue += revenue;
            productMap[key].units += quantity;
            if (isReversal) productMap[key].reversalsCount += 1;
            else productMap[key].count += 1;
        }

        return Object.entries(productMap)
            .map(([name, data]) => ({
                name,
                ...data,
                revenue: this._round2(data.revenue),
                averagePrice: data.units > 0 ? data.revenue / data.units : 0,
            }))
            .sort((a, b) => b.revenue - a.revenue);
    }

    _groupByCustomer(sales) {
        const customerMap = {};
        for (const sale of sales) {
            const key = sale.customer_name || 'Unknown';
            const revenue = this._safeNumber(sale.total_price);
            const isReversal = this._isReversal(sale);

            if (!customerMap[key]) {
                customerMap[key] = {
                    revenue: 0,
                    count: 0,
                    reversalsCount: 0,
                };
            }
            customerMap[key].revenue += revenue;
            if (isReversal) customerMap[key].reversalsCount += 1;
            else customerMap[key].count += 1;
        }

        return Object.entries(customerMap)
            .map(([name, data]) => ({
                name,
                ...data,
                revenue: this._round2(data.revenue),
                averageOrder: data.count > 0 ? data.revenue / data.count : 0,
            }))
            .sort((a, b) => b.revenue - a.revenue);
    }
}

module.exports = RevenueCalculator;