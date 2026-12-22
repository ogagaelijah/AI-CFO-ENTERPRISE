// src/interfaces/http/routes/inventoryRoutes.js
// v1.10.4-prod — M6 gate: offline-replica support.
//               FIX vs v1.10.3:
//                1. POST race detection uses repo _conflict flag (v3.1.1), NOT
//                   created_at < requestStart. v1.10.3 captured requestStart AFTER
//                   create, so isRaceConflict was almost never true → duplicate
//                   packs + duplicate OPENING movement on a true race.
//                2. GET ?since= returns hasMore (rawItems.length === limit) so
//                   mobile knows when to fetch next page.
//               Preserves v1.10.3: POST fast-path 200 duplicate, name-guard only
//               when no clientId, GET since + serverTime, DELETE softDelete idempotent,
//               PUT / PATCH / add-stock / summary / low-stock / GET /:id unchanged.

const express = require('express');
const router = express.Router();
const InventoryRepository = require('../../../infrastructure/database/sqlite/repositories/InventoryRepository');
const InventoryMovementRepository = require('../../../infrastructure/database/sqlite/repositories/InventoryMovementRepository');
const AdjustStockUseCase = require('../../../application/useCases/inventory/AdjustStockUseCase');
const AddStockUseCase = require('../../../application/useCases/inventory/AddStockUseCase');
const { query } = require('../../../infrastructure/database/sqlite/connection');
const { authMiddleware } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/requireRole');
const { invalidateAfterWrite } = require('../middleware/cacheInvalidator');
const { parsePagination, buildPaginationMeta } = require('../utils/pagination');

const inventoryRepo = new InventoryRepository();
const inventoryMovementRepo = new InventoryMovementRepository();

const adjustStockUseCase = new AdjustStockUseCase({
    inventoryRepository: inventoryRepo,
    inventoryMovementRepository: inventoryMovementRepo,
});

const addStockUseCase = new AddStockUseCase({
    inventoryRepository: inventoryRepo,
    inventoryMovementRepository: inventoryMovementRepo,
});

router.use(authMiddleware);

const WRITE_ROLES = ['OWNER', 'ADMIN', 'MANAGER'];

function classifyError(error) {
  const msg = String(error?.message || '');
  if (/not found|does not exist/i.test(msg)) return 404;
  if (/access denied|forbidden|permission/i.test(msg)) return 403;
  if (/already exists|duplicate/i.test(msg)) return 409;
  if (/required|invalid|must be|cannot|exceed|only whitespace|minLength|too long/i.test(msg)) return 400;
  return 500;
}

async function writeMovementSafe(payload) {
    try {
        await inventoryMovementRepo.create(payload);
    } catch (err) {
        console.error('[inventoryRoutes] movement write failed:', err.message, {
            businessId: payload.businessId,
            inventoryItemId: payload.inventoryItemId,
            movementType: payload.movementType,
        });
    }
}

function validatePacks(packs, baseUnit) {
  if (!Array.isArray(packs)) return 'Packs must be an array';
  const seen = new Set();
  for (const p of packs) {
    const name = String(p.packName ?? p.pack_name ?? '').trim();
    const mult = Number(p.multiplier);
    const price = Number(p.sellingPrice ?? p.selling_price ?? 0);
    if (!name) return 'Each pack must have a name';
    if (!Number.isFinite(mult) || mult <= 0) return `Pack "${name}" must have a multiplier greater than 0`;
    if (name.toLowerCase() === String(baseUnit || '').toLowerCase()) return `Pack "${name}" cannot be the same as base unit "${baseUnit}"`;
    if (seen.has(name.toLowerCase())) return `Duplicate pack name "${name}"`;
    seen.add(name.toLowerCase());
    if (!Number.isFinite(price) || price < 0) return `Pack "${name}" selling price cannot be negative`;
  }
  return null;
}

function normalizePackRow(pack) {
  return {
    id: pack.id,
    inventory_id: pack.inventory_id,
    pack_name: pack.pack_name,
    multiplier: Number(pack.multiplier) || 1,
    selling_price: Number(pack.selling_price) || 0,
  };
}

async function attachPacks(items) {
    if (!Array.isArray(items) || items.length === 0) return items;
    const ids = items.map(i => i.id).filter(Boolean);
    if (ids.length === 0) return items;

    const placeholders = ids.map((_, i) => `$${i + 1}`).join(',');
    const packsResult = await query(
        `SELECT * FROM inventory_packs WHERE inventory_id IN (${placeholders})`,
        ids
    );

    const packsByItem = {};
    for (const pack of packsResult.rows) {
        const key = String(pack.inventory_id);
        if (!packsByItem[key]) packsByItem[key] = [];
        packsByItem[key].push(normalizePackRow(pack));
    }

    return items.map(item => ({
        ...item,
        packs: packsByItem[String(item.id)] || [],
    }));
}

router.get('/', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        const { search, lowStock = 'false', since, includeDeleted } = req.query;

        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        // ★ M6: sync path — since present → bypass cache, include tombstones by default, no summary.
        if (since) {
            const limit = parseInt(req.query.limit) || 500;
            const offset = parseInt(req.query.offset) || 0;

            const rawItems = await inventoryRepo.findByBusinessId(businessId, {
                since,
                includeDeleted: includeDeleted === 'false' ? false : true,
                search: (search || '').trim() || undefined,
                limit,
                offset,
            });

            const items = await attachPacks(rawItems || []);

            // ★ v1.10.4 FIX: hasMore so mobile knows when to fetch next page.
            // Full page => maybe more. Short page => done.
            return res.json({
                success: true,
                data: items,
                hasMore: (rawItems || []).length === limit,
                serverTime: new Date().toISOString(),
            });
        }

        const { page, limit, offset } = parsePagination(req.query);
        const searchTerm = (search || '').trim() || null;

        if (lowStock === 'true') {
            const all = await inventoryRepo.findLowStock(businessId);
            const total = all.length;
            const sliced = all.slice(offset, offset + limit);
            const items = await attachPacks(sliced);
            const summary = await inventoryRepo.getSummary(businessId);

            return res.json({
                success: true,
                data: items,
                summary,
                pagination: buildPaginationMeta({ page, limit, total }),
            });
        }

        const filters = { search: searchTerm };

        const [rawItems, total, summary] = await Promise.all([
            inventoryRepo.findByBusinessId(businessId, { ...filters, limit, offset }),
            inventoryRepo.countByBusinessId(businessId, filters),
            inventoryRepo.getSummary(businessId),
        ]);

        const items = await attachPacks(rawItems || []);

        res.json({
            success: true,
            data: items,
            summary: summary || {
                total_items: 0,
                total_quantity: 0,
                total_cost_value: 0,
                total_selling_value: 0,
                total_profit: 0,
                low_stock_count: 0,
            },
            pagination: buildPaginationMeta({ page, limit, total }),
        });
    } catch (error) {
        console.error('❌ Error fetching inventory:', error);
        res.status(classifyError(error)).json({
            success: false,
            message: error.message || 'Failed to fetch inventory'
        });
    }
});

router.get('/summary', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        const summary = await inventoryRepo.getSummary(businessId);
        res.json({ success: true, data: summary });

    } catch (error) {
        console.error('❌ Error fetching inventory summary:', error);
        res.status(classifyError(error)).json({ success: false, message: error.message || 'Failed to fetch inventory summary' });
    }
});

router.get('/low-stock', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        const threshold = parseInt(req.query.threshold) || 5;
        const rawItems = await inventoryRepo.findLowStock(businessId, threshold);
        const items = await attachPacks(rawItems);

        res.json({
            success: true,
            data: { items, count: items.length, threshold }
        });

    } catch (error) {
        console.error('❌ Error fetching low stock:', error);
        res.status(classifyError(error)).json({ success: false, message: error.message || 'Failed to fetch low stock items' });
    }
});

router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const businessId = req.user.businessId;

        const item = await inventoryRepo.findById(id);
        if (!item) {
            return res.status(404).json({ success: false, message: 'Inventory item not found' });
        }

        if (item.business_id !== businessId && item.user_id !== userId) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        const packsResult = await query('SELECT * FROM inventory_packs WHERE inventory_id = $1', [id]);
        item.packs = (packsResult.rows || []).map(normalizePackRow);

        res.json({ success: true, data: item });

    } catch (error) {
        console.error('❌ Error fetching inventory item:', error);
        res.status(classifyError(error)).json({ success: false, message: error.message || 'Failed to fetch inventory item' });
    }
});

router.post('/', requireRole(...WRITE_ROLES), invalidateAfterWrite, async (req, res) => {
    try {
        const userId = req.user.id;
        const businessId = req.user.businessId;
        const itemName = req.body.itemName ?? req.body.item_name;
        const quantity = Number(req.body.quantity);
        const costPrice = Number(req.body.costPrice ?? req.body.cost_price);
        const sellingPrice = Number(req.body.sellingPrice ?? req.body.selling_price);
        const reorderLevel = Number(req.body.reorderLevel ?? req.body.reorder_level ?? 5);
        const baseUnit = req.body.baseUnit ?? req.body.base_unit ?? 'Piece';
        const packs = req.body.packs || [];

        // ★ M6: idempotency key — clientId / client_id ONLY (never req.body.id).
        const clientId = req.body.clientId ?? req.body.client_id ?? null;

        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        // ★ M6: idempotent fast path — retried offline create returns existing item (with packs).
        if (clientId) {
            const byClient = await inventoryRepo.findByClientId(businessId, clientId);
            if (byClient) {
                const items = await attachPacks([byClient]);
                return res.status(200).json({
                    success: true,
                    message: 'Inventory item already exists (idempotent sync)',
                    data: items[0],
                    isDuplicate: true,
                });
            }
        }

        if (!itemName || String(itemName).trim().length < 2) {
            return res.status(400).json({ success: false, message: 'Item name must be at least 2 characters' });
        }
        if (!Number.isFinite(quantity) || quantity <= 0) {
            return res.status(400).json({ success: false, message: 'Quantity must be greater than 0' });
        }
        if (!Number.isFinite(costPrice) || costPrice < 0) {
            return res.status(400).json({ success: false, message: 'Cost price must be a valid number' });
        }
        if (!Number.isFinite(sellingPrice) || sellingPrice < 0) {
            return res.status(400).json({ success: false, message: 'Selling price must be a valid number' });
        }
        if (!Number.isFinite(reorderLevel) || reorderLevel < 0) {
            return res.status(400).json({ success: false, message: 'Reorder level cannot be negative' });
        }

        const packError = validatePacks(packs, baseUnit);
        if (packError) {
            return res.status(400).json({ success: false, message: packError });
        }

        // ★ M6: name-duplicate guard ONLY when no clientId.
        if (!clientId) {
            const existing = await inventoryRepo.findByNameIgnoreCase(businessId, itemName);
            if (existing) {
                return res.status(400).json({
                    success: false,
                    message: `"${itemName}" already exists in inventory`,
                    data: existing
                });
            }
        }

        const newItem = await inventoryRepo.create({
            userId,
            businessId,
            item_name: String(itemName).trim(),
            quantity: quantity,
            cost_price: costPrice,
            selling_price: sellingPrice,
            last_purchase_cost: costPrice,
            reorder_level: reorderLevel,
            base_unit: baseUnit,
            clientId,
        });

        // ★ v1.10.4 FIX: use repo _conflict flag, NOT created_at heuristic.
        // v1.10.3 captured requestStart AFTER create, so race was never detected.
        // _conflict is non-enumerable, set only on ON CONFLICT path in repo v3.1.1.
        // Read it BEFORE any spread / attachPacks (spread drops non-enumerable props).
        const isRaceConflict = newItem && newItem._conflict === true;

        if (isRaceConflict) {
            const items = await attachPacks([newItem]);
            return res.status(200).json({
                success: true,
                message: 'Inventory item already exists (idempotent sync)',
                data: items[0],
                isDuplicate: true,
            });
        }

        if (packs && packs.length > 0) {
            for (const pack of packs) {
                await query(
                    `INSERT INTO inventory_packs (inventory_id, pack_name, multiplier, selling_price) 
                     VALUES ($1, $2, $3, $4)`,
                    [newItem.id, String(pack.packName ?? pack.pack_name).trim(), Number(pack.multiplier), Number(pack.sellingPrice ?? pack.selling_price) || 0]
                );
            }
        }

        const qty = Number(quantity);
        const cost = Number(costPrice) || 0;
        await writeMovementSafe({
            inventoryItemId: newItem.id,
            businessId,
            userId,
            movementType: 'IN',
            quantity: qty,
            unitCost: cost,
            totalCost: qty * cost,
            quantityBefore: 0,
            quantityAfter: qty,
            costPriceBefore: 0,
            costPriceAfter: cost,
            referenceType: 'OPENING',
            referenceId: null,
            reason: 'Initial stock on item creation',
            notes: '',
            metadata: {},
            createdAt: new Date(),
        });

        res.status(201).json({
            success: true,
            message: 'Stock added successfully',
            data: newItem
        });

    } catch (error) {
        console.error('❌ Error adding inventory:', error);
        res.status(classifyError(error)).json({ success: false, message: error.message || 'Failed to add inventory item' });
    }
});

router.put('/:id', requireRole(...WRITE_ROLES), invalidateAfterWrite, async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const businessId = req.user.businessId;
        const itemName = req.body.itemName ?? req.body.item_name;
        const costPrice = req.body.costPrice ?? req.body.cost_price;
        const sellingPrice = req.body.sellingPrice ?? req.body.selling_price;
        const reorderLevel = req.body.reorderLevel ?? req.body.reorder_level;
        const baseUnit = req.body.baseUnit ?? req.body.base_unit;
        const packs = req.body.packs;

        const existing = await inventoryRepo.findById(id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Inventory item not found' });
        }
        if (existing.business_id !== businessId && existing.user_id !== userId) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        if (baseUnit !== undefined && baseUnit !== null && String(baseUnit).trim() !== '' && String(baseUnit).trim() !== String(existing.base_unit || '')) {
            return res.status(400).json({ success: false, message: `Base unit cannot be changed from "${existing.base_unit}" after creation. Create a new item instead.` });
        }

        const effectiveBase = existing.base_unit;
        if (packs !== undefined) {
          const packError = validatePacks(packs, effectiveBase);
          if (packError) return res.status(400).json({ success: false, message: packError });
        }

        const updateData = {};
        if (itemName !== undefined) {
          if (String(itemName).trim().length < 2) return res.status(400).json({ success: false, message: 'Item name must be at least 2 characters' });
          updateData.item_name = String(itemName).trim();
        }
        if (costPrice !== undefined) {
          const v = Number(costPrice);
          if (!Number.isFinite(v) || v < 0) return res.status(400).json({ success: false, message: 'Cost price cannot be negative' });
          updateData.cost_price = v;
        }
        if (sellingPrice !== undefined) {
          const v = Number(sellingPrice);
          if (!Number.isFinite(v) || v < 0) return res.status(400).json({ success: false, message: 'Selling price cannot be negative' });
          updateData.selling_price = v;
        }
        if (reorderLevel !== undefined) {
          const v = Number(reorderLevel);
          if (!Number.isFinite(v) || v < 0) return res.status(400).json({ success: false, message: 'Reorder level cannot be negative' });
          updateData.reorder_level = v;
        }

        const updated = await inventoryRepo.update(id, updateData);

        if (packs !== undefined) {
            await query('DELETE FROM inventory_packs WHERE inventory_id = $1', [id]);
            if (packs && packs.length > 0) {
                for (const pack of packs) {
                    await query(
                        `INSERT INTO inventory_packs (inventory_id, pack_name, multiplier, selling_price) 
                         VALUES ($1, $2, $3, $4)`,
                        [id, String(pack.packName ?? pack.pack_name).trim(), Number(pack.multiplier), Number(pack.sellingPrice ?? pack.selling_price) || 0]
                    );
                }
            }
        }

        res.json({
            success: true,
            message: 'Inventory item updated successfully',
            data: updated
        });

    } catch (error) {
        console.error('❌ Error updating inventory:', error);
        res.status(classifyError(error)).json({ success: false, message: error.message || 'Failed to update inventory item' });
    }
});

router.post('/:id/add-stock', requireRole(...WRITE_ROLES), invalidateAfterWrite, async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const businessId = req.user.businessId;

        const quantity = Number(req.body?.quantity);
        const soldUnit = req.body?.soldUnit || null;
        const costPrice = req.body?.costPrice ?? req.body?.cost_price ?? null;
        const sellingPrice = req.body?.sellingPrice ?? req.body?.selling_price ?? null;
        const reason = req.body?.reason || '';
        const notes = req.body?.notes || '';

        if (!Number.isFinite(quantity) || quantity <= 0) {
            return res.status(400).json({ success: false, message: 'Quantity must be greater than 0' });
        }

        const existing = await inventoryRepo.findById(id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Inventory item not found' });
        }
        if (existing.business_id !== businessId && existing.user_id !== userId) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        const result = await addStockUseCase.execute({
            userId,
            businessId,
            inventoryItemId: id,
            quantity,
            soldUnit,
            costPrice,
            sellingPrice,
            reason,
            notes,
        });

        res.status(200).json({
            success: true,
            message: result.message,
            data: result
        });

    } catch (error) {
        console.error('❌ Error adding stock:', error);
        res.status(classifyError(error)).json({ success: false, message: error.message || 'Failed to add stock' });
    }
});

router.patch('/:id/stock', requireRole(...WRITE_ROLES), invalidateAfterWrite, async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const businessId = req.user.businessId;

        const adjustment = Number(req.body?.adjustment);
        const soldUnit = req.body?.soldUnit || null;
        const reason = req.body?.reason;

        if (!Number.isFinite(adjustment)) {
            return res.status(400).json({ success: false, message: 'Adjustment must be a valid number' });
        }
        if (adjustment === 0) {
            return res.status(400).json({ success: false, message: 'Adjustment cannot be zero' });
        }

        const existing = await inventoryRepo.findById(id);
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Inventory item not found' });
        }
        if (existing.business_id !== businessId && existing.user_id !== userId) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        const result = await adjustStockUseCase.execute({
            userId,
            businessId,
            inventoryItemId: id,
            adjustment: adjustment,
            soldUnit: soldUnit,
            reason: reason,
            notes: '',
        });

        res.json({
            success: true,
            message: result.message,
            data: result
        });

    } catch (error) {
        console.error('❌ Error adjusting stock:', error);
        res.status(classifyError(error)).json({ success: false, message: error.message || 'Failed to adjust stock' });
    }
});

router.delete('/:id', requireRole(...WRITE_ROLES), invalidateAfterWrite, async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const businessId = req.user.businessId;

        const existing = await inventoryRepo.findById(id, { includeDeleted: true });
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Inventory item not found' });
        }
        if (existing.business_id !== businessId && existing.user_id !== userId) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        if (existing.deleted_at) {
            return res.json({
                success: true,
                message: 'Inventory item already deleted',
                isDuplicate: true,
            });
        }

        const deleted = await inventoryRepo.softDelete(id);
        if (!deleted) {
            return res.status(404).json({ success: false, message: 'Inventory item not found' });
        }

        res.json({ success: true, message: 'Inventory item deleted successfully' });

    } catch (error) {
        console.error('❌ Error deleting inventory:', error);
        res.status(classifyError(error)).json({ success: false, message: error.message || 'Failed to delete inventory item' });
    }
});

module.exports = router;