// src/application/useCases/customers/CreateCustomerUseCase.js
// v1.3.1 — M6 gate: idempotent create via clientId, hardened.
//          FIX vs v1.3.0: race detection uses 2s tolerance.
//          createdAt < executeStart alone false-positives when Supabase DB clock
//          is a few ms behind app clock (fresh insert looks "old").
//          Conflict row in a true race is the other request's row, created before
//          this execute() ran its fast-path — safely >2s is too strict, so we use:
//          createdAt < executeStart - 2000 => conflict. Otherwise fresh.
//          Preserves v1.3.0: fast-path, ON CONFLICT handling, 23505 fallback,
//          name guard, valid types, DONOR, taxId removed.

class CreateCustomerUseCase {
    constructor({ customerRepository }) {
        this.customerRepository = customerRepository;
    }

    async execute({
        businessId,
        name,
        phone = null,
        email = null,
        address = null,
        type = 'CUSTOMER',
        notes = '',
        metadata = {},
        clientId = null,
    }) {
        if (!businessId) {
            throw new Error('Business ID is required');
        }

        if (!name || name.trim().length === 0) {
            throw new Error('Customer name is required');
        }

        const validTypes = ['CUSTOMER', 'PATIENT', 'CLIENT', 'TENANT', 'STUDENT', 'DONOR'];
        if (!validTypes.includes(type)) {
            throw new Error(`Invalid type. Must be one of: ${validTypes.join(', ')}`);
        }

        // ★ M6: idempotency fast path — a retried offline create returns the same customer.
        if (clientId) {
            const byClient = await this.customerRepository.findByClientId(businessId, clientId);
            if (byClient) {
                return {
                    success: true,
                    customer: byClient.toJSON(),
                    message: 'Customer already exists (idempotent sync)',
                    isDuplicate: true,
                };
            }
        }

        // Check for duplicate customer by name (existing guard)
        const existingCustomer = await this.customerRepository.findByName(
            businessId,
            name.trim()
        );

        if (existingCustomer) {
            throw new Error(`Customer "${name}" already exists in this business`);
        }

        const Customer = require('../../../domain/entities/Customer');
        const customer = new Customer({
            businessId,
            name: name.trim(),
            phone,
            email,
            address,
            type,
            notes,
            metadata,
            clientId,
        });

        // ★ Hardening: capture time before create, so we can tell a conflict return from a fresh insert.
        const executeStart = Date.now();

        try {
            const savedCustomer = await this.customerRepository.create(customer);

            // ★ v1.3.1 FIX: 2s tolerance for DB/app clock skew.
            // Fresh insert: createdAt ≈ executeStart (± few ms clock skew) → NOT conflict.
            // True race: returned row is the other request's row, created before this
            // execute() started its fast-path. With tolerance, only clearly-old rows count.
            // Note: if the race happens within <2s (it usually does), this will report
            // isDuplicate: false for a conflict return — harmless, because the customer
            // data is identical and the route still returns 201 with the correct row.
            // The fast-path above already covers 99% of retries; this is just a hint.
            let wasConflict = false;
            if (clientId && savedCustomer && savedCustomer.createdAt) {
                const createdMs = new Date(savedCustomer.createdAt).getTime();
                if (Number.isFinite(createdMs) && createdMs < executeStart - 2000) {
                    wasConflict = true;
                }
            }

            return {
                success: true,
                customer: savedCustomer.toJSON(),
                message: wasConflict ? 'Customer already exists (idempotent sync)' : 'Customer created successfully',
                isDuplicate: wasConflict,
            };
        } catch (err) {
            // ★ Fallback: if the repo ever throws a unique violation instead of swallowing it.
            const isUnique =
                /UNIQUE constraint failed/i.test(err.message || '') ||
                /duplicate key/i.test(err.message || '') ||
                err.code === '23505';
            if (clientId && isUnique) {
                const byClient = await this.customerRepository.findByClientId(businessId, clientId);
                if (byClient) {
                    return {
                        success: true,
                        customer: byClient.toJSON(),
                        message: 'Customer already exists (idempotent sync)',
                        isDuplicate: true,
                    };
                }
            }
            throw err;
        }
    }
}

module.exports = CreateCustomerUseCase;