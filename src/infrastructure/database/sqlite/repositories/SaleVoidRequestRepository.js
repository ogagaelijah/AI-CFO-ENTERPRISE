// src/infrastructure/database/sqlite/repositories/SaleVoidRequestRepository.js
// v1.0.0 — Sale void/reversal requests (migration 045). Audit trail only;
//          sale lifecycle transition lives in SaleRepository, effects in
//          VoidSaleUseCase. All status changes are guarded on PENDING so a
//          double-approve / approve-after-reject affects 0 rows.

const BaseRepository = require('./BaseRepository');

class SaleVoidRequestRepository extends BaseRepository {
    constructor() {
        super('sale_void_requests');
    }

    async create({ businessId, saleId, clientId = null, requestedBy, reason }) {
        const result = await this._query(
            `INSERT INTO sale_void_requests
                (business_id, sale_id, client_id, requested_by, reason)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING *`,
            [businessId, saleId, clientId, requestedBy, reason]
        );
        return result.rows[0];
    }

    async findById(id) {
        const result = await this._query(
            'SELECT * FROM sale_void_requests WHERE id = $1', [id]
        );
        return result.rows[0] || null;
    }

    // Offline retry safety: same client_id returns the original request.
    async findByClientId(businessId, clientId) {
        if (!clientId) return null;
        const result = await this._query(
            `SELECT * FROM sale_void_requests
             WHERE business_id = $1 AND client_id = $2`,
            [businessId, clientId]
        );
        return result.rows[0] || null;
    }

    async findPendingBySaleId(saleId) {
        const result = await this._query(
            `SELECT * FROM sale_void_requests
             WHERE sale_id = $1 AND status = 'PENDING'`,
            [saleId]
        );
        return result.rows[0] || null;
    }

    // Owner approvals screen: pending requests with sale summary joined.
    async listPendingByBusinessId(businessId) {
        const result = await this._query(
            `SELECT r.*,
                    s.invoice_no, s.item_name, s.quantity, s.total_price,
                    s.amount_paid, s.balance_remaining, s.customer_name,
                    s.sale_date, s.payment_status,
                    u.full_name AS requested_by_name
             FROM sale_void_requests r
             JOIN sales s ON s.id = r.sale_id
             LEFT JOIN users u ON u.id = r.requested_by
             WHERE r.business_id = $1 AND r.status = 'PENDING'
             ORDER BY r.created_at ASC`,
            [businessId]
        );
        return result.rows.map(row => ({
            ...row,
            total_price: Number(row.total_price) || 0,
            amount_paid: Number(row.amount_paid) || 0,
            balance_remaining: Number(row.balance_remaining) || 0,
            quantity: Number(row.quantity) || 0,
        }));
    }

    async listBySaleId(saleId) {
        const result = await this._query(
            `SELECT r.*, u.full_name AS requested_by_name,
                    v.full_name AS reviewed_by_name
             FROM sale_void_requests r
             LEFT JOIN users u ON u.id = r.requested_by
             LEFT JOIN users v ON v.id = r.reviewed_by
             WHERE r.sale_id = $1
             ORDER BY r.created_at DESC`,
            [saleId]
        );
        return result.rows;
    }

    // Returns updated row, or null if no longer PENDING (race / double review).
    async markApproved(id, { reviewedBy, resolutionType, reviewNote = null }) {
        const result = await this._query(
            `UPDATE sale_void_requests
             SET status = 'APPROVED', resolution_type = $2,
                 reviewed_by = $3, reviewed_at = NOW(),
                 review_note = $4, updated_at = NOW()
             WHERE id = $1 AND status = 'PENDING'
             RETURNING *`,
            [id, resolutionType, reviewedBy, reviewNote]
        );
        return result.rows[0] || null;
    }

    async markRejected(id, { reviewedBy, reviewNote = null }) {
        const result = await this._query(
            `UPDATE sale_void_requests
             SET status = 'REJECTED',
                 reviewed_by = $2, reviewed_at = NOW(),
                 review_note = $3, updated_at = NOW()
             WHERE id = $1 AND status = 'PENDING'
             RETURNING *`,
            [id, reviewedBy, reviewNote]
        );
        return result.rows[0] || null;
    }
}

module.exports = SaleVoidRequestRepository;