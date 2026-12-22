// src/application/useCases/customers/DeleteCustomerUseCase.js
// v1.1.1 — M6 gate: soft delete (deleted_at) instead of hard delete.
//          FIX vs v1.1.0: delete is idempotent — deleting an already soft-deleted
//          customer returns success (isDuplicate: true), not "not found".
//          Needed for offline retry: network drop after first delete must not
//          mark the queued delete as failed on retry.
//          Preserves: id/businessId validation, exists check, business ownership check,
//          softDelete (deleted_at + updated_at bump for since-pull).

class DeleteCustomerUseCase {
    constructor({ customerRepository }) {
        this.customerRepository = customerRepository;
    }

    async execute({ id, businessId }) {
        if (!id) {
            throw new Error('Customer ID is required');
        }

        if (!businessId) {
            throw new Error('Business ID is required');
        }

        // ★ FIX: fetch WITH deleted rows, so we can tell "already deleted" (success)
        // from "never existed" (error). findById without includeDeleted would return
        // null for an already-deleted customer and we'd throw incorrectly.
        const existingCustomer = await this.customerRepository.findById(id, { includeDeleted: true });
        if (!existingCustomer) {
            throw new Error('Customer not found');
        }

        if (existingCustomer.businessId !== businessId) {
            throw new Error('Access denied');
        }

        // ★ FIX: already soft-deleted → idempotent success, don't re-delete.
        if (existingCustomer.deletedAt) {
            return {
                success: true,
                message: 'Customer already deleted',
                isDuplicate: true,
            };
        }

        // Soft delete — sets deleted_at + bumps updated_at so since-pull propagates it.
        const deleted = await this.customerRepository.softDelete(id);

        if (!deleted) {
            throw new Error('Failed to delete customer');
        }

        return {
            success: true,
            message: 'Customer deleted successfully',
            isDuplicate: false,
        };
    }
}

module.exports = DeleteCustomerUseCase;