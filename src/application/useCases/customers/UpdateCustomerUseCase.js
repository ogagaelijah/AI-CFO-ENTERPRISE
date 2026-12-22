// src/application/useCases/customers/UpdateCustomerUseCase.js
// v1.1.1 — M6 gate: type validation + exact duplicate check.
//          FIX vs v1.1.0-prod:
//           1. Validate type if provided (same list as Create: CUSTOMER/PATIENT/
//              CLIENT/TENANT/STUDENT/DONOR). Update previously accepted any string.
//           2. Duplicate-name check uses findByNameIgnoreCase (exact) instead of
//              search + limit:10 (partial + could miss duplicate past limit).
//          Preserves: taxId removal, exists + ownership checks, soft-deleted rows
//          cannot be updated (findById excludes deleted), updated_at bump via repo.

class UpdateCustomerUseCase {
    constructor({ customerRepository }) {
        this.customerRepository = customerRepository;
    }

    async execute({
        id,
        businessId,
        name,
        phone,
        email,
        address,
        type,
        notes,
        metadata,
    }) {
        if (!id) {
            throw new Error('Customer ID is required');
        }

        if (!businessId) {
            throw new Error('Business ID is required');
        }

        // Check if customer exists (excludes soft-deleted — updating a deleted
        // customer must fail, unlike Delete which is idempotent).
        const existingCustomer = await this.customerRepository.findById(id);
        if (!existingCustomer) {
            throw new Error('Customer not found');
        }

        // Verify customer belongs to this business
        if (existingCustomer.businessId !== businessId) {
            throw new Error('Access denied');
        }

        // Validate type if provided (same list as Create)
        if (type !== undefined && type !== null) {
            const validTypes = ['CUSTOMER', 'PATIENT', 'CLIENT', 'TENANT', 'STUDENT', 'DONOR'];
            if (!validTypes.includes(type)) {
                throw new Error(`Invalid type. Must be one of: ${validTypes.join(', ')}`);
            }
        }

        // If name is being changed, check for duplicates (exact, case-insensitive)
        if (name && name.trim() !== existingCustomer.name) {
            const trimmedName = name.trim();
            const duplicate = await this.customerRepository.findByNameIgnoreCase(
                businessId,
                trimmedName
            );

            if (duplicate && duplicate.id !== id) {
                throw new Error(`Customer "${trimmedName}" already exists in this business`);
            }
        }

        const updateData = {
            name: name ? name.trim() : existingCustomer.name,
            phone: phone !== undefined ? phone : existingCustomer.phone,
            email: email !== undefined ? email : existingCustomer.email,
            address: address !== undefined ? address : existingCustomer.address,
            type: type || existingCustomer.type,
            notes: notes !== undefined ? notes : existingCustomer.notes,
            metadata: metadata || existingCustomer.metadata,
        };

        const updated = await this.customerRepository.update(id, updateData);

        return {
            success: true,
            customer: updated.toJSON ? updated.toJSON() : updated,
            message: 'Customer updated successfully',
        };
    }
}

module.exports = UpdateCustomerUseCase;