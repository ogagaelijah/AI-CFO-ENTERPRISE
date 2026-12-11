// src/application/useCases/inventory/AdjustStockUseCase.js
// v1.2.0 — Permanent fix.
//          - Adds soldUnit support: backend resolves multiplier (same rule as Sales), frontend never converts.
//          - Adds movement log: ADJUSTMENT_IN / ADJUSTMENT_OUT with before/after + reason/notes.
//          - Adds businessId check (falls back to user_id for old routes).
//          - Keeps round3() + Number() from v1.1.0.
//          - Backward-compatible: inventoryMovementRepository is optional.

const round3 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 1000) / 1000;
const round2 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 100) / 100;

/**
 * Adjust Stock Use Case
 *
 * Manually adjusts inventory stock levels.
 * Used for: stock count corrections, damaged goods, returns, etc.
 *
 * IMPORTANT: This is for MANUAL adjustments only.
 * Automatic stock changes (Purchase → IN, Sale → OUT) are handled by the Transaction Engine.
 *
 * adjustment: Number, in soldUnit (if soldUnit provided) or base units (if not).
 * soldUnit: Optional. e.g. 'Carton', 'Pack', 'Piece'. If provided, backend resolves multiplier from DB.
 *           If not provided, adjustment is treated as base units (old behavior).
 */
class AdjustStockUseCase {
    constructor({ inventoryRepository, inventoryMovementRepository = null }) {
        this.inventoryRepository = inventoryRepository;
        this.inventoryMovementRepository = inventoryMovementRepository;
    }

    async execute({
        userId,
        businessId = null,
        inventoryItemId,
        adjustment, // Positive = add stock, Negative = remove stock. In soldUnit if soldUnit given, else base units.
        soldUnit = null,
        reason = '',
        notes = '',
    }) {
        // Validate
        if (!userId) {
            throw new Error('User ID is required');
        }

        if (!inventoryItemId) {
            throw new Error('Inventory item ID is required');
        }

        if (adjustment === undefined || adjustment === null) {
            throw new Error('Adjustment amount is required');
        }

        const numericAdjustment = Number(adjustment);
        if (isNaN(numericAdjustment) || numericAdjustment === 0) {
            throw new Error('Adjustment must be a non-zero number');
        }

        // Check if item exists
        const existingItem = await this.inventoryRepository.findById(inventoryItemId);
        if (!existingItem) {
            throw new Error(`Inventory item with ID ${inventoryItemId} not found`);
        }

        // ★ FIXED v1.2.0: Check businessId if provided (multi-staff business), else fall back to user_id (old routes).
        if (businessId && existingItem.business_id !== undefined && existingItem.business_id !== null) {
            if (Number(existingItem.business_id) !== Number(businessId)) {
                throw new Error('Access denied');
            }
        } else if (existingItem.user_id !== userId) {
            throw new Error('Access denied');
        }

        // ★ FIXED v1.2.0: Resolve multiplier if soldUnit provided. Same truth engine as Sales.
        // No soldUnit → treat adjustment as base units (backward-compatible).
        let multiplier = 1;
        if (soldUnit && typeof this.inventoryRepository.resolveSalePricing === 'function') {
            try {
                const pricing = await this.inventoryRepository.resolveSalePricing(
                    businessId || existingItem.business_id,
                    inventoryItemId,
                    soldUnit
                );
                if (pricing && Number(pricing.multiplier)) {
                    multiplier = Number(pricing.multiplier);
                }
            } catch (e) {
                // If pack not found, let it fall through to base units and log it.
                // Do NOT silently guess — throw a clear error if soldUnit was explicitly requested but not found.
                throw new Error(`Pack "${soldUnit}" not found for "${existingItem.item_name}". Use base unit or create the pack first.`);
            }
        }

        const baseAdjustment = round3(numericAdjustment * multiplier);

        // Calculate new quantity (using round3 to prevent drift)
        const currentQuantity = Number(existingItem.quantity) || 0;
        const newQuantity = round3(currentQuantity + baseAdjustment);

        if (newQuantity < 0) {
            throw new Error(
                `Cannot adjust stock. Current quantity: ${currentQuantity}, ` +
                `Adjustment: ${baseAdjustment} base units ( ${numericAdjustment} x ${soldUnit || existingItem.base_unit || 'Piece'} ) would result in negative stock.`
            );
        }

        // Update inventory
        const updatedItem = await this.inventoryRepository.update(inventoryItemId, {
            quantity: newQuantity,
        });

        // ★ FIXED v1.2.0: Log movement for audit trail. Optional repo — old routes without it still work.
        if (this.inventoryMovementRepository) {
            try {
                const unitCost = Number(existingItem.cost_price) || 0;
                await this.inventoryMovementRepository.create({
                    inventoryItemId,
                    businessId: businessId || existingItem.business_id,
                    userId,
                    movementType: baseAdjustment > 0 ? 'ADJUSTMENT_IN' : 'ADJUSTMENT_OUT',
                    quantity: Math.abs(baseAdjustment),
                    unitCost,
                    totalCost: round2(Math.abs(baseAdjustment) * unitCost),
                    quantityBefore: currentQuantity,
                    quantityAfter: newQuantity,
                    costPriceBefore: unitCost,
                    costPriceAfter: unitCost,
                    referenceType: 'ADJUSTMENT',
                    referenceId: inventoryItemId,
                    reason: reason || 'Manual stock adjustment',
                    notes: notes || '',
                    metadata: { soldUnit: soldUnit || existingItem.base_unit || 'Piece', multiplier, rawAdjustment: numericAdjustment },
                    createdAt: new Date(),
                });
            } catch (e) {
                // Movement log must never block the adjustment itself. Log and continue.
                console.error('[AdjustStockUseCase] movement log failed:', e.message);
            }
        }

        return {
            success: true,
            inventoryItem: updatedItem,
            previousQuantity: currentQuantity,
            newQuantity: newQuantity,
            adjustment: baseAdjustment,
            rawAdjustment: numericAdjustment,
            soldUnit: soldUnit || existingItem.base_unit || 'Piece',
            unitMultiplier: multiplier,
            message: `Stock adjusted by ${baseAdjustment} base units (${numericAdjustment} x ${soldUnit || existingItem.base_unit || 'Piece'})`,
        };
    }
}

module.exports = AdjustStockUseCase;