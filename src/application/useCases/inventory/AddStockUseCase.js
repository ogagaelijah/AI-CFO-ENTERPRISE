// src/application/useCases/inventory/AddStockUseCase.js
// v1.1.0 — Adds optional sellingPrice + Cost > Selling guard.
//          FIX: v1.0.0 let new Cost exceed Selling -> negative profit, invisible to user.
//          - sellingPrice (optional): if given, updates selling_price.
//          - Guard: effectiveCost > effectiveSelling -> throw, in ALL cases:
//              * newCost + oldSelling, * newCost + newSelling, * oldCost + newSelling.
//          - Base Unit is NEVER changed here. Sold Unit is only the pack added in,
//            converted to base units via multiplier.
// v1.0.0 — Dedicated RESTOCK for an EXISTING item.
//          Separated from AdjustStockUseCase (corrections) and POST / (create item).
//          - quantity MUST be > 0, in soldUnit if given, else base units.
//          - Resolves multiplier via resolveSalePricing — same truth engine as Sales / Adjust.
//          - Logs movement: IN / PURCHASE with before/after + reason/notes.
//          - Optional costPrice: if provided, updates cost_price + last_purchase_cost.
//          - BusinessId check same as AdjustStockUseCase v1.2.0.

const round3 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 1000) / 1000;
const round2 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 100) / 100;

class AddStockUseCase {
  constructor({ inventoryRepository, inventoryMovementRepository = null }) {
    this.inventoryRepository = inventoryRepository;
    this.inventoryMovementRepository = inventoryMovementRepository;
  }

  async execute({
    userId,
    businessId = null,
    inventoryItemId,
    quantity, // > 0. In soldUnit if soldUnit given, else base units.
    soldUnit = null,
    costPrice = null, // Optional new purchase cost per BASE unit
    sellingPrice = null, // ★ NEW v1.1.0: Optional new selling price per BASE unit
    reason = '',
    notes = '',
  }) {
    if (!userId) throw new Error('User ID is required');
    if (!inventoryItemId) throw new Error('Inventory item ID is required');
    if (quantity === undefined || quantity === null) throw new Error('Quantity is required');

    const numericQty = Number(quantity);
    if (!Number.isFinite(numericQty) || numericQty <= 0) {
      throw new Error('Quantity must be greater than 0');
    }
    if (costPrice !== null && costPrice !== undefined && costPrice !== '') {
      const c = Number(costPrice);
      if (!Number.isFinite(c) || c < 0) throw new Error('Cost price cannot be negative');
    }
    if (sellingPrice !== null && sellingPrice !== undefined && sellingPrice !== '') {
      const s = Number(sellingPrice);
      if (!Number.isFinite(s) || s < 0) throw new Error('Selling price cannot be negative');
    }

    const existingItem = await this.inventoryRepository.findById(inventoryItemId);
    if (!existingItem) throw new Error(`Inventory item with ID ${inventoryItemId} not found`);

    if (businessId && existingItem.business_id !== undefined && existingItem.business_id !== null) {
      if (Number(existingItem.business_id) !== Number(businessId)) throw new Error('Access denied');
    } else if (existingItem.user_id !== userId) {
      throw new Error('Access denied');
    }

    // Resolve multiplier — same rule as Sales / Adjust. No soldUnit = base units.
    let multiplier = 1;
    if (soldUnit && typeof this.inventoryRepository.resolveSalePricing === 'function') {
      try {
        const pricing = await this.inventoryRepository.resolveSalePricing(
          businessId || existingItem.business_id,
          inventoryItemId,
          soldUnit
        );
        if (pricing && Number(pricing.multiplier)) multiplier = Number(pricing.multiplier);
      } catch (e) {
        throw new Error(`Pack "${soldUnit}" not found for "${existingItem.item_name}". Use base unit or create the pack first.`);
      }
    }

    const baseQty = round3(numericQty * multiplier);
    const currentQuantity = Number(existingItem.quantity) || 0;
    const newQuantity = round3(currentQuantity + baseQty);

    // Cost / Selling: new wins if sent, else keep existing
    const hasNewCost = costPrice !== null && costPrice !== undefined && costPrice !== '';
    const hasNewSelling = sellingPrice !== null && sellingPrice !== undefined && sellingPrice !== '';
    const oldCost = Number(existingItem.cost_price) || 0;
    const oldSelling = Number(existingItem.selling_price) || 0;
    const effectiveUnitCost = hasNewCost ? Number(costPrice) : oldCost;
    const effectiveSellingPrice = hasNewSelling ? Number(sellingPrice) : oldSelling;

    // ★ NEW v1.1.0: Cost can never exceed Selling — prevents silent negative profit.
    // Only enforced when a selling price exists (old or new). If item has 0 selling
    // (e.g. not yet priced), we allow it — user will set selling in Edit.
    if (effectiveSellingPrice > 0 && effectiveUnitCost > effectiveSellingPrice) {
      throw new Error(`Selling price ₦${effectiveSellingPrice.toLocaleString()} cannot be less than cost price ₦${effectiveUnitCost.toLocaleString()}. Raise selling price first.`);
    }

    const updateData = { quantity: newQuantity };
    if (hasNewCost) {
      updateData.cost_price = effectiveUnitCost;
      updateData.last_purchase_cost = effectiveUnitCost;
    }
    if (hasNewSelling) {
      updateData.selling_price = effectiveSellingPrice;
    }

    const updatedItem = await this.inventoryRepository.update(inventoryItemId, updateData);

    if (this.inventoryMovementRepository) {
      try {
        await this.inventoryMovementRepository.create({
          inventoryItemId,
          businessId: businessId || existingItem.business_id,
          userId,
          movementType: 'IN',
          quantity: baseQty,
          unitCost: effectiveUnitCost,
          totalCost: round2(baseQty * effectiveUnitCost),
          quantityBefore: currentQuantity,
          quantityAfter: newQuantity,
          costPriceBefore: oldCost,
          costPriceAfter: effectiveUnitCost,
          referenceType: 'PURCHASE',
          referenceId: inventoryItemId,
          reason: reason || 'Restock — added stock',
          notes: notes || '',
          metadata: {
            soldUnit: soldUnit || existingItem.base_unit || 'Piece',
            multiplier,
            rawQuantity: numericQty,
            sellingPriceBefore: oldSelling,
            sellingPriceAfter: effectiveSellingPrice,
          },
          createdAt: new Date(),
        });
      } catch (e) {
        console.error('[AddStockUseCase] movement log failed:', e.message);
      }
    }

    return {
      success: true,
      inventoryItem: updatedItem,
      previousQuantity: currentQuantity,
      newQuantity,
      quantityAdded: baseQty,
      rawQuantity: numericQty,
      soldUnit: soldUnit || existingItem.base_unit || 'Piece',
      unitMultiplier: multiplier,
      unitCost: effectiveUnitCost,
      sellingPrice: effectiveSellingPrice,
      newSellingPrice: effectiveSellingPrice,
      message: `Added ${baseQty} base units (${numericQty} x ${soldUnit || existingItem.base_unit || 'Piece'}) to "${existingItem.item_name}"`,
    };
  }
}

module.exports = AddStockUseCase;