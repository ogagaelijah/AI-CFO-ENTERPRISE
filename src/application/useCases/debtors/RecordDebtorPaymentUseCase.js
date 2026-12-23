// src/application/useCases/debtors/RecordDebtorPaymentUseCase.js
// v2.2.0 — M7 gate: payment idempotency via clientId.
//          - Accepts clientId (UUID from client / offline payment queue).
//          - Fast path: paymentRepository.findByClientId(businessId, clientId) →
//            return { isDuplicate: true, debtor, payment, remainingBalance }
//            (no balance change, no new payment/transaction rows).
//          - Passes clientId into the Payment entity → paymentRepository.create
//            stores client_id (unique per business — the ultimate guard).
//          - Race: unique violation (23505 on payments(business_id, client_id)) →
//            re-fetch by clientId → return existing (isDuplicate).
//          Preserves v2.1.0: ownership check (raw business_id), balance checks
//          (already paid / exceeds remaining), withTransaction, Payment +
//          Transaction records, debtor balance update, response shape.

const { withTransaction } = require('../../../infrastructure/database/sqlite/connection');

class RecordDebtorPaymentUseCase {
    constructor({
        debtorRepository,
        paymentRepository,
        transactionRepository,
    }) {
        this.debtorRepository = debtorRepository;
        this.paymentRepository = paymentRepository;
        this.transactionRepository = transactionRepository;
    }

    async execute({
        userId,
        businessId,
        debtorId,
        amount,
        paymentDate = new Date(),
        notes = '',
        paymentMethod = 'CASH',
        clientId = null,
    }) {
        if (!userId) {
            throw new Error('User ID is required');
        }
        if (!businessId) {
            throw new Error('Business ID is required');
        }
        if (!debtorId) {
            throw new Error('Debtor ID is required');
        }
        if (!amount || amount <= 0) {
            throw new Error('Payment amount must be greater than zero');
        }

        // ★ M7 fast path: idempotent retry — a payment with this clientId already exists.
        if (clientId && this.paymentRepository?.findByClientId) {
            const existingPayment = await this.paymentRepository.findByClientId(businessId, clientId);
            if (existingPayment) {
                const debtor = await this.debtorRepository.findById(debtorId);
                return {
                    success: true,
                    isDuplicate: true,
                    debtor,
                    payment: existingPayment.toJSON ? existingPayment.toJSON() : existingPayment,
                    remainingBalance: debtor ? Number(debtor.balance_remaining ?? 0) : null,
                    message: 'Payment already recorded (idempotent sync)',
                };
            }
        }

        const debtor = await this.debtorRepository.findById(debtorId);
        if (!debtor) {
            throw new Error('Debtor not found');
        }

        // Repos return raw rows (snake_case). Compare business_id to the caller's
        // businessId coerced to the same type.
        const debtorBusinessId = Number(debtor.business_id ?? debtor.businessId);
        if (!Number.isInteger(debtorBusinessId) || debtorBusinessId !== Number(businessId)) {
            throw new Error('Access denied: Debtor does not belong to this business');
        }

        const balanceRemaining = Number(
            debtor.balance_remaining ?? debtor.balanceRemaining ?? 0
        );
        if (balanceRemaining <= 0) {
            throw new Error('Debtor is already fully paid');
        }
        if (amount > balanceRemaining) {
            throw new Error(`Payment amount (${amount}) exceeds remaining balance (${balanceRemaining})`);
        }

        const alreadyPaid = Number(debtor.amount_paid ?? 0);

        try {
            const { savedPayment, newBalance } = await withTransaction(async () => {
                // 1. Record payment — clientId carried on the entity → client_id stored.
                const Payment = require('../../../domain/entities/Payment');
                const payment = new Payment({
                    userId,
                    businessId,
                    type: 'RECEIVED',
                    amount,
                    referenceType: 'DEBTOR',
                    referenceId: debtorId,
                    paymentDate,
                    paymentMethod,
                    notes,
                    clientId,
                });

                const saved = await this.paymentRepository.create(payment);

                // 2. Transaction record — required inside the transaction.
                const Transaction = require('../../../domain/entities/Transaction');
                const transaction = new Transaction({
                    businessId,
                    userId,
                    type: 'PAYMENT_IN',
                    category: 'Debtor Payment',
                    amount,
                    description: `Payment received from debtor #${debtorId}`,
                    paymentStatus: 'PAID',
                    referenceId: debtorId,
                    referenceType: 'DEBTOR',
                    date: paymentDate,
                });
                await this.transactionRepository.create(transaction);

                // 3. Update debtor
                const remaining = balanceRemaining - amount;
                const lastPaymentDate = paymentDate instanceof Date
                    ? paymentDate.toISOString()
                    : paymentDate;

                await this.debtorRepository.update(debtorId, {
                    balance_remaining: remaining,
                    amount_paid: alreadyPaid + amount,
                    status: remaining <= 0 ? 'PAID' : 'ACTIVE',
                    last_payment_date: lastPaymentDate,
                });

                return { savedPayment: saved, newBalance: remaining };
            });

            return {
                success: true,
                isDuplicate: false,
                debtor: await this.debtorRepository.findById(debtorId),
                payment: savedPayment.toJSON ? savedPayment.toJSON() : savedPayment,
                remainingBalance: newBalance,
                message: newBalance <= 0
                    ? 'Debtor fully paid'
                    : `Payment recorded. Remaining balance: ${newBalance}`,
            };
        } catch (err) {
            // ★ M7 race guard — unique index payments(business_id, client_id).
            const isUnique =
                /UNIQUE constraint failed/i.test(err.message || '') ||
                /duplicate key/i.test(err.message || '') ||
                err.code === '23505';
            if (clientId && isUnique && this.paymentRepository?.findByClientId) {
                const existingPayment = await this.paymentRepository.findByClientId(businessId, clientId);
                if (existingPayment) {
                    const debtorAfter = await this.debtorRepository.findById(debtorId);
                    return {
                        success: true,
                        isDuplicate: true,
                        debtor: debtorAfter,
                        payment: existingPayment.toJSON ? existingPayment.toJSON() : existingPayment,
                        remainingBalance: debtorAfter ? Number(debtorAfter.balance_remaining ?? 0) : null,
                        message: 'Payment already recorded (idempotent sync)',
                    };
                }
            }
            throw err;
        }
    }
}

module.exports = RecordDebtorPaymentUseCase;