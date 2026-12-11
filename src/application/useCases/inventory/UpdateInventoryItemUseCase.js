// src/application/useCases/inventory/UpdateInventoryItemUseCase.js
// v1.1.0 — Permanent decimal fix.
//          - Forces Number() + isFinite on costPrice / sellingPrice / reorderLevel (blocks "abc" -> 0 silent bug).
//          - Adds round2() for prices, round3() for reorderLevel (prevents 0.1+0.2 drift).
//          - FIX: Duplicate check uses businessId (was using userId, searched wrong tenant).
//          - FIX: Ownership check uses businessId if provided, falls back to user_id for old routes.
//          - Quantity is NOT editable here — use AdjustStockUseCase for quantity.

const round2 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 100) / 100;
const round3 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 1000) / 1000;

/**
 * Update Inventory Item Use Case
 *
 * Updates an existing inventory item's details.
 * Fields: item_name, cost_price, selling_price, reorder_level, base_unit
 * Quantity is NOT updated here — use AdjustStockUseCase.
 */
class UpdateInventoryItemUseCase {
    constructor({ inventoryRepository }) {
        this.inventoryRepository = inventoryRepository;
    }

    async execute({
        userId,
        businessId = null,
        id,
        name = null,
        costPrice = null,
        sellingPrice = null,
        reorderLevel = null,
        baseUnit = null,
    }) {
        // Validate
        if (!userId) {
            throw new Error('User ID is required');
        }

        if (!id) {
            throw new Error('Inventory item ID is required');
        }

        // Check if item exists
        const existingItem = await this.inventoryRepository.findById(id);
        if (!existingItem) {
            throw new Error(`Inventory item with ID ${id} not found`);
        }

        // ★ FIXED v1.1.0: Check businessId if provided, else fall back to user_id (old routes).
        if (businessId && existingItem.business_id !== undefined && existingItem.business_id !== null) {
            if (Number(existingItem.business_id) !== Number(businessId)) {
                throw new Error('Access denied');
            }
        } else if (existingItem.user_id !== userId) {
            throw new Error('Access denied');
        }

        // Build update data
        const updateData = {};

        if (name !== null && name !== undefined && String(name).trim() !== '') {
            // ★ FIXED v1.1.0: Duplicate check must use businessId, not userId.
            // InventoryRepository.findByNameIgnoreCase(businessId, itemName)
            const searchBusinessId = businessId || existingItem.business_id || existingItem.user_id;
            const duplicate = await this.inventoryRepository.findByNameIgnoreCase(searchBusinessId, String(name).trim());
            if (duplicate && Number(duplicate.id) !== Number(id)) {
                throw new Error(`Item "${name}" already exists in inventory`);
            }
            updateData.item_name = String(name).trim();
        }

        if (costPrice !== null && costPrice !== undefined && costPrice !== '') {
            const num = Number(costPrice);
            if (!Number.isFinite(num) || num < 0) {
                throw new Error('Cost price must be a valid number and cannot be negative');
            }
            updateData.cost_price = round2(num);
        }

        if (sellingPrice !== null && sellingPrice !== undefined && sellingPrice !== '') {
            const num = Number(sellingPrice);
            if (!Number.isFinite(num) || num < 0) {
                throw new Error('Selling price must be a valid number and cannot be negative');
            }
            updateData.selling_price = round2(num);
        }

        if (reorderLevel !== null && reorderLevel !== undefined && reorderLevel !== '') {
            const num = Number(reorderLevel);
            if (!Number.isFinite(num) || num < 0) {
                throw new Error('Reorder level must be a valid number and cannot be negative');
            }
            updateData.reorder_level = round3(num);
        }

        if (baseUnit !== null && baseUnit !== undefined && String(baseUnit).trim() !== '') {
            updateData.base_unit = String(baseUnit).trim();
        }

        if (Object.keys(updateData).length === 0) {
            throw new Error('No fields to update');
        }

        // Update the item
        const updatedItem = await this.inventoryRepository.update(id, updateData);

        return {
            success: true,
            inventoryItem: updatedItem,
            message: 'Inventory item updated successfully',
        };
    }
}

module.exports = UpdateInventoryItemUseCase;