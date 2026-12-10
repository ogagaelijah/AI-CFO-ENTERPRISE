// src/interfaces/http/routes/salesRoutes.js
// v3.0.1 — Fixes success shape (unwrap result.sale), UUID-aware GET /:id, clientId fallback, safe error check.
// v3.0.0 — Translates Use Case errors into HTTP 409/200/500 for offline sync.
// v2.5.0 — Accepts customerPhone from mobile payload.

const express = require('express');
const router = express.Router();
const RecordSaleUseCase = require('../../../application/useCases/sales/RecordSaleUseCase');
const SaleRepository = require('../../../infrastructure/database/sqlite/repositories/SaleRepository');
const InventoryRepository = require('../../../infrastructure/database/sqlite/repositories/InventoryRepository');
const DebtorRepository = require('../../../infrastructure/database/sqlite/repositories/DebtorRepository');
const CustomerRepository = require('../../../infrastructure/database/sqlite/repositories/CustomerRepository');
const PaymentRepository = require('../../../infrastructure/database/sqlite/repositories/PaymentRepository');
const InventoryMovementRepository = require('../../../infrastructure/database/sqlite/repositories/InventoryMovementRepository');
const { authMiddleware } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/requireRole');
const { invalidateAfterWrite } = require('../middleware/cacheInvalidator');
const { cacheService } = require('../../../infrastructure/services/cache/CacheService');
const {
    parsePagination,
    buildPaginationMeta,
    paginationCacheSuffix,
} = require('../utils/pagination');

const saleRepo = new SaleRepository();
const inventoryRepo = new InventoryRepository();
const debtorRepo = new DebtorRepository();
const customerRepo = new CustomerRepository();
const paymentRepo = new PaymentRepository();
const inventoryMovementRepo = new InventoryMovementRepository();

const recordSaleUseCase = new RecordSaleUseCase(
    saleRepo,
    inventoryRepo,
    debtorRepo,
    customerRepo,
    paymentRepo,
    inventoryMovementRepo
);

router.use(authMiddleware);

const SALES_CACHE_TTL_MS = 30_000;

// =============================================
// GET /api/sales?page=1&limit=50
// =============================================
router.get('/', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context missing' });
        }

        const { page, limit, offset } = parsePagination(req.query);
        const cacheKey = `aicfo:sales:${businessId}${paginationCacheSuffix({ page, limit })}`;

        const payload = await cacheService.getOrSet(
            cacheKey,
            async () => {
                const [sales, total] = await Promise.all([
                    saleRepo.findByBusinessIdPaginated(businessId, { limit, offset }),
                    saleRepo.countByBusinessId(businessId),
                ]);

                return {
                    success: true,
                    data: {
                        sales: sales || [],
                        count: sales?.length || 0,
                        pagination: buildPaginationMeta({ page, limit, total }),
                    },
                };
            },
            SALES_CACHE_TTL_MS
        );

        res.json(payload);
    } catch (error) {
        console.error('[salesRoutes] GET error:', error.message);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch sales',
        });
    }
});

// =============================================
// POST /api/sales — OWNER / ADMIN / MANAGER / CASHIER
// =============================================
router.post(
    '/',
    requireRole('OWNER', 'ADMIN', 'MANAGER', 'CASHIER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const userId = req.user.id;
            const businessId = req.user.businessId;

            if (!businessId) {
                return res.status(400).json({ success: false, message: 'Business context missing' });
            }

            // ★ FIXED: Accept id / clientId / client_id from any client (web, mobile, offline sync)
            const clientId = req.body.id ?? req.body.clientId ?? req.body.client_id ?? null;

            const {
                itemName,
                quantity,
                unitPrice,
                customerName,
                customerPhone = null,
                customerId = null,
                customerType = 'CUSTOMER',
                paymentStatus = 'UNPAID',
                amountPaid = 0,
                skipInventory = false,
                inventoryId = null,
                saleDate = new Date(),
                items = [],
                totalCost = 0,
                totalRevenue = 0,
                totalProfit = 0,
                notes = '',
                dueDays = null,
            } = req.body;

            const result = await recordSaleUseCase.execute({
                clientId,
                userId,
                businessId,
                itemName,
                quantity: quantity || (items.length > 0 ? items[0]?.quantity : 0),
                unitPrice: unitPrice || (items.length > 0 ? items[0]?.sellingPrice : 0),
                customerName,
                customerPhone,
                customerId,
                customerType,
                paymentStatus,
                amountPaid,
                skipInventory,
                inventoryId,
                saleDate: saleDate || new Date(),
                items,
                totalCost,
                totalRevenue,
                totalProfit,
                notes: notes || '',
                dueDays,
            });

            if (result.isDuplicate) {
                return res.status(200).json({
                    success: true,
                    message: 'Sale already recorded (idempotent sync).',
                    data: { sale: result.sale },
                });
            }

            const allSales = await saleRepo.findByBusinessId(businessId);

            res.status(201).json({
                success: true,
                message: 'Sale recorded successfully',
                data: {
                    // ★ FIXED: Unwrap result.sale so success shape matches duplicate shape
                    sale: result.sale || result,
                    allSales,
                    count: allSales.length,
                },
            });
        } catch (error) {
            console.error('[salesRoutes] POST error:', error.message);

            // ★ FIXED: Safe ?. check — won't crash if error.message is undefined
            if (error.message?.includes('Insufficient stock') || error.message?.includes('out of stock')) {
                return res.status(409).json({
                    success: false,
                    message: error.message,
                    errorCode: 'INSUFFICIENT_STOCK'
                });
            }

            res.status(500).json({
                success: false,
                message: error.message || 'Failed to record sale',
            });
        }
    }
);

// =============================================
// GET /api/sales/:id
// =============================================
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const businessId = req.user.businessId;

        // ★ FIXED: UUID-aware lookup — UUID (contains '-') -> findByClientId, integer -> findById
        const isUuid = typeof id === 'string' && id.includes('-');
        const sale = isUuid
            ? await saleRepo.findByClientId(businessId, id)
            : await saleRepo.findById(id);

        if (!sale) {
            return res.status(404).json({ success: false, message: 'Sale not found' });
        }

        if (sale.business_id !== businessId) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        res.json({ success: true, data: sale });
    } catch (error) {
        console.error('[salesRoutes] GET :id error:', error.message);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch sale',
        });
    }
});

// =============================================
// PUT /api/sales/:id — BLOCKED (append-only)
// =============================================
router.put('/:id', (req, res) => {
    res.status(405).json({
        success: false,
        message: 'Sales records cannot be edited. Record a reversal entry instead.',
    });
});

// =============================================
// DELETE /api/sales/:id — BLOCKED (append-only)
// =============================================
router.delete('/:id', (req, res) => {
    res.status(405).json({
        success: false,
        message: 'Sales records cannot be deleted. Record a reversal entry instead.',
    });
});

module.exports = router;