// src/interfaces/http/routes/salesRoutes.js
// v3.2.0 â€” Sale void/reversal endpoints (migrations 045, 046):
//          POST /:id/void-request (staff), POST /:id/void (owner direct),
//          GET /void-requests/pending (owner),
//          POST /void-requests/:requestId/approve|reject (owner).
//          GET /:id now attaches void_requests audit history.
// v3.1.6 â€” GET /:id enriches sale items with inventoryDeleted flag.
// v3.1.5 â€” M6 gate: offline-replica support.
//          - GET /: ?since= â†’ bypass cache, incremental pull by updated_at (cursor-safe order
//                   updated_at ASC, id ASC), returns data { sales, hasMore } + serverTime.
//                   Without since â†’ existing cached paginated path unchanged.
//          - Preserves v3.1.4: classifyError matches UNIQUE constraint / duplicate key.
//          - Preserves v3.1.3: clientId precedence clientId ?? client_id ?? id; 409 errorCode
//            split (INSUFFICIENT_STOCK only when message is stock, else DUPLICATE).
//          - Preserves v3.1.2: classifyError; 400 validation, 409 stock, 403, 404.
//          - Preserves v3.1.1: soldUnit forwarded; effectiveSoldUnit fallback.
// v3.1.4 â€” Only fix: classifyError now matches UNIQUE constraint failures.
// v3.1.3 â€” clientId precedence + 409 errorCode accuracy.
// v3.1.2 â€” Added classifyError.
// v3.1.1 â€” Removes frontend math vars. Forwards soldUnit. effectiveSoldUnit fallback.
// v3.1.0 â€” Removes frontend math vars. unitPrice null passes through.
// v3.0.1 â€” Success shape, UUID-aware GET /:id, clientId fallback, safe error check.

const express = require('express');
const router = express.Router();
const RecordSaleUseCase = require('../../../application/useCases/sales/RecordSaleUseCase');
const VoidSaleUseCase = require('../../../application/useCases/sales/VoidSaleUseCase');
const SaleRepository = require('../../../infrastructure/database/sqlite/repositories/SaleRepository');
const SaleVoidRequestRepository = require('../../../infrastructure/database/sqlite/repositories/SaleVoidRequestRepository');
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
const saleVoidRequestRepo = new SaleVoidRequestRepository();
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

const voidSaleUseCase = new VoidSaleUseCase({
    saleRepository: saleRepo,
    saleVoidRequestRepository: saleVoidRequestRepo,
    inventoryRepository: inventoryRepo,
    debtorRepository: debtorRepo,
    paymentRepository: paymentRepo,
    inventoryMovementRepository: inventoryMovementRepo,
});

router.use(authMiddleware);

const SALES_CACHE_TTL_MS = 30_000;

// â˜… FIXED v3.1.2 + v3.1.4: Classify POST errors so validation â†’ 400, not 500.
// v3.1.4: duplicate branch now also matches UNIQUE constraint / duplicate key,
// so a race duplicate that the UseCase re-throws becomes 409 DUPLICATE, not 500.
function classifyError(error) {
  const msg = String(error?.message || '');
  if (/insufficient stock|out of stock/i.test(msg)) return 409;
  if (/already exists|duplicate|UNIQUE constraint|duplicate key/i.test(msg)) return 409;
  if (/access denied|forbidden|permission/i.test(msg)) return 403;
  if (/not found|does not exist/i.test(msg)) return 404;
  if (/required|invalid|must be|cannot|exceed|only whitespace|minLength|too long|not found for/i.test(msg)) return 400;
  return 500;
}

function sendVoidError(res, error, label) {
    console.error(`[salesRoutes] ${label} error:`, error.message);
    const status = error.statusCode || classifyError(error);
    res.status(status).json({
        success: false,
        message: error.message || 'Void operation failed',
    });
}

// =============================================
// GET /api/sales?page=1&limit=50  (or ?since=â€¦ for sync)
// =============================================
router.get('/', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context missing' });
        }

        // â˜… M6: sync path â€” since present â†’ bypass cache, incremental pull on updated_at.
        if (req.query.since) {
            const since = req.query.since;
            const limit = parseInt(req.query.limit) || 500;
            const offset = parseInt(req.query.offset) || 0;

            const sales = await saleRepo.findByBusinessIdSince(businessId, since, { limit, offset });

            return res.json({
                success: true,
                data: {
                    sales: sales || [],
                    hasMore: (sales || []).length === limit,
                },
                serverTime: new Date().toISOString(),
            });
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
// POST /api/sales â€” OWNER / ADMIN / MANAGER / CASHIER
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

            // â˜… FIXED v3.1.3: Accept clientId / client_id / id â€” explicit clientId FIRST.
            const clientId = req.body.clientId ?? req.body.client_id ?? req.body.id ?? null;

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
                soldUnit = 'Piece',
            } = req.body;

            const effectiveSoldUnit = req.body.soldUnit ?? (items.length > 0 ? items[0]?.soldUnit : 'Piece') ?? soldUnit;

            const result = await recordSaleUseCase.execute({
                clientId,
                userId,
                businessId,
                itemName,
                quantity: quantity || (items.length > 0 ? items[0]?.quantity : 0),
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
                soldUnit: effectiveSoldUnit,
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

            if (error.message?.includes('Insufficient stock') || error.message?.includes('out of stock')) {
                return res.status(409).json({
                    success: false,
                    message: error.message,
                    errorCode: 'INSUFFICIENT_STOCK'
                });
            }

            const status = classifyError(error);
            const isStock = /insufficient stock|out of stock/i.test(error.message || '');
            const errorCode = status === 409 && isStock ? 'INSUFFICIENT_STOCK'
                : status === 409 ? 'DUPLICATE'
                : undefined;
            res.status(status).json({
                success: false,
                message: error.message || 'Failed to record sale',
                ...(errorCode ? { errorCode } : {}),
            });
        }
    }
);

// =============================================
// VOID / REVERSAL â€” must precede GET /:id
// =============================================

// GET /api/sales/void-requests/pending â€” OWNER
router.get('/void-requests/pending', requireRole('OWNER'), async (req, res) => {
    try {
        const requests = await voidSaleUseCase.listPending({
            businessId: req.user.businessId,
        });
        res.json({ success: true, data: { requests, count: requests.length } });
    } catch (error) {
        sendVoidError(res, error, 'GET void-requests/pending');
    }
});

// POST /api/sales/void-requests/:requestId/approve â€” OWNER
router.post(
    '/void-requests/:requestId/approve',
    requireRole('OWNER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const result = await voidSaleUseCase.approveRequest({
                businessId: req.user.businessId,
                requestId: req.params.requestId,
                userId: req.user.id,
                isOwner: req.user.role === 'OWNER',
                reviewNote: req.body.reviewNote ?? req.body.review_note ?? null,
            });
            res.json({
                success: true,
                message: result.resolutionType === 'VOID' ? 'Sale voided' : 'Sale reversed',
                data: result,
            });
        } catch (error) {
            sendVoidError(res, error, 'POST void-requests approve');
        }
    }
);

// POST /api/sales/void-requests/:requestId/reject â€” OWNER
router.post(
    '/void-requests/:requestId/reject',
    requireRole('OWNER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const result = await voidSaleUseCase.rejectRequest({
                businessId: req.user.businessId,
                requestId: req.params.requestId,
                userId: req.user.id,
                isOwner: req.user.role === 'OWNER',
                reviewNote: req.body.reviewNote ?? req.body.review_note ?? null,
            });
            res.json({ success: true, message: 'Void request rejected', data: result });
        } catch (error) {
            sendVoidError(res, error, 'POST void-requests reject');
        }
    }
);

// POST /api/sales/:id/void-request â€” staff request, owner reviews
router.post(
    '/:id/void-request',
    requireRole('OWNER', 'ADMIN', 'MANAGER', 'CASHIER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const result = await voidSaleUseCase.requestVoid({
                businessId: req.user.businessId,
                saleId: req.params.id,
                userId: req.user.id,
                reason: req.body.reason,
                clientId: req.body.clientId ?? req.body.client_id ?? null,
            });
            res.status(result.duplicate ? 200 : 201).json({
                success: true,
                message: result.duplicate
                    ? 'Void request already recorded (idempotent sync).'
                    : 'Void request submitted for owner approval',
                data: result,
            });
        } catch (error) {
            sendVoidError(res, error, 'POST void-request');
        }
    }
);

// POST /api/sales/:id/void â€” OWNER direct void/reversal
router.post(
    '/:id/void',
    requireRole('OWNER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const result = await voidSaleUseCase.directVoid({
                businessId: req.user.businessId,
                saleId: req.params.id,
                userId: req.user.id,
                isOwner: req.user.role === 'OWNER',
                reason: req.body.reason,
                clientId: req.body.clientId ?? req.body.client_id ?? null,
            });
            res.json({
                success: true,
                message: result.duplicate
                    ? 'Sale already voided (idempotent sync).'
                    : result.resolutionType === 'VOID' ? 'Sale voided' : 'Sale reversed',
                data: result,
            });
        } catch (error) {
            sendVoidError(res, error, 'POST void');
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

        const saleItems = Array.isArray(sale.items) ? sale.items : [];
        await Promise.all(saleItems.map(async (item) => {
            const inventoryId = Number(item.inventoryId);
            if (!inventoryId) return;
            const inventoryItem = await inventoryRepo.findById(inventoryId, { includeDeleted: true });
            item.inventoryDeleted = !!inventoryItem?.deleted_at
                && inventoryItem.business_id === businessId;
        }));

        sale.void_requests = await saleVoidRequestRepo.listBySaleId(sale.id);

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
// PUT /api/sales/:id â€” BLOCKED (append-only)
// =============================================
router.put('/:id', (req, res) => {
    res.status(405).json({
        success: false,
        message: 'Sales records cannot be edited. Record a reversal entry instead.',
    });
});

// =============================================
// DELETE /api/sales/:id â€” BLOCKED (append-only)
// =============================================
router.delete('/:id', (req, res) => {
    res.status(405).json({
        success: false,
        message: 'Sales records cannot be deleted. Record a reversal entry instead.',
    });
});

module.exports = router;
