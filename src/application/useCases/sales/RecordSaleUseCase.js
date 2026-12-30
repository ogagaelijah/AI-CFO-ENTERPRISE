// src/application/useCases/sales/RecordSaleUseCase.js
// v4.0.4 — Debtor ledger tally fix: total_owed = total credit given.
//          _createOrUpdateDebtor increments total_owed by full sale
//          amount (balanceRemaining + paidAmount), was balance only,
//          so PARTIAL sales broke total_owed = amount_paid + balance.
//          Reuses PAID debtor row (reopens) so lifetime cumulative
//          does not reset. Backfill existing rows separately.
// v4.0.3 — Universal Base Unit Math Engine.
//          - Removes ALL frontend math trust for multiplier + cost.
//          - Uses InventoryRepository.resolveSalePricing(businessId, inventoryId, soldUnit) for DB multiplier + cost.
//          - Selling price is editable at sale (discount override), else uses DB list price.
//          - FIX v4.0.1: Restores _findOrCreateInventoryItem (Telegram + name-only sales).
//          - FIX v4.0.1: Single-item path passes soldUnit through (no hardcoded 'Piece').
//          - FIX v4.0.1: Single-item unitPrice NaN → falls back to DB list price.
//          - FIX v4.0.2: PARTIAL + amount >= backend total auto-promotes to PAID. Balance never negative.
//          - FIX v4.0.3: Forwards base_qty / sold_unit / unit_multiplier to SaleRepository.create().
//                        Was built in Sale entity but dropped in create() → repo defaulted to 0 / 'Piece' / 1.
//                        Now sale history correctly shows Quarter Bag / Half Carton / etc.
//          - Preserves Offline Sync (clientId idempotency + UNIQUE race catch).
//          - Preserves Debtor, Payment, Notification, Customer, Movement (log-only) logic.

const Sale = require('../../../domain/entities/Sale');
const { withTransaction } = require('../../../infrastructure/database/sqlite/connection');
const UserRepository = require('../../../infrastructure/database/sqlite/repositories/UserRepository');
const NotificationRepository = require('../../../infrastructure/database/sqlite/repositories/NotificationRepository');
const { sendBulkPushNotifications } = require('../../../infrastructure/services/notifications/ExpoPushService');

// Helper to prevent floating-point drift
const round3 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 1000) / 1000;
const round2 = (num) => Math.round((Number(num) || 0 + Number.EPSILON) * 100) / 100;

class RecordSaleUseCase {
    constructor(
        saleRepository,
        inventoryRepository,
        debtorRepository,
        customerRepository = null,
        paymentRepository = null,
        inventoryMovementRepository = null,
    ) {
        this.saleRepository = saleRepository;
        this.inventoryRepository = inventoryRepository;
        this.debtorRepository = debtorRepository;
        this.customerRepository = customerRepository;
        this.paymentRepository = paymentRepository;
        this.inventoryMovementRepository = inventoryMovementRepository;
        this.userRepository = new UserRepository();
        this.notificationRepository = new NotificationRepository();
    }

    async execute({
        clientId,
        userId,
        businessId,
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
        soldUnit = 'Piece',
        dueDays = null,
        // Note: totalCost, totalRevenue, totalProfit, unitMultiplier are explicitly ignored.
        // Frontend sends: quantity + soldUnit + sellingPrice (override). Backend resolves multiplier + cost.
    }) {
        if (!userId) throw new Error('User ID is required');
        if (!businessId) throw new Error('Business ID is required');

        try {
            // ★ IDEMPOTENCY GUARD — fast path for offline sync
            if (clientId) {
                const existingSale = await this.saleRepository.findByClientId(businessId, clientId);
                if (existingSale) {
                    return { success: true, sale: existingSale, isDuplicate: true };
                }
            }

            let finalDueDate = null;
            if (dueDays !== null && dueDays !== undefined) {
                finalDueDate = new Date();
                finalDueDate.setDate(finalDueDate.getDate() + Number(dueDays));
            }

            if (items && items.length > 0) {
                return this._executeMultiItem({
                    clientId, userId, businessId, items, customerName, customerPhone, customerId, customerType,
                    paymentStatus, amountPaid, saleDate, skipInventory, notes, finalDueDate,
                });
            }

            return this._executeSingleItem({
                clientId, userId, businessId, itemName, quantity, unitPrice,
                customerName, customerPhone, customerId, customerType, paymentStatus, amountPaid,
                skipInventory, inventoryId, saleDate, notes, soldUnit, finalDueDate,
            });
        } catch (err) {
            // ★ RACE CONDITION GUARD — slow path for offline sync duplicates
            const msg = err?.message || '';
            const isUniqueViolation =
                /UNIQUE constraint failed/i.test(msg) ||
                /duplicate key/i.test(msg) ||
                /already exists/i.test(msg) ||
                err?.code === 'SQLITE_CONSTRAINT_UNIQUE' ||
                err?.code === '23505';

            if (clientId && isUniqueViolation) {
                const existingSale = await this.saleRepository.findByClientId(businessId, clientId);
                if (existingSale) {
                    console.log(`[RecordSaleUseCase] Race detected for clientId ${clientId}. Returning existing sale.`);
                    return { success: true, sale: existingSale, isDuplicate: true };
                }
            }

            throw err;
        }
    }

    async _sendSaleNotification({ businessId, cashierId, customerName, itemNames, totalRevenue, invoiceNo }) {
        const bodyText = `${customerName} bought ${itemNames} for ₦${Number(totalRevenue).toLocaleString()}`;
        const titleText = `🛒 New Sale: ${invoiceNo}`;

        let members = [];
        try {
            members = await this.userRepository.findAllByBusinessId(businessId, null);
        } catch (error) {
            console.error('[RecordSaleUseCase] Failed to load notification recipients:', error.message);
            return;
        }

        const cashier = members.find(m => m.user_id === cashierId);
        const isCashierOwner = cashier && cashier.role === 'OWNER';

        if (isCashierOwner) {
            return;
        }

        const owners = members.filter(m => m.role === 'OWNER');
        if (owners.length === 0) return;

        for (const owner of owners) {
            try {
                await this.notificationRepository.create({
                    user_id: owner.user_id,
                    title: titleText,
                    message: bodyText,
                    type: 'NEW_SALE',
                    is_read: false,
                    created_at: new Date().toISOString(),
                });
            } catch (error) {
                console.error(`[RecordSaleUseCase] Web notification failed for owner ${owner.user_id}:`, error.message);
            }
        }

        try {
            const tokens = owners.map(m => m.push_token).filter(Boolean);
            if (tokens.length > 0) {
                await sendBulkPushNotifications(tokens, titleText, bodyText, { screen: 'History', saleId: invoiceNo });
            }
        } catch (error) {
            console.error('[RecordSaleUseCase] Push notification failed:', error.message);
        }
    }

    async _writeStockMovement({
        businessId, userId, inventoryItemId, quantity, unitCost,
        quantityBefore, quantityAfter, referenceId, createdAt, notes = '',
    }) {
        if (!this.inventoryMovementRepository) return;

        try {
            const totalCost = round2(Number(quantity) * (Number(unitCost) || 0));
            await this.inventoryMovementRepository.create({
                inventoryItemId,
                businessId,
                userId,
                movementType: 'OUT',
                quantity: Number(quantity),
                unitCost: Number(unitCost) || 0,
                totalCost,
                quantityBefore: Number(quantityBefore) || 0,
                quantityAfter: Number(quantityAfter) || 0,
                costPriceBefore: Number(unitCost) || 0,
                costPriceAfter: Number(unitCost) || 0,
                referenceType: 'SALE',
                referenceId,
                reason: 'Stock reduced by sale',
                notes: notes || '',
                metadata: {},
                createdAt,
            });
        } catch (err) {
            console.error('[RecordSaleUseCase] movement write failed:', err.message, { businessId, inventoryItemId, quantity, referenceId });
        }
    }

    async _findOrCreateCustomer({ businessId, customerName, customerPhone, customerId, customerType, userId }) {
        let finalCustomerId = customerId || null;
        let finalCustomerType = customerType || 'CUSTOMER';

        if (!customerName || !this.customerRepository) {
            return { customerId: finalCustomerId, customerType: finalCustomerType };
        }

        const existing = await this.customerRepository.findByBusinessId(businessId, { search: customerName, limit: 1 });
        if (existing && existing.length > 0) {
            if (customerPhone && !existing[0].phone) {
                try {
                    await this.customerRepository.update(existing[0].id, { phone: customerPhone });
                } catch (e) {
                    console.error('Failed to update customer phone:', e.message);
                }
            }
            return { customerId: existing[0].id, customerType: existing[0].type || 'CUSTOMER' };
        }

        const Customer = require('../../../domain/entities/Customer');
        const created = await this.customerRepository.create(new Customer({
            businessId,
            name: customerName,
            phone: customerPhone || null,
            type: 'CUSTOMER',
        }));
        return { customerId: created.id, customerType: created.type || 'CUSTOMER' };
    }

    // ★ RESTORED v4.0.1: Needed for Telegram + name-only sales + new items.
    // Finds by ID, then by normalized name, then auto-creates with quantity 0.
    // Does NOT set pricing — pricing comes from resolveSalePricing() after this.
    async _findOrCreateInventoryItem({ userId, businessId, itemName, inventoryId }) {
        if (!itemName && !inventoryId) return null;

        let item = null;
        if (inventoryId) {
            item = await this.inventoryRepository.findById(inventoryId);
        }
        if (!item && itemName) {
            item = await this.inventoryRepository.findByNameIgnoreCase(businessId, itemName);
        }
        if (item) return item;

        const newItem = await this.inventoryRepository.create({
            user_id: userId,
            business_id: businessId,
            item_name: itemName,
            quantity: 0,
            cost_price: 0,
            selling_price: 0,
            last_purchase_cost: 0,
            reorder_level: 5,
        });
        return await this.inventoryRepository.findById(newItem.id);
    }

    async _createPaymentIfApplicable({ businessId, userId, amount, paymentDate, invoiceNo, referenceId }) {
        if (!this.paymentRepository) return;
        if (!amount || amount <= 0) return;

        await this.paymentRepository.create({
            businessId,
            userId,
            type: 'RECEIVED',
            amount,
            paymentDate,
            referenceType: 'SALE',
            referenceId,
            paymentMethod: 'CASH',
            notes: `Payment for ${invoiceNo}`,
        });
    }

    async _createOrUpdateDebtor({
        businessId, userId, customerName, customerPhone, customerId, balanceRemaining, paidAmount,
        referenceId, notes, finalDueDate,
    }) {
        if (!customerName || balanceRemaining <= 0) return;

        const existing = await this.debtorRepository.findByCustomerName(businessId, customerName);
        // ★ v4.0.4: prefer open debtor, else reuse PAID row (reopen)
        // so lifetime total_owed/amount_paid cumulative does not reset.
        const openDebtor =
            (existing || []).find(d => Number(d.balance_remaining) > 0) ||
            (existing || [])[0] ||
            null;

        // ★ v4.0.4: total_owed = total credit given = full sale amount.
        const creditGiven = round2(Number(balanceRemaining || 0) + Number(paidAmount || 0));

        if (openDebtor) {
            const updateData = {
                total_owed: round2(Number(openDebtor.total_owed || 0) + creditGiven),
                balance_remaining: round2(Number(openDebtor.balance_remaining || 0) + balanceRemaining),
                amount_paid: round2(Number(openDebtor.amount_paid || 0) + paidAmount),
                status: 'ACTIVE',
            };
            if (finalDueDate) updateData.due_date = finalDueDate.toISOString();
            if (customerPhone && !openDebtor.customer_phone) updateData.customer_phone = customerPhone;

            await this.debtorRepository.update(openDebtor.id, updateData);
        } else {
            const fallbackDate = new Date();
            fallbackDate.setDate(fallbackDate.getDate() + 3);
            const dueDateToSave = finalDueDate ? finalDueDate.toISOString() : fallbackDate.toISOString();

            await this.debtorRepository.create({
                user_id: userId,
                business_id: businessId,
                customer_name: customerName,
                customer_phone: customerPhone || null,
                customer_id: customerId || null,
                // ★ v4.0.4: was balanceRemaining only
                total_owed: creditGiven,
                balance_remaining: balanceRemaining,
                amount_paid: paidAmount,
                status: 'ACTIVE',
                reference_type: 'SALE',
                reference_id: referenceId,
                notes: notes || '',
                due_date: dueDateToSave,
            });
        }
    }

    async _executeMultiItem({
        clientId,
        userId, businessId, items, customerName, customerPhone, customerId, customerType,
        paymentStatus, amountPaid, saleDate, skipInventory, notes, finalDueDate,
    }) {
        if (items.length === 0) throw new Error('At least one item is required');
        if (!customerName) throw new Error('Customer name is required');

        let resultToReturn = null;

        await withTransaction(async () => {
            const { customerId: finalCustomerId, customerType: finalCustomerType } =
                await this._findOrCreateCustomer({
                    businessId, customerName, customerPhone, customerId, customerType, userId,
                });

            const processedItems = [];
            const stockToReduce = [];
            let totalQuantity = 0;
            let totalCogs = 0;
            let totalRevenueValue = 0;
            let totalBaseQty = 0;

            for (const raw of items) {
                const qty = Number(raw.quantity) || 1;
                const soldUnit = raw.soldUnit || 'Piece';
                // Selling price is editable at sale (discount). Null/empty = use DB list price.
                const frontendSellingPrice = (raw.sellingPrice !== undefined && raw.sellingPrice !== null && raw.sellingPrice !== '')
                    ? Number(raw.sellingPrice)
                    : null;
                if (frontendSellingPrice !== null && (!Number.isFinite(frontendSellingPrice) || frontendSellingPrice < 0)) {
                    throw new Error(`Selling price for "${raw.name}" cannot be negative`);
                }

                let resolvedMultiplier = 1;
                let resolvedCostPerBase = 0;
                let resolvedListPrice = 0;
                let finalItemName = raw.name;
                let finalInventoryId = raw.inventoryId || null;

                if (!skipInventory) {
                    // ★ 1. Resolve item first (ID → name → auto-create) — preserves Telegram + name-only
                    const item = await this._findOrCreateInventoryItem({
                        userId, businessId, itemName: raw.name, inventoryId: raw.inventoryId,
                    });
                    if (item) {
                        finalInventoryId = item.id;
                        finalItemName = item.item_name || raw.name;

                        // ★ 2. THE TRUTH ENGINE: multiplier + cost + list price from DB only
                        const pricing = await this.inventoryRepository.resolveSalePricing(
                            businessId, item.id, soldUnit
                        );

                        resolvedMultiplier = pricing.multiplier;
                        resolvedCostPerBase = pricing.costPerBase;
                        resolvedListPrice = pricing.listPrice;

                        const baseQty = round3(qty * resolvedMultiplier);

                        if (Number(item.quantity) < baseQty) {
                            throw new Error(
                                `Insufficient stock for "${finalItemName}". ` +
                                `Available: ${item.quantity} base units, Requested: ${baseQty} base units`
                            );
                        }

                        stockToReduce.push({
                            id: finalInventoryId,
                            quantity: baseQty,
                            unitCost: resolvedCostPerBase,
                            quantityBefore: Number(item.quantity) || 0,
                            quantityAfter: round3((Number(item.quantity) || 0) - baseQty),
                        });

                        totalBaseQty = round3(totalBaseQty + baseQty);
                    }
                }

                // Selling price: frontend override wins if provided, else DB list price
                const sellPrice = frontendSellingPrice !== null ? frontendSellingPrice : resolvedListPrice;

                const baseQty = round3(qty * resolvedMultiplier);
                const itemRevenue = round2(qty * sellPrice);
                const itemCogs = round2(baseQty * resolvedCostPerBase);

                totalQuantity = round3(totalQuantity + qty);
                totalRevenueValue = round2(totalRevenueValue + itemRevenue);
                totalCogs = round2(totalCogs + itemCogs);

                processedItems.push({
                    name: finalItemName,
                    quantity: qty,
                    soldUnit: soldUnit,
                    unitMultiplier: resolvedMultiplier,
                    unitCost: resolvedCostPerBase,
                    sellingPrice: sellPrice,
                    inventoryId: finalInventoryId,
                    total: itemRevenue,
                    cogs: itemCogs,
                    profit: round2(itemRevenue - itemCogs),
                });
            }

            const grossProfit = round2(totalRevenueValue - totalCogs);
            const marginPct = totalRevenueValue > 0 ? (grossProfit / totalRevenueValue) * 100 : 0;
            const itemNames = processedItems.map(i => i.name).join(', ');

            // ★ FIXED v4.0.2: Backend is final truth for payment status. Frontend estimate may differ.
            // PARTIAL + amount >= backend total => PAID. Balance never negative.
            let effectivePaymentStatus = paymentStatus;
            let amountPaidValue = round2(Number(amountPaid) || 0);
            if (effectivePaymentStatus === 'PAID' && amountPaidValue <= 0) {
                amountPaidValue = totalRevenueValue;
            }
            if (amountPaidValue < 0) throw new Error('Amount paid cannot be negative');
            if (totalRevenueValue > 0 && amountPaidValue >= totalRevenueValue) {
                effectivePaymentStatus = 'PAID';
                amountPaidValue = totalRevenueValue;
            }
            let balanceRemaining = effectivePaymentStatus === 'PAID' ? 0 : round2(totalRevenueValue - amountPaidValue);
            if (balanceRemaining < 0) balanceRemaining = 0;
            if (effectivePaymentStatus === 'PARTIAL' && balanceRemaining <= 0) {
                effectivePaymentStatus = 'PAID';
            }

            const saleDateObj = saleDate instanceof Date ? saleDate : new Date(saleDate);
            const invoiceNo = await this.saleRepository.nextSaleNumber(businessId);

            const sale = new Sale({
                userId, businessId,
                itemName: itemNames,
                quantity: totalQuantity,
                unitPrice: totalQuantity > 0 ? round2(totalRevenueValue / totalQuantity) : 0,
                totalPrice: totalRevenueValue,
                customerName,
                customerId: finalCustomerId,
                customerType: finalCustomerType,
                paymentStatus: effectivePaymentStatus,
                amountPaid: amountPaidValue,
                balanceRemaining,
                saleDate: saleDateObj,
                unitCost: totalBaseQty > 0 ? round2(totalCogs / totalBaseQty) : 0,
                cogs: totalCogs,
                grossProfit,
                marginPercentage: marginPct,
                baseQty: totalBaseQty,
                soldUnit: processedItems.length === 1 ? processedItems[0].soldUnit : 'Mixed',
                unitMultiplier: processedItems.length === 1 ? processedItems[0].unitMultiplier : 1,
            });

            const saleData = sale.toJSON();
            const savedSale = await this.saleRepository.create({
                client_id: clientId,
                user_id: userId,
                item_name: saleData.itemName,
                quantity: saleData.quantity,
                unit_price: saleData.unitPrice,
                total_price: saleData.totalPrice,
                customer_name: saleData.customerName || null,
                customer_id: saleData.customerId || null,
                customer_type: saleData.customerType || 'CUSTOMER',
                business_id: businessId,
                payment_status: saleData.paymentStatus || 'UNPAID',
                amount_paid: saleData.amountPaid || 0,
                balance_remaining: saleData.balanceRemaining || 0,
                sale_date: saleDateObj.toISOString(),
                unit_cost: saleData.unitCost || 0,
                cogs: saleData.cogs || 0,
                gross_profit: saleData.grossProfit || 0,
                margin_percentage: saleData.marginPercentage || 0,
                items: processedItems,
                invoice_no: invoiceNo,
                notes: notes || '',
                // ★ FIXED v4.0.3: Forward multi-pack fields to SaleRepository v3.6.0
                base_qty: totalBaseQty,
                sold_unit: processedItems.length === 1 ? processedItems[0].soldUnit : 'Mixed',
                unit_multiplier: processedItems.length === 1 ? processedItems[0].unitMultiplier : 1,
            });

            if (!skipInventory) {
                for (const inv of stockToReduce) {
                    await this.inventoryRepository.reduceStock(inv.id, inv.quantity);
                    await this._writeStockMovement({
                        businessId,
                        userId,
                        inventoryItemId: inv.id,
                        quantity: inv.quantity,
                        unitCost: inv.unitCost,
                        quantityBefore: inv.quantityBefore,
                        quantityAfter: inv.quantityAfter,
                        referenceId: savedSale.id,
                        createdAt: saleDateObj,
                        notes: `Sale ${invoiceNo}`,
                    });
                }
            }

            if (effectivePaymentStatus === 'PAID' || effectivePaymentStatus === 'PARTIAL') {
                if (amountPaidValue > 0) {
                    await this._createPaymentIfApplicable({
                        businessId, userId, amount: amountPaidValue,
                        paymentDate: saleDateObj, invoiceNo, referenceId: savedSale.id,
                    });
                }
            }

            await this._createOrUpdateDebtor({
                businessId, userId, customerName, customerPhone, customerId: finalCustomerId,
                balanceRemaining, paidAmount: amountPaidValue,
                referenceId: savedSale.id, notes, finalDueDate,
            });

            resultToReturn = {
                success: true,
                sale: savedSale,
                customerId: finalCustomerId,
                customerType: finalCustomerType,
                totalCost: totalCogs,
                totalRevenue: totalRevenueValue,
                totalProfit: grossProfit,
                items: processedItems,
                invoiceNo: invoiceNo,
                itemNames: itemNames
            };
        });

        if (resultToReturn) {
            await this._sendSaleNotification({
                businessId,
                cashierId: userId,
                customerName,
                itemNames: resultToReturn.itemNames,
                totalRevenue: resultToReturn.totalRevenue,
                invoiceNo: resultToReturn.invoiceNo,
            });
        }

        return resultToReturn;
    }

    async _executeSingleItem({
        clientId,
        userId, businessId, itemName, quantity, unitPrice,
        customerName, customerPhone, customerId, customerType, paymentStatus, amountPaid,
        skipInventory, inventoryId, saleDate, notes, soldUnit = 'Piece', finalDueDate,
    }) {
        const qty = Number(quantity);
        if (!qty || qty <= 0) throw new Error('Quantity must be greater than 0');

        // ★ FIXED v4.0.1: unitPrice is optional. If missing/NaN, use DB list price after resolve.
        // Do NOT throw on NaN here — resolve first, then decide.
        const hasFrontendPrice = unitPrice !== undefined && unitPrice !== null && unitPrice !== '' && Number.isFinite(Number(unitPrice));
        const frontendPrice = hasFrontendPrice ? Number(unitPrice) : null;
        if (frontendPrice !== null && frontendPrice < 0) throw new Error('Unit price cannot be negative');

        // ★ FIXED v4.0.1: soldUnit passed through from execute(), NOT hardcoded to 'Piece'
        const cleanSoldUnit = String(soldUnit || 'Piece').trim() || 'Piece';

        let resultToReturn = null;

        await withTransaction(async () => {
            let resolvedMultiplier = 1;
            let resolvedCostPerBase = 0;
            let resolvedListPrice = 0;
            let finalInventoryId = inventoryId || null;
            let finalItemName = itemName;
            let inventoryItem = null;
            let quantityBefore = 0;
            let quantityAfter = 0;
            let baseQty = qty;

            if (!skipInventory) {
                // ★ 1. Resolve item first (ID → name → auto-create)
                inventoryItem = await this._findOrCreateInventoryItem({
                    userId, businessId, itemName, inventoryId,
                });
                if (inventoryItem) {
                    finalInventoryId = inventoryItem.id;
                    finalItemName = inventoryItem.item_name || itemName;

                    // ★ 2. Truth engine with correct soldUnit
                    const pricing = await this.inventoryRepository.resolveSalePricing(
                        businessId, inventoryItem.id, cleanSoldUnit
                    );

                    resolvedMultiplier = pricing.multiplier;
                    resolvedCostPerBase = pricing.costPerBase;
                    resolvedListPrice = pricing.listPrice;

                    baseQty = round3(qty * resolvedMultiplier);

                    if (Number(inventoryItem.quantity) < baseQty) {
                        throw new Error(
                            `Insufficient stock for "${finalItemName}". ` +
                            `Available: ${inventoryItem.quantity} base units, Requested: ${baseQty} base units`
                        );
                    }

                    quantityBefore = Number(inventoryItem.quantity) || 0;
                    quantityAfter = round3(quantityBefore - baseQty);
                }
            }

            // Selling price: frontend override wins, else DB list price
            const sellPrice = frontendPrice !== null ? frontendPrice : resolvedListPrice;
            const totalPrice = round2(qty * sellPrice);

            // ★ FIXED v4.0.2: Backend is final truth for payment status.
            let effectivePaymentStatus = paymentStatus;
            let amountPaidValue = round2(Number(amountPaid) || 0);
            if (effectivePaymentStatus === 'PAID' && amountPaidValue <= 0) {
                amountPaidValue = totalPrice;
            }
            if (amountPaidValue < 0) throw new Error('Amount paid cannot be negative');
            if (totalPrice > 0 && amountPaidValue >= totalPrice) {
                effectivePaymentStatus = 'PAID';
                amountPaidValue = totalPrice;
            }
            let balanceRemaining = effectivePaymentStatus === 'PAID' ? 0 : round2(totalPrice - amountPaidValue);
            if (balanceRemaining < 0) balanceRemaining = 0;
            if (effectivePaymentStatus === 'PARTIAL' && balanceRemaining <= 0) {
                effectivePaymentStatus = 'PAID';
            }

            const cogs = round2(baseQty * resolvedCostPerBase);
            const grossProfit = round2(totalPrice - cogs);
            const marginPct = totalPrice > 0 ? (grossProfit / totalPrice) * 100 : 0;

            const { customerId: finalCustomerId, customerType: finalCustomerType } =
                await this._findOrCreateCustomer({
                    businessId, customerName, customerPhone, customerId, customerType, userId,
                });

            const saleDateObj = saleDate instanceof Date ? saleDate : new Date(saleDate);
            const invoiceNo = await this.saleRepository.nextSaleNumber(businessId);

            const sale = new Sale({
                userId, businessId,
                itemName: finalItemName,
                quantity: qty,
                unitPrice: sellPrice,
                totalPrice,
                customerName,
                customerId: finalCustomerId,
                customerType: finalCustomerType,
                paymentStatus: effectivePaymentStatus,
                amountPaid: amountPaidValue,
                balanceRemaining,
                saleDate: saleDateObj,
                unitCost: resolvedCostPerBase,
                cogs,
                grossProfit,
                marginPercentage: marginPct,
                baseQty,
                soldUnit: cleanSoldUnit,
                unitMultiplier: resolvedMultiplier,
            });

            const saleData = sale.toJSON();
            const itemsArray = [{
                name: finalItemName,
                quantity: qty,
                soldUnit: cleanSoldUnit,
                unitMultiplier: resolvedMultiplier,
                unitCost: resolvedCostPerBase,
                sellingPrice: sellPrice,
                inventoryId: finalInventoryId,
                total: totalPrice,
                cogs,
                profit: grossProfit,
            }];

            const savedSale = await this.saleRepository.create({
                client_id: clientId,
                user_id: userId,
                item_name: saleData.itemName,
                quantity: saleData.quantity,
                unit_price: saleData.unitPrice,
                total_price: saleData.totalPrice,
                customer_name: saleData.customerName || null,
                customer_id: saleData.customerId || null,
                customer_type: saleData.customerType || 'CUSTOMER',
                business_id: businessId,
                payment_status: saleData.paymentStatus || 'UNPAID',
                amount_paid: saleData.amountPaid || 0,
                balance_remaining: saleData.balanceRemaining || 0,
                sale_date: saleDateObj.toISOString(),
                unit_cost: saleData.unitCost || 0,
                cogs: saleData.cogs || 0,
                gross_profit: saleData.grossProfit || 0,
                margin_percentage: saleData.marginPercentage || 0,
                items: itemsArray,
                invoice_no: invoiceNo,
                notes: notes || '',
                // ★ FIXED v4.0.3: Forward multi-pack fields to SaleRepository v3.6.0
                base_qty: baseQty,
                sold_unit: cleanSoldUnit,
                unit_multiplier: resolvedMultiplier,
            });

            if (!skipInventory && finalInventoryId && inventoryItem) {
                await this.inventoryRepository.reduceStock(finalInventoryId, baseQty);
                await this._writeStockMovement({
                    businessId,
                    userId,
                    inventoryItemId: finalInventoryId,
                    quantity: baseQty,
                    unitCost: resolvedCostPerBase,
                    quantityBefore,
                    quantityAfter,
                    referenceId: savedSale.id,
                    createdAt: saleDateObj,
                    notes: `Sale ${invoiceNo}`,
                });
            }

            if (effectivePaymentStatus === 'PAID' || effectivePaymentStatus === 'PARTIAL') {
                if (amountPaidValue > 0) {
                    await this._createPaymentIfApplicable({
                        businessId, userId, amount: amountPaidValue,
                        paymentDate: saleDateObj, invoiceNo, referenceId: savedSale.id,
                    });
                }
            }

            await this._createOrUpdateDebtor({
                businessId, userId, customerName, customerPhone, customerId: finalCustomerId,
                balanceRemaining, paidAmount: amountPaidValue,
                referenceId: savedSale.id, notes, finalDueDate,
            });

            resultToReturn = {
                success: true,
                sale: savedSale,
                customerId: finalCustomerId,
                customerType: finalCustomerType,
                unitCost: resolvedCostPerBase,
                cogs,
                grossProfit,
                marginPercentage: marginPct,
                invoiceNo: invoiceNo,
                itemNames: finalItemName,
                totalRevenue: totalPrice,
                inventoryRemaining: finalInventoryId
                    ? (await this.inventoryRepository.findById(finalInventoryId))?.quantity
                    : null,
            };
        });

        if (resultToReturn) {
            await this._sendSaleNotification({
                businessId,
                cashierId: userId,
                customerName,
                itemNames: resultToReturn.itemNames,
                totalRevenue: resultToReturn.totalRevenue,
                invoiceNo: resultToReturn.invoiceNo,
            });
        }

        return resultToReturn;
    }
}

module.exports = RecordSaleUseCase;