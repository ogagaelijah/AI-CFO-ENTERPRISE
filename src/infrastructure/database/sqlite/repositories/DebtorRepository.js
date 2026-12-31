// src/infrastructure/database/sqlite/repositories/DebtorRepository.js
// v3.9.3 - Phone persisted to customer_phone column (migration 042).
//          create() INSERT includes customer_phone ($15) from
//          debtorData.phone/customer_phone. _hydrate phone falls
//          back to row.customer_phone before joined customer phone.
//          update() allows customer_phone, maps data.phone to it.
// v3.9.2 - Last payment amount derived from payments ledger.
//          SELECT_WITH_CUSTOMER LEFT JOIN LATERAL latest DEBTOR payment
//          (RECEIVED/IN) -> last_payment_amount + last_payment_at.
//          Also joins customers.phone. _hydrate exposes phone,
//          last_payment_amount, last_payment_date (ledger -> column fallback).
//          No migration, history backfills automatically.
// v3.9.1 - M7 gate: offline-replica support.
//          deleteByReference soft delete, findByBusinessIdSince expanding window.

const BaseRepository = require('./BaseRepository');

const pg = require('pg');
pg.types.setTypeParser(1082, (val) => val);
pg.types.setTypeParser(1083, (val) => val);
pg.types.setTypeParser(1114, (val) => val);

const toDateOnly = (value) => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') return value.slice(0, 10);
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime())) return null;
        const y = value.getFullYear();
        const m = String(value.getMonth() + 1).padStart(2, '0');
        const d = String(value.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}`;
    }
    return String(value).slice(0, 10);
};

class DebtorRepository extends BaseRepository {
    constructor() {
        super('debtors');
    }

    _hydrate(row) {
        if (!row) return null;

        const resolvedName =
            row.joined_customer_name !== undefined && row.joined_customer_name !== null
                ? row.joined_customer_name
                : (row.customer_name || null);

        const {
            joined_customer_name,
            joined_customer_phone,
            last_payment_at,
            ...rest
        } = row;

        return {
            ...rest,
            customer_name: resolvedName,
            phone: row.phone ?? row.customer_phone ?? joined_customer_phone ?? null,
            due_date: toDateOnly(row.due_date),
            last_payment_date: toDateOnly(last_payment_at || row.last_payment_date),
            last_payment_amount:
                row.last_payment_amount != null
                    ? Number(row.last_payment_amount)
                    : null,
            total_owed: Number(row.total_owed) || 0,
            amount_paid: Number(row.amount_paid) || 0,
            balance_remaining: Number(row.balance_remaining) || 0,
            client_id: row.client_id ?? null,
            deleted_at: row.deleted_at ? row.deleted_at : null,
        };
    }

    static SELECT_WITH_CUSTOMER =
        `SELECT d.*, c.name AS joined_customer_name,
                c.phone AS joined_customer_phone,
                lp.amount AS last_payment_amount,
                lp.payment_date AS last_payment_at
         FROM debtors d
         LEFT JOIN customers c
           ON c.id = d.customer_id
          AND c.business_id = d.business_id
         LEFT JOIN LATERAL (
           SELECT p.amount, p.payment_date
           FROM payments p
           WHERE p.business_id = d.business_id
             AND p.reference_type = 'DEBTOR'
             AND p.reference_id = d.id
             AND UPPER(p.payment_type) IN ('RECEIVED', 'IN')
           ORDER BY p.payment_date DESC, p.id DESC
           LIMIT 1
         ) lp ON TRUE`;

    async create(debtorData) {
        const clientId = debtorData.clientId ?? debtorData.client_id ?? null;

        const result = await this._query(
            `INSERT INTO debtors (
                user_id, business_id, customer_name, total_owed, amount_paid, balance_remaining,
                status, due_date, customer_id, customer_type,
                reference_type, reference_id, notes, client_id, customer_phone
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
            ON CONFLICT DO NOTHING
            RETURNING id`,
            [
                debtorData.userId ?? debtorData.user_id ?? null,
                debtorData.businessId ?? debtorData.business_id ?? null,
                debtorData.customer_name !== undefined
                    ? debtorData.customer_name
                    : (debtorData.customerName !== undefined ? debtorData.customerName : null),
                debtorData.total_owed ?? debtorData.totalOwed ?? 0,
                debtorData.amount_paid ?? debtorData.amountPaid ?? 0,
                debtorData.balance_remaining ?? debtorData.balanceRemaining
                    ?? debtorData.total_owed ?? debtorData.totalOwed ?? 0,
                debtorData.status || 'ACTIVE',
                toDateOnly(debtorData.due_date ?? debtorData.dueDate ?? null),
                debtorData.customer_id ?? debtorData.customerId ?? null,
                debtorData.customer_type ?? debtorData.customerType ?? 'CUSTOMER',
                debtorData.reference_type ?? debtorData.referenceType ?? null,
                debtorData.reference_id ?? debtorData.referenceId ?? null,
                debtorData.notes || null,
                clientId,
                debtorData.phone ?? debtorData.customer_phone ?? null,
            ]
        );

        if (!result.rows[0]) {
            if (clientId) {
                const existing = await this.findByClientId(
                    debtorData.businessId ?? debtorData.business_id ?? null,
                    clientId
                );
                if (existing) return existing;
            }
            throw new Error('Failed to create debtor');
        }

        return this.findById(result.rows[0].id, { includeDeleted: true });
    }

    async findByClientId(businessId, clientId) {
        if (!clientId) return null;
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.business_id = $1 AND d.client_id = $2 LIMIT 1`,
            [businessId, clientId]
        );
        return this._hydrate(result.rows[0] || null);
    }

    async findById(id, options = {}) {
        let sql = `${DebtorRepository.SELECT_WITH_CUSTOMER} WHERE d.id = $1`;
        if (!options.includeDeleted) sql += ' AND d.deleted_at IS NULL';
        const result = await this._query(sql, [id]);
        return this._hydrate(result.rows[0] || null);
    }

    async findByReference(businessId, referenceType, referenceId) {
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.business_id = $1
               AND d.reference_type = $2
               AND d.reference_id = $3
               AND d.deleted_at IS NULL
             LIMIT 1`,
            [businessId, referenceType, referenceId]
        );
        return this._hydrate(result.rows[0] || null);
    }

    async deleteByReference(businessId, referenceType, referenceId) {
        const result = await this._query(
            `UPDATE debtors
             SET deleted_at = NOW(), updated_at = NOW()
             WHERE business_id = $1
               AND reference_type = $2
               AND reference_id = $3
               AND deleted_at IS NULL`,
            [businessId, referenceType, referenceId]
        );
        return result.rowCount > 0;
    }

    async findByBusinessId(businessId) {
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.business_id = $1 AND d.deleted_at IS NULL
             ORDER BY d.balance_remaining DESC`,
            [businessId]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async findByBusinessIdSince(businessId, since, { limit = 500, offset = 0 } = {}) {
        const fetchLimit = limit + (offset || 0);
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.business_id = $1 AND d.updated_at > $2
             ORDER BY d.updated_at ASC, d.id ASC
             LIMIT $3 OFFSET 0`,
            [businessId, since, fetchLimit]
        );
        const rows = result.rows.map(row => this._hydrate(row));
        return rows.slice(offset || 0);
    }

    async findByUserId(userId) {
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.user_id = $1 AND d.deleted_at IS NULL
             ORDER BY d.balance_remaining DESC`,
            [userId]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async findActive(businessId) {
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.business_id = $1
               AND d.deleted_at IS NULL
               AND d.balance_remaining > 0
               AND d.status != 'PAID'
             ORDER BY d.balance_remaining DESC`,
            [businessId]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async getTotalOutstanding(businessId) {
        const result = await this._query(
            `SELECT COALESCE(SUM(balance_remaining), 0) AS total_outstanding
             FROM debtors
             WHERE business_id = $1
               AND deleted_at IS NULL
               AND balance_remaining > 0
               AND status != 'PAID'`,
            [businessId]
        );
        return Number(result.rows[0]?.total_outstanding) || 0;
    }

    async findOverdue(businessId) {
        const today = new Date().toISOString().split('T')[0];
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.business_id = $1
               AND d.deleted_at IS NULL
               AND d.balance_remaining > 0
               AND d.status != 'PAID'
               AND d.due_date IS NOT NULL
               AND d.due_date < $2::date
             ORDER BY d.due_date ASC`,
            [businessId, today]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async findAllOverdue() {
        const today = new Date().toISOString().split('T')[0];
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.deleted_at IS NULL
               AND d.balance_remaining > 0
               AND d.status != 'PAID'
               AND d.due_date IS NOT NULL
               AND d.due_date < $1::date
             ORDER BY d.due_date ASC`,
            [today]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async findByCustomerName(businessId, customerName) {
        const result = await this._query(
            `${DebtorRepository.SELECT_WITH_CUSTOMER}
             WHERE d.business_id = $1
               AND d.deleted_at IS NULL
               AND d.customer_name LIKE $2
             ORDER BY d.balance_remaining DESC`,
            [businessId, `%${customerName}%`]
        );
        return result.rows.map(row => this._hydrate(row));
    }

    async recordPayment(debtorId, amount) {
        const debtor = await this.findById(debtorId);
        if (!debtor) throw new Error('Debtor not found');

        const newBalance = Math.max(0, debtor.balance_remaining - amount);
        const newPaid = (debtor.amount_paid || 0) + amount;

        let status = 'ACTIVE';
        if (newBalance <= 0) {
            status = 'PAID';
        } else if (debtor.due_date) {
            const today = new Date().toISOString().split('T')[0];
            if (debtor.due_date < today) {
                status = 'OVERDUE';
            }
        }

        await this._query(
            `UPDATE debtors
             SET amount_paid = $1,
                 balance_remaining = $2,
                 status = $3,
                 last_payment_date = $4,
                 updated_at = NOW()
             WHERE id = $5 AND deleted_at IS NULL`,
            [newPaid, newBalance, status, new Date().toISOString(), debtorId]
        );

        return this.findById(debtorId);
    }

    async getSummary(businessId) {
        const result = await this._query(
            `SELECT
                COUNT(*)::int AS total_debtors,
                COALESCE(SUM(total_owed), 0) AS total_owed,
                COALESCE(SUM(amount_paid), 0) AS total_paid,
                COALESCE(SUM(balance_remaining), 0) AS total_outstanding,
                COUNT(CASE WHEN balance_remaining > 0 AND status != 'PAID' THEN 1 END)::int AS active_count,
                COUNT(CASE WHEN balance_remaining <= 0 OR status = 'PAID' THEN 1 END)::int AS paid_count,
                COUNT(
                    CASE
                        WHEN balance_remaining > 0
                         AND status != 'PAID'
                         AND due_date IS NOT NULL
                         AND due_date < CURRENT_DATE
                        THEN 1
                    END
                )::int AS overdue_count
             FROM debtors
             WHERE business_id = $1 AND deleted_at IS NULL`,
            [businessId]
        );

        const r = result.rows[0] || {};
        return {
            total_debtors: r.total_debtors || 0,
            total_owed: Number(r.total_owed) || 0,
            total_paid: Number(r.total_paid) || 0,
            total_outstanding: Number(r.total_outstanding) || 0,
            active_count: r.active_count || 0,
            paid_count: r.paid_count || 0,
            overdue_count: r.overdue_count || 0,
        };
    }

    async findByFilters({
        businessId = null,
        userId = null,
        status,
        customerType,
        search,
        limit = 50,
        offset = 0,
    }) {
        let sql = `${DebtorRepository.SELECT_WITH_CUSTOMER} WHERE d.deleted_at IS NULL`;
        const params = [];
        let i = 1;

        if (businessId) {
            sql += ` AND d.business_id = $${i++}`;
            params.push(businessId);
        } else if (userId) {
            sql += ` AND d.user_id = $${i++}`;
            params.push(userId);
        }

        if (status) {
            sql += ` AND d.status = $${i++}`;
            params.push(status);
        }
        if (customerType) {
            sql += ` AND d.customer_type = $${i++}`;
            params.push(customerType);
        }
        if (search) {
            sql += ` AND (d.customer_name ILIKE $${i} OR d.customer_type ILIKE $${i})`;
            params.push(`%${search}%`);
            i++;
        }

        sql += ` ORDER BY d.balance_remaining DESC LIMIT $${i++} OFFSET $${i++}`;
        params.push(limit, offset);

        const result = await this._query(sql, params);
        return result.rows.map(row => this._hydrate(row));
    }

    async countByFilters({ businessId = null, userId = null, status, customerType, search }) {
        let sql = 'SELECT COUNT(*)::int AS total FROM debtors WHERE deleted_at IS NULL';
        const params = [];
        let i = 1;

        if (businessId) {
            sql += ` AND business_id = $${i++}`;
            params.push(businessId);
        } else if (userId) {
            sql += ` AND user_id = $${i++}`;
            params.push(userId);
        }

        if (status) {
            sql += ` AND status = $${i++}`;
            params.push(status);
        }
        if (customerType) {
            sql += ` AND customer_type = $${i++}`;
            params.push(customerType);
        }
        if (search) {
            sql += ` AND (customer_name ILIKE $${i} OR customer_type ILIKE $${i})`;
            params.push(`%${search}%`);
            i++;
        }

        const result = await this._query(sql, params);
        return result.rows[0]?.total || 0;
    }

    async countByBusinessId(businessId, filters = {}) {
        return this.countByFilters({
            businessId,
            status: filters.status,
            customerType: filters.customerType,
            search: filters.search,
        });
    }

    async update(id, data) {
        const fields = [];
        const values = [];
        let i = 1;

        const normalized = { ...data };
        if (normalized.customer_phone === undefined && normalized.phone !== undefined) {
            normalized.customer_phone = normalized.phone;
        }

        const allowed = [
            'customer_name', 'customer_id', 'customer_type', 'customer_phone',
            'total_owed', 'amount_paid', 'balance_remaining',
            'status', 'due_date', 'reference_type', 'reference_id',
            'notes', 'last_payment_date', 'business_id', 'user_id',
        ];

        for (const key of allowed) {
            if (normalized[key] !== undefined) {
                fields.push(`${key} = $${i++}`);
                if (key === 'due_date') {
                    values.push(toDateOnly(normalized[key]));
                } else {
                    values.push(normalized[key]);
                }
            }
        }

        if (fields.length === 0) throw new Error('No fields to update');

        fields.push('updated_at = NOW()');
        values.push(id);

        const result = await this._query(
            `UPDATE debtors SET ${fields.join(', ')} WHERE id = $${i} AND deleted_at IS NULL`,
            values
        );

        if (result.rowCount === 0) throw new Error('Debtor not found or no changes made');
        return this.findById(id);
    }

    async softDelete(id) {
        const result = await this._query(
            'UPDATE debtors SET deleted_at = NOW(), updated_at = NOW() WHERE id = $1 AND deleted_at IS NULL',
            [id]
        );
        return result.rowCount > 0;
    }

    async delete(id) {
        const result = await this._query('DELETE FROM debtors WHERE id = $1', [id]);
        return result.rowCount > 0;
    }
}

module.exports = DebtorRepository;