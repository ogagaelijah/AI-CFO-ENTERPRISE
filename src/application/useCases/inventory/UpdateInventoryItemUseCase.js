// src/application/useCases/inventory/UpdateInventoryItemUseCase.js
// v1.1.1 — M6 gate + Base Unit lock.
//          FIX vs v1.1.0: baseUnit change REJECTED here too, not just in route.
//          Route v1.10.1 already rejects it, but a direct UseCase caller could
//          bypass the route. Same value sent back (edit form) is allowed —
//          only a DIFFERENT value is rejected. Change base unit = create new item.
//          Preserves v1.1.0: decimal fix, round2/round3, duplicate check uses
//          businessId, ownership check, quantity NOT editable here.

const round2 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 100) / 100;
const round3 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 1000) / 1000;

/**
 * Update Inventory Item Use Case
 *
 * Updates an existing inventory item's details.
 * Fields: item_name, cost_price, selling_price, reorder_level
 * Quantity is NOT updated here — use AdjustStockUseCase.
 * Base unit is LOCKED after creation — use create new item to change it.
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
        if (!userId) {
            throw new Error('User ID is required');
        }

        if (!id) {
            throw new Error('Inventory item ID is required');
        }

        const existingItem = await this.inventoryRepository.findById(id);
        if (!existingItem) {
            throw new Error(`Inventory item with ID ${id} not found`);
        }

        if (businessId && existingItem.business_id !== undefined && existingItem.business_id !== null) {
            if (Number(existingItem.business_id) !== Number(businessId)) {
                throw new Error('Access denied');
            }
        } else if (existingItem.user_id !== userId) {
            throw new Error('Access denied');
        }

        // ★ v1.1.1 FIX: Base Unit locked — same rule as route v1.10.1.
        // Same value sent back is allowed. Different value is rejected.
        if (baseUnit !== null && baseUnit !== undefined && String(baseUnit).trim() !== '') {
            if (String(baseUnit).trim() !== String(existingItem.base_unit || '')) {
                throw new Error(`Base unit cannot be changed from "${existingItem.base_unit}" after creation. Create a new item instead.`);
            }
        }

        const updateData = {};

        if (name !== null && name !== undefined && String(name).trim() !== '') {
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

        // ★ REMOVED: no longer `updateData.base_unit = ...` — locked.

        if (Object.keys(updateData).length === 0) {
            throw new Error('No fields to update');
        }

        const updatedItem = await this.inventoryRepository.update(id, updateData);

        return {
            success: true,
            inventoryItem: updatedItem,
            message: 'Inventory item updated successfully',
        };
    }
}

module.exports = UpdateInventoryItemUseCase;