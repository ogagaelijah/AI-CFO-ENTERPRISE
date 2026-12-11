// src/infrastructure/database/sqlite/repositories/InventoryRepository.js
// v3.0.2-prod — Merges v2.6.1 fixes (reorder 0, per-item low stock, NaN guards) with the Truth Engine.
//               Includes resolveSalePricing, findPacksByInventoryId, round2, round3.

const BaseRepository = require('./BaseRepository');

const round2 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 100) / 100;
const round3 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 1000) / 1000;

function toNumberOrThrow(value, field) {
  const n = Number(value);
  if (!Number.isFinite(n)) throw new Error(`${field} must be a valid number`);
  return n;
}

class InventoryRepository extends BaseRepository {
    constructor() {
        super('inventory');
    }

    async create(inventoryData) {
        const quantity = toNumberOrThrow(inventoryData.quantity ?? 0, 'quantity');
        const costPrice = toNumberOrThrow(inventoryData.cost_price ?? inventoryData.costPrice ?? 0, 'cost_price');
        const sellingPrice = toNumberOrThrow(inventoryData.selling_price ?? inventoryData.sellingPrice ?? 0, 'selling_price');
        const lastPurchaseCost = toNumberOrThrow(inventoryData.last_purchase_cost ?? inventoryData.lastPurchaseCost ?? costPrice, 'last_purchase_cost');
        const reorderLevel = toNumberOrThrow(inventoryData.reorder_level ?? inventoryData.reorderLevel ?? 5, 'reorder_level');

        const result = await this._query(
            `INSERT INTO inventory (
                user_id, business_id, item_name, quantity,
                cost_price, selling_price, last_purchase_cost, reorder_level,
                base_unit
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
            RETURNING id`,
            [
                inventoryData.userId ?? inventoryData.user_id ?? null,
                inventoryData.businessId ?? inventoryData.business_id ?? null,
                String(inventoryData.item_name || inventoryData.itemName || '').trim().replace(/\b\w/g, c => c.toUpperCase()),
                round3(quantity),
                round2(costPrice),
                round2(sellingPrice),
                round2(lastPurchaseCost),
                round3(reorderLevel),
                inventoryData.base_unit || inventoryData.baseUnit || 'Piece',
            ]
        );
        return this.findById(result.rows[0].id);
    }

    async findById(id) {
        const result = await this._query('SELECT * FROM inventory WHERE id = $1', [id]);
        return result.rows[0] || null;
    }

    async findByBusinessId(businessId, options = {}) {
        let query = 'SELECT * FROM inventory WHERE business_id = $1';
        const params = [businessId];
        let i = 2;

        if (options.search) {
            query += ` AND LOWER(TRIM(item_name)) LIKE LOWER($${i++})`;
            params.push(`%${String(options.search).trim()}%`);
        }

        query += ' ORDER BY item_name ASC';

        if (options.limit) {
            query += ` LIMIT $${i++}`;
            params.push(options.limit);
        }
        if (options.offset) {
            query += ` OFFSET $${i++}`;
            params.push(options.offset);
        }

        const result = await this._query(query, params);
        return result.rows;
    }

    async findByUserId(userId) {
        const result = await this._query(
            'SELECT * FROM inventory WHERE user_id = $1 ORDER BY item_name ASC',
            [userId]
        );
        return result.rows;
    }

    async findByName(businessId, itemName) {
        const result = await this._query(
            'SELECT * FROM inventory WHERE business_id = $1 AND LOWER(TRIM(item_name)) = LOWER(TRIM($2))',
            [businessId, String(itemName || '')]
        );
        return result.rows[0] || null;
    }

    async findByNameIgnoreCase(businessId, itemName) {
        const result = await this._query(
            'SELECT * FROM inventory WHERE business_id = $1 AND LOWER(TRIM(item_name)) = LOWER(TRIM($2))',
            [businessId, String(itemName || '')]
        );
        return result.rows[0] || null;
    }

    async searchByName(businessId, searchTerm) {
        const result = await this._query(
            `SELECT * FROM inventory
             WHERE business_id = $1 AND LOWER(TRIM(item_name)) LIKE LOWER($2)
             ORDER BY item_name ASC`,
            [businessId, `%${String(searchTerm || '').trim()}%`]
        );
        return result.rows;
    }

    async findByNameWithFallback(businessId, itemName) {
        const cleanName = String(itemName || '').trim();
        const item = await this.findByNameIgnoreCase(businessId, cleanName);
        if (item) return item;

        const results = await this.searchByName(businessId, cleanName);
        return results.length > 0 ? results[0] : null;
    }

    async findLowStock(businessId, threshold = null) {
        if (threshold !== null && threshold !== undefined) {
          const t = Number(threshold);
          const result = await this._query(
              `SELECT * FROM inventory
               WHERE business_id = $1 AND quantity <= $2
               ORDER BY quantity ASC`,
              [businessId, t]
          );
          return result.rows;
        }
        const result = await this._query(
            `SELECT * FROM inventory
             WHERE business_id = $1 AND quantity <= COALESCE(reorder_level, 5)
             ORDER BY quantity ASC`,
            [businessId]
        );
        return result.rows;
    }

    async update(id, data) {
        const fields = [];
        const values = [];
        let i = 1;

        if (data.item_name !== undefined || data.itemName !== undefined) {
            fields.push(`item_name = $${i++}`);
            values.push(String(data.item_name ?? data.itemName ?? '').trim().replace(/\b\w/g, c => c.toUpperCase()));
        }
        if (data.quantity !== undefined) {
            fields.push(`quantity = $${i++}`);
            values.push(round3(toNumberOrThrow(data.quantity, 'quantity')));
        }
        if (data.cost_price !== undefined || data.costPrice !== undefined) {
            fields.push(`cost_price = $${i++}`);
            values.push(round2(toNumberOrThrow(data.cost_price ?? data.costPrice, 'cost_price')));
        }
        if (data.selling_price !== undefined || data.sellingPrice !== undefined) {
            fields.push(`selling_price = $${i++}`);
            values.push(round2(toNumberOrThrow(data.selling_price ?? data.sellingPrice, 'selling_price')));
        }
        if (data.last_purchase_cost !== undefined || data.lastPurchaseCost !== undefined) {
            fields.push(`last_purchase_cost = $${i++}`);
            values.push(round2(toNumberOrThrow(data.last_purchase_cost ?? data.lastPurchaseCost, 'last_purchase_cost')));
        }
        if (data.reorder_level !== undefined || data.reorderLevel !== undefined) {
            fields.push(`reorder_level = $${i++}`);
            values.push(round3(toNumberOrThrow(data.reorder_level ?? data.reorderLevel, 'reorder_level')));
        }
        if (data.businessId !== undefined || data.business_id !== undefined) {
            fields.push(`business_id = $${i++}`);
            values.push(data.businessId ?? data.business_id);
        }
        if (data.userId !== undefined || data.user_id !== undefined) {
            fields.push(`user_id = $${i++}`);
            values.push(data.userId ?? data.user_id);
        }
        if (data.base_unit !== undefined || data.baseUnit !== undefined) {
            fields.push(`base_unit = $${i++}`);
            values.push(data.base_unit ?? data.baseUnit);
        }

        fields.push('updated_at = NOW()');

        if (fields.length === 1) {
            throw new Error('No fields to update');
        }

        values.push(id);

        const result = await this._query(
            `UPDATE inventory SET ${fields.join(', ')} WHERE id = $${i}`,
            values
        );

        if (result.rowCount === 0) {
            throw new Error('Item not found or no changes made');
        }

        return this.findById(id);
    }

    async updateCostOnPurchase(inventoryId, quantity, unitCost) {
        const item = await this.findById(inventoryId);
        if (!item) throw new Error('Inventory item not found');

        const totalCurrentValue = (Number(item.quantity) || 0) * (Number(item.cost_price) || 0);
        const totalNewValue = Number(quantity) * Number(unitCost);
        const totalQuantity = (Number(item.quantity) || 0) + Number(quantity);
        const newCostPrice = totalQuantity > 0
            ? (totalCurrentValue + totalNewValue) / totalQuantity
            : Number(unitCost);

        return this.update(inventoryId, {
            quantity: round3(totalQuantity),
            cost_price: round2(newCostPrice),
            last_purchase_cost: round2(Number(unitCost)),
        });
    }

    async addStock(inventoryId, quantity) {
        const item = await this.findById(inventoryId);
        if (!item) throw new Error('Inventory item not found');
        return this.update(inventoryId, {
            quantity: round3((Number(item.quantity) || 0) + Number(quantity)),
        });
    }

    async reduceStock(inventoryId, quantity) {
        const item = await this.findById(inventoryId);
        if (!item) throw new Error('Inventory item not found');
        if ((Number(item.quantity) || 0) < Number(quantity)) {
            throw new Error(
                `Insufficient stock. Available: ${item.quantity}, Requested: ${quantity}`
            );
        }
        return this.update(inventoryId, {
            quantity: round3((Number(item.quantity) || 0) - Number(quantity)),
        });
    }

    // =============================================
    // ★ TRUTH ENGINE for Multi-Pack Sales
    // =============================================
    async resolveSalePricing(businessId, inventoryId, soldUnit) {
        if (!businessId) throw new Error('Business ID is required for pricing');
        if (!inventoryId) throw new Error('Inventory ID is required for pricing');

        const result = await this._query(
            'SELECT * FROM inventory WHERE id = $1 AND business_id = $2',
            [inventoryId, businessId]
        );
        const item = result.rows[0];
        if (!item) throw new Error('Inventory item not found');

        const baseUnit = String(item.base_unit || 'Piece').trim();
        const cleanSold = String(soldUnit || baseUnit).trim();

        if (cleanSold.toLowerCase() === baseUnit.toLowerCase()) {
            return {
                item,
                baseUnit,
                soldUnit: baseUnit,
                multiplier: 1,
                costPerBase: Number(item.cost_price) || 0,
                listPrice: Number(item.selling_price) || 0,
            };
        }

        const packResult = await this._query(
            'SELECT * FROM inventory_packs WHERE inventory_id = $1 AND LOWER(TRIM(pack_name)) = LOWER(TRIM($2))',
            [inventoryId, cleanSold]
        );
        const pack = packResult.rows[0];

        if (!pack) {
            throw new Error(`Pack "${cleanSold}" not found for "${item.item_name}". Create it in Inventory first.`);
        }

        const multiplier = Number(pack.multiplier);
        if (!Number.isFinite(multiplier) || multiplier <= 0) {
            throw new Error(`Invalid pack multiplier for "${cleanSold}"`);
        }

        return {
            item,
            baseUnit,
            soldUnit: pack.pack_name,
            multiplier,
            costPerBase: Number(item.cost_price) || 0,
            listPrice: Number(pack.selling_price) || Number(item.selling_price) || 0,
        };
    }

    async findPacksByInventoryId(inventoryId) {
        const result = await this._query(
            'SELECT * FROM inventory_packs WHERE inventory_id = $1 ORDER BY id ASC',
            [inventoryId]
        );
        return result.rows;
    }

    async findPackByName(inventoryId, packName) {
        if (!packName) return null;
        const result = await this._query(
            'SELECT * FROM inventory_packs WHERE inventory_id = $1 AND LOWER(TRIM(pack_name)) = LOWER(TRIM($2))',
            [inventoryId, String(packName).trim()]
        );
        return result.rows[0] || null;
    }

    async getSummary(businessId) {
        const result = await this._query(
            `SELECT
                COUNT(*)::int as total_items,
                COALESCE(SUM(quantity), 0) as total_quantity,
                COALESCE(SUM(quantity * cost_price), 0) as total_cost_value,
                COALESCE(SUM(quantity * selling_price), 0) as total_selling_value,
                COALESCE(SUM(quantity * (selling_price - cost_price)), 0) as total_profit,
                COUNT(CASE WHEN quantity <= COALESCE(reorder_level, 5) THEN 1 END)::int as low_stock_count
             FROM inventory
             WHERE business_id = $1`,
            [businessId]
        );

        const lowStockResult = await this._query(
            `SELECT id, item_name, quantity, COALESCE(reorder_level, 5) as reorder_level, base_unit
             FROM inventory
             WHERE business_id = $1 AND quantity <= COALESCE(reorder_level, 5)
             ORDER BY quantity ASC
             LIMIT 20`,
            [businessId]
        );

        const r = result.rows[0] || {};
        return {
            total_items: r.total_items || 0,
            total_quantity: Number(r.total_quantity) || 0,
            total_cost_value: Number(r.total_cost_value) || 0,
            total_selling_value: Number(r.total_selling_value) || 0,
            total_profit: Number(r.total_profit) || 0,
            low_stock_count: r.low_stock_count || 0,
            lowStockItems: lowStockResult.rows.map(row => ({
                id: row.id,
                item_name: row.item_name,
                quantity: Number(row.quantity) || 0,
                reorder_level: Number(row.reorder_level) || 5,
                base_unit: row.base_unit || 'Piece',
            })),
        };
    }

    async getTotalValue(businessId) {
        const result = await this._query(
            `SELECT
                COALESCE(SUM(quantity * cost_price), 0) as total_cost,
                COALESCE(SUM(quantity * selling_price), 0) as total_selling,
                COALESCE(SUM(quantity * (selling_price - cost_price)), 0) as total_profit
             FROM inventory
             WHERE business_id = $1`,
            [businessId]
        );
        const r = result.rows[0] || {};
        return {
            total_cost: Number(r.total_cost) || 0,
            total_selling: Number(r.total_selling) || 0,
            total_profit: Number(r.total_profit) || 0,
        };
    }

    async getItemsWithProfit(businessId) {
        const result = await this._query(
            `SELECT
                *,
                (selling_price - cost_price) as profit_per_item,
                CASE
                    WHEN selling_price > 0 THEN ((selling_price - cost_price) / selling_price) * 100
                    ELSE 0
                END as profit_margin
             FROM inventory
             WHERE business_id = $1
             ORDER BY item_name ASC`,
            [businessId]
        );
        return result.rows;
    }

    async findByIdWithProfit(id) {
        const result = await this._query(
            `SELECT
                *,
                (selling_price - cost_price) as profit_per_item,
                CASE
                    WHEN selling_price > 0 THEN ((selling_price - cost_price) / selling_price) * 100
                    ELSE 0
                END as profit_margin
             FROM inventory
             WHERE id = $1`,
            [id]
        );
        return result.rows[0] || null;
    }

    async delete(id) {
        const result = await this._query('DELETE FROM inventory WHERE id = $1', [id]);
        return result.rowCount > 0;
    }

    async countByBusinessId(businessId, filters = {}) {
        let query = 'SELECT COUNT(*)::int as count FROM inventory WHERE business_id = $1';
        const params = [businessId];
        let i = 2;

        if (filters.search) {
            query += ` AND LOWER(TRIM(item_name)) LIKE LOWER($${i++})`;
            params.push(`%${String(filters.search).trim()}%`);
        }

        const result = await this._query(query, params);
        return result.rows[0]?.count || 0;
    }
}

module.exports = InventoryRepository;