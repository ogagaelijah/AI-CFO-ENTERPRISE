// src/application/useCases/sales/VoidSaleUseCase.js
// v1.0.0 — Sale void/reversal workflow (migrations 045, 046).
//          Staff request -> owner approves/rejects. Owner may void directly.
//          Resolution decided at approval: same Lagos calendar day as sale
//          = VOID, later = REVERSAL. Effects run in one transaction:
//          refund payment (MADE / SALE_REVERSAL), lifecycle transition,
//          stock restore + RETURN movement, debtor reduction, audit update.
//          Nothing is deleted.

const { withTransaction } = require('../../../infrastructure/database/sqlite/connection');

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

function fail(message, statusCode = 400) {
    const err = new Error(message);
    err.statusCode = statusCode;
    return err;
}

function lagosDateKey(date) {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(date));
}

class VoidSaleUseCase {
    constructor({
        saleRepository,
        saleVoidRequestRepository,
        inventoryRepository,
        debtorRepository,
        paymentRepository = null,
        inventoryMovementRepository = null,
    }) {
        this.saleRepository = saleRepository;
        this.saleVoidRequestRepository = saleVoidRequestRepository;
        this.inventoryRepository = inventoryRepository;
        this.debtorRepository = debtorRepository;
        this.paymentRepository = paymentRepository;
        this.inventoryMovementRepository = inventoryMovementRepository;
    }

    _cleanReason(reason) {
        const clean = String(reason || '').trim();
        if (clean.length < 3) throw fail('A reason is required');
        return clean;
    }

    async _getActiveSale(businessId, saleId) {
        const sale = await this.saleRepository.findById(saleId);
        if (!sale || Number(sale.business_id) !== Number(businessId)) {
            throw fail('Sale not found', 404);
        }
        if (sale.lifecycle_status !== 'ACTIVE') {
            throw fail(`Sale already ${sale.lifecycle_status.toLowerCase()}`, 409);
        }
        return sale;
    }

    async requestVoid({ businessId, saleId, userId, reason, clientId = null }) {
        const cleanReason = this._cleanReason(reason);

        if (clientId) {
            const existing = await this.saleVoidRequestRepository
                .findByClientId(businessId, clientId);
            if (existing) return { request: existing, duplicate: true };
        }

        const sale = await this._getActiveSale(businessId, saleId);

        const pending = await this.saleVoidRequestRepository
            .findPendingBySaleId(sale.id);
        if (pending) throw fail('A void request is already pending for this sale', 409);

        const request = await this.saleVoidRequestRepository.create({
            businessId, saleId: sale.id, clientId, requestedBy: userId, reason: cleanReason,
        });
        return { request, sale, duplicate: false };
    }

    async listPending({ businessId }) {
        return this.saleVoidRequestRepository.listPendingByBusinessId(businessId);
    }

    async rejectRequest({ businessId, requestId, userId, isOwner, reviewNote = null }) {
        if (!isOwner) throw fail('Only the business owner can review void requests', 403);
        const request = await this.saleVoidRequestRepository.findById(requestId);
        if (!request || Number(request.business_id) !== Number(businessId)) {
            throw fail('Void request not found', 404);
        }
        const rejected = await this.saleVoidRequestRepository.markRejected(
            requestId, { reviewedBy: userId, reviewNote }
        );
        if (!rejected) throw fail('Void request already reviewed', 409);
        return { request: rejected };
    }

    async approveRequest({ businessId, requestId, userId, isOwner, reviewNote = null }) {
        if (!isOwner) throw fail('Only the business owner can approve void requests', 403);
        const request = await this.saleVoidRequestRepository.findById(requestId);
        if (!request || Number(request.business_id) !== Number(businessId)) {
            throw fail('Void request not found', 404);
        }
        if (request.status !== 'PENDING') throw fail('Void request already reviewed', 409);

        return withTransaction(async () => {
            const sale = await this._getActiveSale(businessId, request.sale_id);
            return this._apply({ businessId, sale, request, userId, reviewNote });
        });
    }

    async directVoid({ businessId, saleId, userId, isOwner, reason, clientId = null }) {
        if (!isOwner) throw fail('Only the business owner can void a sale directly', 403);
        const cleanReason = this._cleanReason(reason);

        if (clientId) {
            const existing = await this.saleVoidRequestRepository
                .findByClientId(businessId, clientId);
            if (existing && existing.status === 'APPROVED') {
                const sale = await this.saleRepository.findById(existing.sale_id);
                return { request: existing, sale, duplicate: true };
            }
        }

        return withTransaction(async () => {
            const sale = await this._getActiveSale(businessId, saleId);
            const pending = await this.saleVoidRequestRepository
                .findPendingBySaleId(sale.id);
            const request = pending || await this.saleVoidRequestRepository.create({
                businessId, saleId: sale.id, clientId,
                requestedBy: userId, reason: cleanReason,
            });
            return this._apply({ businessId, sale, request, userId, reviewNote: null });
        });
    }

    // Must run inside withTransaction.
    async _apply({ businessId, sale, request, userId, reviewNote }) {
        const resolutionType =
            lagosDateKey(sale.sale_date) === lagosDateKey(new Date()) ? 'VOID' : 'REVERSAL';

        let refundPayment = null;
        if (this.paymentRepository && Number(sale.amount_paid) > 0) {
            refundPayment = await this.paymentRepository.create({
                businessId,
                userId,
                type: 'MADE',
                amount: round2(sale.amount_paid),
                paymentDate: new Date(),
                referenceType: 'SALE_REVERSAL',
                referenceId: sale.id,
                paymentMethod: 'CASH',
                notes: `Refund for ${resolutionType.toLowerCase()} of ${sale.invoice_no || `sale #${sale.id}`}: ${request.reason}`,
            });
        }

        const updatedSale = await this.saleRepository.markVoidedOrReversed(sale.id, {
            resolutionType,
            reason: request.reason,
            userId,
            reversalPaymentId: refundPayment ? refundPayment.id : null,
        });
        if (!updatedSale) throw fail('Sale already voided or reversed', 409);

        const approved = await this.saleVoidRequestRepository.markApproved(request.id, {
            reviewedBy: userId, resolutionType, reviewNote,
        });
        if (!approved) throw fail('Void request already reviewed', 409);

        await this._restoreStock({ businessId, userId, sale });
        await this._reduceDebtor({ businessId, sale });

        return { request: approved, sale: updatedSale, resolutionType, refundPayment };
    }

    async _restoreStock({ businessId, userId, sale }) {
        if (!this.inventoryRepository) return;

        let lines = (Array.isArray(sale.items) ? sale.items : [])
            .filter(i => i && i.inventoryId)
            .map(i => ({
                inventoryId: i.inventoryId,
                baseQty: round3((Number(i.quantity) || 0) * (Number(i.unitMultiplier) || 1)),
                unitCost: Number(i.unitCost) || 0,
            }))
            .filter(l => l.baseQty > 0);

        // Legacy sale without items JSON: fall back to name lookup.
        if (lines.length === 0 && sale.item_name && this.inventoryRepository.findByNameIgnoreCase) {
            const item = await this.inventoryRepository
                .findByNameIgnoreCase(businessId, sale.item_name);
            const baseQty = round3(sale.base_qty || (sale.quantity * (sale.unit_multiplier || 1)));
            if (item && baseQty > 0) {
                lines = [{ inventoryId: item.id, baseQty, unitCost: Number(sale.unit_cost) || 0 }];
            }
        }

        for (const line of lines) {
            const before = await this.inventoryRepository.findById(line.inventoryId);
            if (!before) continue;
            const quantityBefore = Number(before.quantity) || 0;
            await this.inventoryRepository.addStock(line.inventoryId, line.baseQty);

            if (this.inventoryMovementRepository) {
                await this.inventoryMovementRepository.create({
                    inventoryItemId: line.inventoryId,
                    businessId,
                    userId,
                    movementType: 'RETURN',
                    quantity: line.baseQty,
                    unitCost: line.unitCost,
                    totalCost: round2(line.baseQty * line.unitCost),
                    quantityBefore,
                    quantityAfter: round3(quantityBefore + line.baseQty),
                    costPriceBefore: line.unitCost,
                    costPriceAfter: line.unitCost,
                    referenceType: 'SALE',
                    referenceId: sale.id,
                    reason: 'Stock restored by sale void/reversal',
                    notes: `Sale ${sale.invoice_no || `#${sale.id}`}`,
                    metadata: {},
                    createdAt: new Date(),
                });
            }
        }
    }

    async _reduceDebtor({ businessId, sale }) {
        if (!this.debtorRepository || !sale.customer_name) return;
        const balance = round2(sale.balance_remaining);
        const paid = round2(sale.amount_paid);
        if (balance <= 0 && paid <= 0) return;

        const debtors = await this.debtorRepository
            .findByCustomerName(businessId, sale.customer_name) || [];
        const debtor =
            debtors.find(d => Number(d.reference_id) === Number(sale.id)) ||
            debtors.find(d => Number(d.balance_remaining) > 0);
        if (!debtor) return;

        await this.debtorRepository.update(debtor.id, {
            total_owed: Math.max(0, round2((Number(debtor.total_owed) || 0) - balance)),
            balance_remaining: Math.max(0, round2((Number(debtor.balance_remaining) || 0) - balance)),
            amount_paid: Math.max(0, round2((Number(debtor.amount_paid) || 0) - paid)),
        });
    }
}

module.exports = VoidSaleUseCase;