// src/infrastructure/database/sqlite/repositories/SaleRepository.js
// v3.8.2 — _reversalClone() also negates items[] quantity/total/cogs/profit,
//          so item-level aggregation (top products) nets on reversal.
// v3.8.1 — Adds markVoidedOrReversed(): guarded ACTIVE-only lifecycle transition.
// v3.8.0 — Sale void/reversal lifecycle (migration 045).
//          - Report-facing reads return EFFECTIVE sales:
//            findByDateRange: VOIDED excluded; REVERSED original kept in its
//              sale period + negative clone (is_reversal) in reversal period.
//            findByBusinessId/findByUserId/getStats/countByDateRange:
//              VOIDED and REVERSED excluded (all-time net = same, no fake rows).
//          - Raw reads unchanged: findById, findByClientId, paginated list,
//            countByBusinessId, findByBusinessIdSince (replica), filters,
//            findByCustomerId. List/detail/sync must see voided sales.
// v3.7.0 — M6 gate: offline-replica support.
//          - NEW findByBusinessIdSince(businessId, since, { limit, offset }) —
//            incremental pull on updated_at, cursor-safe ORDER BY updated_at ASC, id ASC.
//          - create() now sets updated_at explicitly (NOW()) — same as inventory/customer update.
//          - Preserves v3.6.0: base_qty / sold_unit / unit_multiplier in create + _hydrate,
//            Number() coercion, client_id + findByClientId, pagination, nextSaleNumber,
//            getStats/getSummary, filters, update (client_id immutable, updated_at bump).
// v3.6.0 — Adds base_qty, sold_unit, unit_multiplier to create() and _hydrate().
// v3.5.1 — Fixes clientId camelCase fallback in create(), makes client_id immutable in update().
// v3.5.0 — Adds client_id support for offline idempotency.
// v3.4.0 — Adds countByDateRange for accurate report sales counts.
// v3.3.0 — Adds pagination support: findByBusinessIdPaginated + countByBusinessId.
// v3.2.0 — Postgres async. Added nextSaleNumber(businessId).

const BaseRepository = require('./BaseRepository');

class SaleRepository extends BaseRepository {
    constructor() {
        super('sales');
    }

    _hydrate(row) {
        if (!row) return null;
        let items = [];
        if (row.items) {
            try {
                items = typeof row.items === 'string' ? JSON.parse(row.items) : row.items;
            } catch (e) {
                items = [];
            }
        }
        return {
            ...row,
            quantity: Number(row.quantity) || 0,
            total_price: Number(row.total_price) || 0,
            unit_price: Number(row.unit_price) || 0,
            unit_cost: Number(row.unit_cost) || 0,
            cogs: Number(row.cogs) || 0,
            gross_profit: Number(row.gross_profit) || 0,
            margin_percentage: Number(row.margin_percentage) || 0,
            amount_paid: Number(row.amount_paid) || 0,
            balance_remaining: Number(row.balance_remaining) || 0,
            base_qty: Number(row.base_qty) || 0,
            unit_multiplier: Number(row.unit_multiplier) || 1,
            lifecycle_status: row.lifecycle_status || 'ACTIVE',
            reversal_payment_id: row.reversal_payment_id != null
                ? Number(row.reversal_payment_id) : null,
            items,
        };
    }

    // Negative mirror of a reversed sale, dated at reversal time.
    // Lets every existing calculator net correctly with zero changes.
    _reversalClone(sale) {
        return {
            ...sale,
            id: -sale.id,
            original_sale_id: sale.id,
            is_reversal: true,
            sale_date: sale.reversed_at,
            quantity: -sale.quantity,
            base_qty: -sale.base_qty,
            total_price: -sale.total_price,
            cogs: -sale.cogs,
            gross_profit: -sale.gross_profit,
            amount_paid: -sale.amount_paid,
            balance_remaining: 0,
            items: (Array.isArray(sale.items) ? sale.items : []).map(item => ({
                ...item,
                quantity: -(Number(item.quantity) || 0),
                total: -(Number(item.total) || 0),
                cogs: -(Number(item.cogs) || 0),
                profit: -(Number(item.profit) || 0),
            })),
        };
    }

    async create(saleData) {
        const result = await this._query(
            `INSERT INTO sales (
                user_id, item_name, quantity, unit_price, total_price,
                customer_name, customer_id, customer_type, business_id,
                payment_status, amount_paid, balance_remaining, sale_date,
                unit_cost, cogs, gross_profit, margin_percentage,
                items, invoice_no, notes, client_id,
                base_qty, sold_unit, unit_multiplier, updated_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, NOW())
            RETURNING id`,
            [
                saleData.userId ?? saleData.user_id ?? null,
                saleData.item_name ?? saleData.itemName ?? null,
                saleData.quantity || 0,
                (saleData.unit_price ?? saleData.unitPrice) || 0,
                (saleData.total_price ?? saleData.totalPrice) || 0,
                saleData.customer_name ?? saleData.customerName ?? null,
                saleData.customer_id ?? saleData.customerId ?? null,
                (saleData.customer_type ?? saleData.customerType) || 'CUSTOMER',
                saleData.businessId ?? saleData.business_id ?? null,
                (saleData.payment_status ?? saleData.paymentStatus) || 'UNPAID',
                (saleData.amount_paid ?? saleData.amountPaid) || 0,
                (saleData.balance_remaining ?? saleData.balanceRemaining) || 0,
                saleData.sale_date ?? saleData.saleDate ?? new Date().toISOString(),
                (saleData.unit_cost ?? saleData.unitCost) || 0,
                saleData.cogs || 0,
                (saleData.gross_profit ?? saleData.grossProfit) || 0,
                (saleData.margin_percentage ?? saleData.marginPercentage) || 0,
                saleData.items ? JSON.stringify(saleData.items) : null,
                saleData.invoice_no ?? saleData.invoiceNo ?? null,
                saleData.notes || null,
                saleData.client_id ?? saleData.clientId ?? null,
                saleData.base_qty ?? saleData.baseQty ?? 0,
                saleData.sold_unit ?? saleData.soldUnit ?? 'Piece',
                saleData.unit_multiplier ?? saleData.unitMultiplier ?? 1,
            ]
        );
        return this.findById(result.rows[0].id);
    }

    async findById(id) {
        const result = await this._query('SELECT * FROM sales WHERE id = $1', [id]);
        return this._hydrate(result.rows[0] || null);
    }

    async findByClientId(businessId, clientId) {
        if (!clientId) return null;
        const result = await this._query(
            'SELECT * FROM sales WHERE business_id = $1 AND client_id = $2',
            [businessId, clientId]
        );
        return this._hydrate(result.rows[0] || null);
    }

    // ★ v3.7.0 — incremental pull for offline replica.
    //   Cursor-safe ordering (updated_at, id) on ties. Matches since on updated_at
    //   (mutation time), NOT sale_date (business date).
    //   Raw on purpose: replica must receive VOIDED/REVERSED status changes.
    async findByBusinessIdSince(businessId, since, { limit = 500, offset = 0 } = {}) {
        const result = await this._query(
            `SELECT * FROM sales
             WHERE business_id = $1 AND updated_at > $2
             ORDER BY updated_at ASC, id ASC
             LIMIT $3 OFFSET $4`,
            [businessId, since, limit, offset]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    // Effective: VOIDED/REVERSED excluded (all-time view, nets to zero).
    async findByBusinessId(businessId) {
        const result = await this._query(
            `SELECT * FROM sales
             WHERE business_id = $1 AND lifecycle_status = 'ACTIVE'
             ORDER BY sale_date DESC`,
            [businessId]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async findByBusinessIdPaginated(businessId, { limit, offset }) {
        const result = await this._query(
            `SELECT * FROM sales
             WHERE business_id = $1
             ORDER BY sale_date DESC, id DESC
             LIMIT $2 OFFSET $3`,
            [businessId, limit, offset]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async countByBusinessId(businessId) {
        const result = await this._query(
            'SELECT COUNT(*)::int AS count FROM sales WHERE business_id = $1',
            [businessId]
        );
        return result.rows[0]?.count || 0;
    }

    // Effective: VOIDED/REVERSED excluded.
    async findByUserId(userId) {
        const result = await this._query(
            `SELECT * FROM sales
             WHERE user_id = $1 AND lifecycle_status = 'ACTIVE'
             ORDER BY sale_date DESC`,
            [userId]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    // Effective, period-correct:
    //   VOIDED never appears. REVERSED original appears in its sale period,
    //   negative clone appears in the reversal period.
    async findByDateRange(businessId, startDate, endDate) {
        const result = await this._query(
            `SELECT *,
                (DATE(sale_date) >= DATE($2) AND DATE(sale_date) <= DATE($3)) AS _in_sale_range,
                (lifecycle_status = 'REVERSED'
                 AND DATE(reversed_at) >= DATE($2)
                 AND DATE(reversed_at) <= DATE($3)) AS _in_reversal_range
             FROM sales
             WHERE business_id = $1
               AND (
                    (lifecycle_status <> 'VOIDED'
                     AND DATE(sale_date) >= DATE($2)
                     AND DATE(sale_date) <= DATE($3))
                 OR (lifecycle_status = 'REVERSED'
                     AND DATE(reversed_at) >= DATE($2)
                     AND DATE(reversed_at) <= DATE($3))
               )
             ORDER BY sale_date DESC`,
            [businessId, startDate, endDate]
        );

        const out = [];
        for (const row of result.rows) {
            const sale = this._hydrate(row);
            const inSaleRange = row._in_sale_range === true;
            const inReversalRange = row._in_reversal_range === true;
            delete sale._in_sale_range;
            delete sale._in_reversal_range;
            if (inSaleRange && sale.lifecycle_status !== 'VOIDED') out.push(sale);
            if (inReversalRange) out.push(this._reversalClone(sale));
        }
        return out.sort((a, b) => new Date(b.sale_date) - new Date(a.sale_date));
    }

    // Effective count: +1 per non-voided sale in range, -1 per reversal in range.
    async countByDateRange(businessId, startDate, endDate) {
        const result = await this._query(
            `SELECT COALESCE(SUM(
                (CASE WHEN lifecycle_status <> 'VOIDED'
                       AND DATE(sale_date) >= DATE($2)
                       AND DATE(sale_date) <= DATE($3) THEN 1 ELSE 0 END)
              + (CASE WHEN lifecycle_status = 'REVERSED'
                       AND DATE(reversed_at) >= DATE($2)
                       AND DATE(reversed_at) <= DATE($3) THEN -1 ELSE 0 END)
             ), 0)::int AS count
             FROM sales
             WHERE business_id = $1`,
            [businessId, startDate, endDate]
        );
        return result.rows[0]?.count || 0;
    }

    async findByCustomerId(businessId, customerId) {
        const result = await this._query(
            `SELECT * FROM sales
             WHERE business_id = $1 AND customer_id = $2
             ORDER BY sale_date DESC`,
            [businessId, customerId]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async findByBusinessIdWithFilters(businessId, filters = {}) {
        let sql = 'SELECT * FROM sales WHERE business_id = $1';
        const params = [businessId];
        let i = 2;

        if (filters.startDate && filters.endDate) {
            sql += ` AND DATE(sale_date) >= DATE($${i++}) AND DATE(sale_date) <= DATE($${i++})`;
            params.push(filters.startDate, filters.endDate);
        }
        if (filters.paymentStatus) {
            sql += ` AND payment_status = $${i++}`;
            params.push(filters.paymentStatus);
        }

        sql += ' ORDER BY sale_date DESC, id DESC';

        if (filters.limit) {
            sql += ` LIMIT $${i++}`;
            params.push(filters.limit);
            if (filters.offset) {
                sql += ` OFFSET $${i++}`;
                params.push(filters.offset);
            }
        }

        const result = await this._query(sql, params);
        return result.rows.map(row => this._hydrate(row));
    }

    async nextSaleNumber(businessId) {
        const result = await this._query(
            `SELECT invoice_no
             FROM sales
             WHERE business_id = $1
               AND invoice_no ~ '^SALE-[0-9]+$'
             ORDER BY CAST(SUBSTRING(invoice_no FROM 6) AS INTEGER) DESC
             LIMIT 1`,
            [businessId]
        );
        const last = result.rows[0]?.invoice_no;
        const lastNum = last ? parseInt(last.slice(5), 10) : 0;
        const next = lastNum + 1;
        return `SALE-${String(next).padStart(4, '0')}`;
    }

    // Effective: ACTIVE only. VOIDED excluded, REVERSED nets to zero.
    async getStats(businessId) {
        const result = await this._query(
            `SELECT
                COUNT(*)::int as total_sales,
                COALESCE(SUM(total_price), 0) as total_revenue,
                COALESCE(SUM(CASE WHEN payment_status = 'PAID' THEN total_price ELSE 0 END), 0) as total_paid,
                COALESCE(SUM(CASE WHEN payment_status IN ('UNPAID', 'PARTIAL') THEN balance_remaining ELSE 0 END), 0) as total_outstanding,
                COALESCE(SUM(gross_profit), 0) as total_profit,
                COALESCE(AVG(margin_percentage), 0) as avg_margin,
                COUNT(DISTINCT customer_name)::int as unique_customers
             FROM sales
             WHERE business_id = $1 AND lifecycle_status = 'ACTIVE'`,
            [businessId]
        );
        const r = result.rows[0] || {};
        return {
            total_sales: r.total_sales || 0,
            total_revenue: Number(r.total_revenue) || 0,
            total_paid: Number(r.total_paid) || 0,
            total_outstanding: Number(r.total_outstanding) || 0,
            total_profit: Number(r.total_profit) || 0,
            avg_margin: Number(r.avg_margin) || 0,
            unique_customers: r.unique_customers || 0,
        };
    }

    async getSummary(businessId) {
        return this.getStats(businessId);
    }

    async update(id, data) {
        const fields = [];
        const values = [];
        let i = 1;

        const allowed = [
            'item_name', 'quantity', 'unit_price', 'total_price',
            'customer_name', 'customer_id', 'payment_status',
            'amount_paid', 'balance_remaining', 'unit_cost',
            'cogs', 'gross_profit', 'margin_percentage',
            'invoice_no', 'notes', 'business_id', 'user_id',
            // Note: base_qty, sold_unit, unit_multiplier, client_id are immutable after create
            // Note: lifecycle_status deliberately NOT updatable here; void flow only.
        ];

        for (const key of allowed) {
            if (data[key] !== undefined) {
                fields.push(`${key} = $${i++}`);
                values.push(data[key]);
            }
        }

        if (data.items !== undefined) {
            fields.push(`items = $${i++}`);
            values.push(JSON.stringify(data.items));
        }

        fields.push('updated_at = NOW()');

        if (fields.length === 1) throw new Error('No fields to update');

        values.push(id);

        const result = await this._query(
            `UPDATE sales SET ${fields.join(', ')} WHERE id = $${i}`,
            values
        );

        if (result.rowCount === 0) throw new Error('Sale not found or no changes made');
        return this.findById(id);
    }

    // Guarded lifecycle transition: only an ACTIVE sale can be voided/reversed.
    // Returns updated sale, or null if already voided/reversed (race).
    async markVoidedOrReversed(id, { resolutionType, reason, userId, reversalPaymentId = null }) {
        const isVoid = resolutionType === 'VOID';
        const result = await this._query(
            `UPDATE sales
             SET lifecycle_status = $2,
                 void_reason = $3,
                 voided_at = CASE WHEN $6 THEN NOW() ELSE voided_at END,
                 voided_by = CASE WHEN $6 THEN $4 ELSE voided_by END,
                 reversed_at = CASE WHEN $6 THEN reversed_at ELSE NOW() END,
                 reversed_by = CASE WHEN $6 THEN reversed_by ELSE $4 END,
                 reversal_payment_id = $5,
                 updated_at = NOW()
             WHERE id = $1 AND lifecycle_status = 'ACTIVE'
             RETURNING *`,
            [id, isVoid ? 'VOIDED' : 'REVERSED', reason, userId, reversalPaymentId, isVoid]
        );
        return this._hydrate(result.rows[0] || null);
    }

    async delete(id) {
        const result = await this._query('DELETE FROM sales WHERE id = $1', [id]);
        return result.rowCount > 0;
    }
}

module.exports = SaleRepository;