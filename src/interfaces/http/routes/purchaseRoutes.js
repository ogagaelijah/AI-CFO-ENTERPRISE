// src/interfaces/http/routes/purchaseRoutes.js
// v2.5.0-prod — Purchases are EDITABLE + DELETABLE (OWNER/ADMIN/MANAGER).
//               Sales stay append-only (PUT/DELETE 405 in salesRoutes).
// v2.4.0-prod — Adds pagination to GET /.
// v2.3.0-prod — (SUPERSEDED) Purchases were append-only. Reversed in v2.5.0 per owner decision.
// v2.2.0-prod — Backend-enforced confirmation

const express = require('express');
const router = express.Router();
const PurchaseRepository = require('../../../infrastructure/database/sqlite/repositories/PurchaseRepository');
const InventoryRepository = require('../../../infrastructure/database/sqlite/repositories/InventoryRepository');
const InventoryMovementRepository = require('../../../infrastructure/database/sqlite/repositories/InventoryMovementRepository');
const CreditorRepository = require('../../../infrastructure/database/sqlite/repositories/CreditorRepository');
const SupplierRepository = require('../../../infrastructure/database/sqlite/repositories/SupplierRepository');
const PaymentRepository = require('../../../infrastructure/database/sqlite/repositories/PaymentRepository');
const RecordPurchaseUseCase = require('../../../application/useCases/purchases/RecordPurchaseUseCase');
const { authMiddleware } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/requireRole');
const { invalidateAfterWrite } = require('../middleware/cacheInvalidator');
const { parsePagination, buildPaginationMeta } = require('../utils/pagination');

const purchaseRepo = new PurchaseRepository();
const inventoryRepo = new InventoryRepository();
const inventoryMovementRepo = new InventoryMovementRepository();
const creditorRepo = new CreditorRepository();
const supplierRepo = new SupplierRepository();
const paymentRepo = new PaymentRepository();

const recordPurchaseUseCase = new RecordPurchaseUseCase({
    purchaseRepository: purchaseRepo,
    transactionRepository: null,
    inventoryRepository: inventoryRepo,
    inventoryMovementRepository: inventoryMovementRepo,
    creditorRepository: creditorRepo,
    supplierRepository: supplierRepo,
    paymentRepository: paymentRepo,
});

router.use(authMiddleware);

// =============================================
// GET /api/purchases?page=1&limit=50
// =============================================
router.get('/', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context missing' });
        }

        const { startDate, endDate, itemName, supplier } = req.query;

        // If filters are applied, we fall back to non-paginated (for now)
        // Otherwise, use pagination
        if (!startDate && !endDate && !supplier && !itemName) {
            const { page, limit, offset } = parsePagination(req.query);
            
            const [purchases, total, summary] = await Promise.all([
                purchaseRepo.findByBusinessIdPaginated(businessId, { limit, offset }),
                purchaseRepo.countByBusinessId(businessId),
                purchaseRepo.getPurchaseSummary(businessId)
            ]);

            return res.json({
                success: true,
                data: {
                    purchases: purchases || [],
                    summary,
                    pagination: buildPaginationMeta({ page, limit, total }),
                },
            });
        }

        // Fallback for filtered queries (unchanged logic)
        let purchases;
        if (startDate && endDate) {
            purchases = await purchaseRepo.findByDateRange(businessId, startDate, endDate);
        } else if (supplier) {
            purchases = await purchaseRepo.findBySupplier(businessId, supplier);
        } else {
            purchases = await purchaseRepo.findByBusinessId(businessId);
        }

        const summary = await purchaseRepo.getPurchaseSummary(businessId);

        res.json({
            success: true,
            data: {
                purchases: purchases || [],
                summary,
            },
        });
    } catch (error) {
        console.error('[purchaseRoutes] GET error:', error.message);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch purchases',
        });
    }
});

// =============================================
// GET /api/purchases/today
// =============================================
router.get('/today', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        const purchases = await purchaseRepo.getTodayPurchases(businessId);

        res.json({
            success: true,
            data: {
                purchases: purchases || [],
                count: purchases.length,
                total: purchases.reduce((sum, p) => sum + p.total_cost, 0),
            },
        });
    } catch (error) {
        console.error('[purchaseRoutes] GET /today error:', error.message);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch today purchases',
        });
    }
});

// =============================================
// GET /api/purchases/summary
// =============================================
router.get('/summary', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        const { month, year } = req.query;

        let summary;
        if (month && year) {
            summary = await purchaseRepo.getMonthlySummary(businessId, parseInt(month), parseInt(year));
        } else {
            summary = await purchaseRepo.getPurchaseSummary(businessId);
        }

        res.json({
            success: true,
            data: summary || {
                total_purchases: 0,
                total_amount: 0,
                total_items: 0,
                average_purchase: 0,
                suppliers_used: 0,
                total_paid: 0,
                total_outstanding: 0,
            },
        });
    } catch (error) {
        console.error('[purchaseRoutes] GET /summary error:', error.message);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch purchase summary',
        });
    }
});

// =============================================
// POST /api/purchases — REQUIRES confirmed: true — OWNER / ADMIN / MANAGER
// =============================================
router.post(
    '/',
    requireRole('OWNER', 'ADMIN', 'MANAGER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const userId = req.user.id;
            const businessId = req.user.businessId;

            if (!businessId) {
                return res.status(400).json({ success: false, message: 'Business context missing' });
            }

            const {
                supplierName,
                supplierPhone,
                supplierEmail,
                itemName,
                quantity,
                unitCost,
                totalCost,
                paymentStatus = 'UNPAID',
                amountPaid = 0,
                dueDate = null,
                notes = '',
                purchaseDate = new Date(),
                items = [],
                confirmed,
            } = req.body;

            if (confirmed !== true) {
                return res.status(400).json({
                    success: false,
                    message: 'Purchase not confirmed. Set "confirmed": true to record.',
                    code: 'CONFIRMATION_REQUIRED',
                });
            }

            const hasItems = items && items.length > 0;
            const hasSingleItem = itemName && quantity && unitCost;

            if (!hasItems && !hasSingleItem) {
                return res.status(400).json({
                    success: false,
                    message: 'Either "items" array or (itemName, quantity, unitCost) is required',
                });
            }

            if (hasItems) {
                for (const item of items) {
                    if (!item.name || !item.name.trim()) {
                        return res.status(400).json({ success: false, message: 'All items must have a name' });
                    }
                    if (!item.quantity || item.quantity <= 0) {
                        return res.status(400).json({ success: false, message: `Quantity for "${item.name}" must be greater than 0` });
                    }
                    if (!item.unitCost || item.unitCost <= 0) {
                        return res.status(400).json({ success: false, message: `Unit cost for "${item.name}" must be greater than 0` });
                    }
                }
            }

            // ★ v2.5.0 — backend PARTIAL guard, matches web v1.2.1 + mobile v2.1.1:
            // PARTIAL must be strictly < total. PARTIAL + full amount = PAID.
            // Compute total from items if provided, else from totalCost / single item.
            if (paymentStatus === 'PARTIAL') {
                let total = Number(totalCost) || 0;
                if (hasItems) {
                    total = items.reduce((s, it) => s + (Number(it.quantity) || 0) * (Number(it.unitCost) || 0), 0);
                } else if (hasSingleItem) {
                    total = (Number(quantity) || 0) * (Number(unitCost) || 0);
                }
                if (Number(amountPaid) <= 0 || Number(amountPaid) >= total) {
                    return res.status(400).json({
                        success: false,
                        message: `For partial payment, amount must be greater than 0 and less than total of ₦${total.toLocaleString()}. Choose PAID for full payment.`,
                    });
                }
            }

            const result = await recordPurchaseUseCase.execute({
                userId,
                businessId,
                supplierName,
                supplierPhone,
                supplierEmail,
                itemName,
                quantity,
                unitCost,
                totalCost,
                paymentStatus,
                amountPaid,
                dueDate,
                notes,
                purchaseDate,
                items: hasItems ? items : [],
            });

            res.status(201).json({
                success: true,
                message: 'Purchase recorded successfully',
                data: result,
            });
        } catch (error) {
            console.error('[purchaseRoutes] POST error:', error.message);
            res.status(500).json({
                success: false,
                message: error.message || 'Failed to record purchase',
            });
        }
    }
);

// =============================================
// GET /api/purchases/:id
// =============================================
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const businessId = req.user.businessId;

        const purchase = await purchaseRepo.findById(parseInt(id));

        if (!purchase) {
            return res.status(404).json({ success: false, message: 'Purchase record not found' });
        }
        if (purchase.business_id !== businessId) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        res.json({ success: true, data: purchase });
    } catch (error) {
        console.error('[purchaseRoutes] GET :id error:', error.message);
        res.status(500).json({ success: false, message: error.message || 'Failed to fetch purchase' });
    }
});

// =============================================
// PUT /api/purchases/:id — ALLOWED (v2.5.0). Sales stay append-only.
// Only OWNER / ADMIN / MANAGER. Purchase records CAN be corrected.
// Web EditPurchaseModal sends: supplierName, paymentStatus, purchaseDate,
// notes, itemName, quantity, unitCost. Accept both camelCase + snake_case.
// =============================================
router.put(
    '/:id',
    requireRole('OWNER', 'ADMIN', 'MANAGER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const { id } = req.params;
            const businessId = req.user.businessId;

            const existing = await purchaseRepo.findById(parseInt(id));
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Purchase record not found' });
            }
            if (existing.business_id !== businessId) {
                return res.status(403).json({ success: false, message: 'Access denied' });
            }

            // Only allow fields that are safe to correct. No id / business_id / user_id.
            const allowed = {};
            if (req.body.supplierName !== undefined) allowed.supplierName = req.body.supplierName;
            if (req.body.supplier_name !== undefined) allowed.supplier_name = req.body.supplier_name;
            if (req.body.paymentStatus !== undefined) allowed.paymentStatus = req.body.paymentStatus;
            if (req.body.payment_status !== undefined) allowed.payment_status = req.body.payment_status;
            if (req.body.purchaseDate !== undefined) allowed.purchaseDate = req.body.purchaseDate;
            if (req.body.purchase_date !== undefined) allowed.purchase_date = req.body.purchase_date;
            if (req.body.notes !== undefined) allowed.notes = req.body.notes;
            if (req.body.itemName !== undefined) allowed.itemName = req.body.itemName;
            if (req.body.item_name !== undefined) allowed.item_name = req.body.item_name;
            if (req.body.quantity !== undefined) allowed.quantity = req.body.quantity;
            if (req.body.unitCost !== undefined) allowed.unitCost = req.body.unitCost;
            if (req.body.unit_cost !== undefined) allowed.unit_cost = req.body.unit_cost;
            if (req.body.amountPaid !== undefined) allowed.amountPaid = req.body.amountPaid;
            if (req.body.amount_paid !== undefined) allowed.amount_paid = req.body.amount_paid;

            if (Object.keys(allowed).length === 0) {
                return res.status(400).json({ success: false, message: 'No editable fields provided' });
            }

            // Validate corrected qty / cost if provided
            if (allowed.quantity !== undefined && Number(allowed.quantity) <= 0) {
                return res.status(400).json({ success: false, message: 'Quantity must be greater than 0' });
            }
            const newUnitCost = allowed.unitCost ?? allowed.unit_cost;
            if (newUnitCost !== undefined && Number(newUnitCost) <= 0) {
                return res.status(400).json({ success: false, message: 'Unit cost must be greater than 0' });
            }

            // ★ PARTIAL guard on edit too: if result would be PARTIAL, paid must be < total.
            const finalStatus = allowed.paymentStatus ?? allowed.payment_status ?? existing.payment_status;
            const finalPaid = Number(allowed.amountPaid ?? allowed.amount_paid ?? existing.amount_paid ?? 0);
            if (finalStatus === 'PARTIAL') {
                const finalQty = Number(allowed.quantity ?? existing.quantity ?? 0);
                const finalCost = Number(newUnitCost ?? existing.unit_cost ?? 0);
                const finalTotal = finalQty * finalCost || Number(existing.total_cost) || 0;
                if (finalPaid <= 0 || finalPaid >= finalTotal) {
                    return res.status(400).json({
                        success: false,
                        message: `For partial payment, amount must be greater than 0 and less than total of ₦${finalTotal.toLocaleString()}. Choose PAID for full payment.`,
                    });
                }
            }

            const updated = await purchaseRepo.update(parseInt(id), allowed);
            return res.json({ success: true, message: 'Purchase updated successfully', data: updated });
        } catch (error) {
            console.error('[purchaseRoutes] PUT error:', error.message);
            return res.status(500).json({ success: false, message: error.message || 'Failed to update purchase' });
        }
    }
);

// =============================================
// DELETE /api/purchases/:id — ALLOWED (v2.5.0). Sales stay append-only.
// Only OWNER / ADMIN / MANAGER.
// ⚠️ NOTE: This deletes the purchase row only. It does NOT auto-reverse
// inventory / creditor yet — that reversal belongs to the full offline
// replica phase. For now, use DELETE for wrong entries created by mistake,
// and re-record correctly.
// =============================================
router.delete(
    '/:id',
    requireRole('OWNER', 'ADMIN', 'MANAGER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const { id } = req.params;
            const businessId = req.user.businessId;

            const existing = await purchaseRepo.findById(parseInt(id));
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Purchase record not found' });
            }
            if (existing.business_id !== businessId) {
                return res.status(403).json({ success: false, message: 'Access denied' });
            }

            await purchaseRepo.delete(parseInt(id));
            return res.json({ success: true, message: 'Purchase deleted successfully' });
        } catch (error) {
            console.error('[purchaseRoutes] DELETE error:', error.message);
            return res.status(500).json({ success: false, message: error.message || 'Failed to delete purchase' });
        }
    }
);

module.exports = router;