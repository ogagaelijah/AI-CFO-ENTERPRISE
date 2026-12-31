// src/application/useCases/income/RecordIncomeUseCase.js
// v2.3.0-prod - clientId passthrough for offline idempotent create.
//               Hardened source/amount/date validation.
// v2.2.0-prod - Writes wrapped in withTransaction.

const { withTransaction } = require('../../../infrastructure/database/sqlite/connection');

class RecordIncomeUseCase {
    constructor(incomeRepository, paymentRepository = null) {
        this.incomeRepository = incomeRepository;
        this.paymentRepository = paymentRepository;
    }

    async execute({
        userId,
        businessId = null,
        source,
        amount,
        description = '',
        date = new Date(),
        clientId = null,
    }) {
        if (!userId) {
            throw new Error('User ID is required');
        }
        if (!businessId) {
            throw new Error('Business ID is required');
        }
        if (!source || typeof source !== 'string' || !source.trim()) {
            throw new Error('Source is required');
        }

        const normalizedSource = source.toUpperCase().trim();
        const numericAmount = Number(amount);

        if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
            throw new Error('Amount must be greater than 0');
        }

        const incomeDate = date instanceof Date ? date : new Date(date);
        if (Number.isNaN(incomeDate.getTime())) {
            throw new Error('Invalid date');
        }
        const dateOnly = incomeDate.toISOString().split('T')[0];

        const incomeData = {
            user_id: userId,
            business_id: businessId,
            source: normalizedSource,
            amount: numericAmount,
            description: description || null,
            date: dateOnly,
            client_id: clientId || null,
        };

        // Both writes atomic. If payment insert fails, income is rolled back too.
        // Duplicate client_id violates unique index, whole transaction rolls
        // back, so no duplicate payment row either. Route maps that to 409.
        const savedIncome = await withTransaction(async () => {
            const income = await this.incomeRepository.create(incomeData);

            if (this.paymentRepository) {
                await this.paymentRepository.create({
                    businessId,
                    userId,
                    type: 'RECEIVED',
                    amount: numericAmount,
                    paymentDate: incomeDate,
                    referenceType: 'INCOME',
                    referenceId: income.id,
                    paymentMethod: 'CASH',
                    notes: description || `Income: ${normalizedSource}`,
                });
            }

            return income;
        });

        return savedIncome;
    }
}

module.exports = RecordIncomeUseCase;