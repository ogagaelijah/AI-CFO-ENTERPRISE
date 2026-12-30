// src/interfaces/http/routes/expenseRoutes.js
// v1.3.0-prod — Offline replica: GET /?since= incremental pull
//               (tombstones included), POST clientId idempotent.
// v1.2.0-prod — PUT/DELETE require OWNER/ADMIN/MANAGER. POST requires same.
// v1.1.0-prod — Pagination on GET /.

const express = require('express');
const router = express.Router();
const ExpenseRepository = require('../../../infrastructure/database/sqlite/repositories/ExpenseRepository');
const PaymentRepository = require('../../../infrastructure/database/sqlite/repositories/PaymentRepository');
const RecordExpenseUseCase = require('../../../application/useCases/expenses/RecordExpenseUseCase');
const { authMiddleware } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/requireRole');
const { invalidateAfterWrite } = require('../middleware/cacheInvalidator');
const { parsePagination, buildPaginationMeta } = require('../utils/pagination');

const expenseRepo = new ExpenseRepository();
const paymentRepo = new PaymentRepository();
const recordExpenseUseCase = new RecordExpenseUseCase(expenseRepo, paymentRepo);

router.use(authMiddleware);

// =============================================
// GET /api/expenses?page=1&limit=50
// GET /api/expenses?since=<ISO>&limit=500  (offline replica pull)
// =============================================
router.get('/', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        const { category, startDate, endDate, since } = req.query;

        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        if (since) {
            const limit = Math.min(parseInt(req.query.limit) || 500, 10000);
            const expenses = await expenseRepo.findSince(businessId, since, limit);
            return res.json({
                success: true,
                serverTime: new Date().toISOString(),
                data: {
                    expenses: expenses || [],
                    hasMore: (expenses || []).length >= limit,
                },
            });
        }

        const { page, limit, offset } = parsePagination(req.query);

        const filters = { category, startDate, endDate };

        const [expenses, total, summary] = await Promise.all([
            expenseRepo.findByFilters({ businessId, ...filters, limit, offset }),
            expenseRepo.countByBusinessId(businessId, filters),
            expenseRepo.getExpenseSummary(businessId),
        ]);

        res.json({
            success: true,
            data: {
                expenses: expenses || [],
                summary: summary || {
                    total_entries: 0,
                    total_amount: 0,
                    average_amount: 0,
                    categories_used: 0,
                },
                pagination: buildPaginationMeta({ page, limit, total }),
            },
        });
    } catch (error) {
        console.error('Error fetching expenses:', error);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch expenses'
        });
    }
});

// =============================================
// GET /api/expenses/today
// =============================================
router.get('/today', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        const expenses = await expenseRepo.getTodayExpenses(businessId);

        res.json({
            success: true,
            data: {
                expenses: expenses || [],
                count: expenses.length,
                total: expenses.reduce((sum, e) => sum + Number(e.amount || 0), 0)
            }
        });
    } catch (error) {
        console.error('Error fetching today expenses:', error);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch today expenses'
        });
    }
});

// =============================================
// GET /api/expenses/summary
// =============================================
router.get('/summary', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        const { year, month } = req.query;

        let summary;
        if (year && month) {
            summary = await expenseRepo.getMonthlySummary(businessId, parseInt(year), parseInt(month));
        } else {
            summary = await expenseRepo.getExpenseSummary(businessId);
        }

        res.json({
            success: true,
            data: summary || {
                total_entries: 0,
                total_amount: 0,
                average_amount: 0,
                categories_used: 0,
            }
        });
    } catch (error) {
        console.error('Error fetching expense summary:', error);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch expense summary'
        });
    }
});

// =============================================
// POST /api/expenses  OWNER / ADMIN / MANAGER
// =============================================
router.post(
    '/',
    requireRole('OWNER', 'ADMIN', 'MANAGER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const userId = req.user.id;
            const businessId = req.user.businessId;
            const { category, amount, description, date } = req.body;
            const clientId = req.body.clientId || req.body.client_id || null;

            if (!businessId) {
                return res.status(400).json({ success: false, message: 'Business context required' });
            }
            if (!category) {
                return res.status(400).json({ success: false, message: 'Category is required' });
            }
            if (!amount || amount <= 0) {
                return res.status(400).json({ success: false, message: 'Amount must be greater than 0' });
            }

            if (clientId) {
                const existing = await expenseRepo.findByClientId(businessId, clientId);
                if (existing) {
                    return res.status(409).json({
                        success: false,
                        message: 'Expense already recorded',
                        data: existing,
                    });
                }
            }

            const result = await recordExpenseUseCase.execute({
                userId,
                businessId,
                category,
                amount,
                description: description || '',
                date: date || new Date(),
                clientId,
            });

            res.status(201).json({
                success: true,
                message: 'Expense recorded successfully',
                data: result
            });
        } catch (error) {
            if (error.code === '23505') {
                return res.status(409).json({
                    success: false,
                    message: 'Expense already recorded',
                });
            }
            console.error('Error recording expense:', error);
            res.status(500).json({
                success: false,
                message: error.message || 'Failed to record expense'
            });
        }
    }
);

// =============================================
// GET /api/expenses/:id
// =============================================
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const businessId = req.user.businessId;

        const expense = await expenseRepo.findById(parseInt(id));
        if (!expense) {
            return res.status(404).json({ success: false, message: 'Expense record not found' });
        }
        if (expense.business_id !== businessId && expense.user_id !== userId) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        res.json({ success: true, data: expense });
    } catch (error) {
        console.error('Error fetching expense:', error);
        res.status(500).json({ success: false, message: error.message || 'Failed to fetch expense' });
    }
});

// =============================================
// PUT /api/expenses/:id  OWNER / ADMIN / MANAGER
// =============================================
router.put(
    '/:id',
    requireRole('OWNER', 'ADMIN', 'MANAGER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const { id } = req.params;
            const userId = req.user.id;
            const businessId = req.user.businessId;
            const { category, amount, description, date } = req.body;

            const existing = await expenseRepo.findById(parseInt(id));
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Expense record not found' });
            }
            if (existing.business_id !== businessId && existing.user_id !== userId) {
                return res.status(403).json({ success: false, message: 'Access denied' });
            }

            const updateData = {};
            if (category !== undefined) updateData.category = category;
            if (amount !== undefined) updateData.amount = amount;
            if (description !== undefined) updateData.description = description;
            if (date !== undefined) updateData.date = date;

            const updated = await expenseRepo.update(parseInt(id), updateData);

            res.json({ success: true, message: 'Expense updated successfully', data: updated });
        } catch (error) {
            console.error('Error updating expense:', error);
            res.status(500).json({ success: false, message: error.message || 'Failed to update expense' });
        }
    }
);

// =============================================
// DELETE /api/expenses/:id  OWNER / ADMIN / MANAGER
// =============================================
router.delete(
    '/:id',
    requireRole('OWNER', 'ADMIN', 'MANAGER'),
    invalidateAfterWrite,
    async (req, res) => {
        try {
            const { id } = req.params;
            const userId = req.user.id;
            const businessId = req.user.businessId;

            const existing = await expenseRepo.findById(parseInt(id));
            if (!existing) {
                return res.status(404).json({ success: false, message: 'Expense record not found' });
            }
            if (existing.business_id !== businessId && existing.user_id !== userId) {
                return res.status(403).json({ success: false, message: 'Access denied' });
            }

            await expenseRepo.delete(parseInt(id));

            res.json({ success: true, message: 'Expense record deleted successfully' });
        } catch (error) {
            console.error('Error deleting expense:', error);
            res.status(500).json({ success: false, message: error.message || 'Failed to delete expense' });
        }
    }
);

module.exports = router;