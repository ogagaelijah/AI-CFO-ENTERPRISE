// src/interfaces/http/routes/salesRoutes.js
// v3.1.2 — Only fix: POST error classification. Validation errors now return 400, not 500.
//          FIX v3.1.2: Added classifyError(). Pack not found / invalid / required / must be / cannot → 400.
//                      Insufficient stock → 409 (kept). Access denied → 403. Everything else → 500.
// v3.1.1 — Removes frontend math vars. Fixes unitPrice mapping so null passes through correctly.
//          FIX v3.1.1: Forwards soldUnit to UseCase (was dropped, broke Telegram / single-item Carton sales).
//          FIX v3.1.1: effectiveSoldUnit fallback = req.body.soldUnit ?? items[0].soldUnit ?? 'Piece'.
// v3.1.0 — Removes frontend math vars. Fixes unitPrice mapping so null passes through correctly.
// v3.0.1 — Fixes success shape, UUID-aware GET /:id, clientId fallback, safe error check.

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

// ★ FIXED v3.1.2: Classify POST errors so validation → 400, not 500.
function classifyError(error) {
  const msg = String(error?.message || '');
  if (/insufficient stock|out of stock/i.test(msg)) return 409;
  if (/already exists|duplicate/i.test(msg)) return 409;
  if (/access denied|forbidden|permission/i.test(msg)) return 403;
  if (/not found|does not exist/i.test(msg)) return 404;
  if (/required|invalid|must be|cannot|exceed|only whitespace|minLength|too long|not found for/i.test(msg)) return 400;
  return 500;
}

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
                notes = '',
                dueDays = null,
                // ★ FIXED v3.1.1: Forward soldUnit. Was dropped in v3.0.1 / v3.1.0.
                // Top-level soldUnit is used by single-item / Telegram path. Multi-item path uses items[].soldUnit.
                soldUnit = 'Piece',
            } = req.body;

            // ★ FIXED v3.1.1: If client sent only items[0].soldUnit (no top-level), use that for single-item fallback.
            // Web multi-item is unaffected — UseCase multi-path reads soldUnit from each item.
            const effectiveSoldUnit = req.body.soldUnit ?? (items.length > 0 ? items[0]?.soldUnit : 'Piece') ?? soldUnit;

            const result = await recordSaleUseCase.execute({
                clientId,
                userId,
                businessId,
                itemName,
                quantity: quantity || (items.length > 0 ? items[0]?.quantity : 0),
                // ★ FIXED: Pass unitPrice exactly as sent (null is valid), or fall back to item sellingPrice
                unitPrice: unitPrice !== undefined ? unitPrice : (items.length > 0 ? items[0]?.sellingPrice : undefined),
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
                notes: notes || '',
                dueDays,
                // ★ FIXED v3.1.1: Pass soldUnit through. No hardcoded 'Piece' in UseCase.
                soldUnit: effectiveSoldUnit,
                // Note: totalCost, totalRevenue, totalProfit are explicitly NOT passed.
                // Frontend sends only intent + sellingPrice override. Backend resolves multiplier + cost + totals.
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
                    sale: result.sale || result,
                    allSales,
                    count: allSales.length,
                },
            });
        } catch (error) {
            console.error('[salesRoutes] POST error:', error.message);

            // ★ FIXED v3.1.2: Use classifyError — validation → 400, stock → 409, not 500.
            if (error.message?.includes('Insufficient stock') || error.message?.includes('out of stock')) {
                return res.status(409).json({
                    success: false,
                    message: error.message,
                    errorCode: 'INSUFFICIENT_STOCK'
                });
            }

            const status = classifyError(error);
            const errorCode = status === 409 ? 'INSUFFICIENT_STOCK' : undefined;
            res.status(status).json({
                success: false,
                message: error.message || 'Failed to record sale',
                ...(errorCode ? { errorCode } : {}),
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