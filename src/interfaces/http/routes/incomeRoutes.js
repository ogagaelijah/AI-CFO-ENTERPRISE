// src/interfaces/http/routes/incomeRoutes.js
// v1.2.0-prod - Offline replica: GET /?since= incremental pull,
//               POST clientId idempotent create (409 + existing row).
// v1.1.0-prod - Income is append-only: PUT and DELETE always return 405.
//               POST requires OWNER/ADMIN/MANAGER.
// v1.0.0-prod - Initial.

const express = require('express');
const router = express.Router();
const IncomeRepository = require('../../../infrastructure/database/sqlite/repositories/IncomeRepository');
const PaymentRepository = require('../../../infrastructure/database/sqlite/repositories/PaymentRepository');
const RecordIncomeUseCase = require('../../../application/useCases/income/RecordIncomeUseCase');
const { authMiddleware } = require('../middleware/authMiddleware');
const { requireRole } = require('../middleware/requireRole');
const { invalidateAfterWrite } = require('../middleware/cacheInvalidator');

const incomeRepo = new IncomeRepository();
const paymentRepo = new PaymentRepository();
const recordIncomeUseCase = new RecordIncomeUseCase(incomeRepo, paymentRepo);

router.use(authMiddleware);

// =============================================
// GET /api/income
// GET /api/income?since=<ISO>&limit=500  (offline replica pull)
// =============================================
router.get('/', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        const { startDate, endDate, source, limit, offset, since } = req.query;

        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        if (since) {
            const lim = Math.min(Math.max(parseInt(limit) || 500, 1), 10000);
            const incomes = await incomeRepo.findSince(businessId, since, lim);
            return res.json({
                success: true,
                serverTime: new Date().toISOString(),
                data: {
                    incomes: incomes || [],
                    hasMore: (incomes || []).length >= lim,
                },
            });
        }

        let incomes;
        if (startDate && endDate) {
            incomes = await incomeRepo.findByDateRange(businessId, startDate, endDate);
        } else if (source) {
            incomes = await incomeRepo.findBySource(businessId, source);
        } else {
            incomes = await incomeRepo.findByFilters({
                businessId,
                source,
                startDate,
                endDate,
                limit: Math.min(Math.max(parseInt(limit) || 50, 1), 10000),
                offset: Math.max(parseInt(offset) || 0, 0),
            });
        }

        const summary = await incomeRepo.getIncomeSummary(businessId);

        res.json({
            success: true,
            data: {
                incomes: incomes || [],
                summary: summary || {
                    total_entries: 0,
                    total_amount: 0,
                    average_amount: 0,
                    sources_used: 0,
                }
            }
        });
    } catch (error) {
        console.error('Error fetching income:', error);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch income'
        });
    }
});

// =============================================
// GET /api/income/today
// =============================================
router.get('/today', async (req, res) => {
    try {
        const businessId = req.user.businessId;
        if (!businessId) {
            return res.status(400).json({ success: false, message: 'Business context required' });
        }

        const incomes = await incomeRepo.getTodayIncome(businessId);

        res.json({
            success: true,
            data: {
                incomes: incomes || [],
                count: incomes.length,
                total: incomes.reduce((sum, i) => sum + (Number(i.amount) || 0), 0)
            }
        });
    } catch (error) {
        console.error('Error fetching today income:', error);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch today income'
        });
    }
});

// =============================================
// GET /api/income/summary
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
            summary = await incomeRepo.getMonthlySummary(businessId, parseInt(year), parseInt(month));
        } else {
            summary = await incomeRepo.getIncomeSummary(businessId);
        }

        res.json({
            success: true,
            data: summary || {
                total_entries: 0,
                total_amount: 0,
                average_amount: 0,
                sources_used: 0,
            }
        });
    } catch (error) {
        console.error('Error fetching income summary:', error);
        res.status(500).json({
            success: false,
            message: error.message || 'Failed to fetch income summary'
        });
    }
});

// =============================================
// POST /api/income - OWNER / ADMIN / MANAGER
// =============================================
router.post(
    '/',
    requireRole('OWNER', 'ADMIN', 'MANAGER'),
    invalidateAfterWrite,
    async (req, res) => {
        const businessId = req.user.businessId;
        const clientId = req.body.clientId || req.body.client_id || null;
        try {
            const userId = req.user.id;
            const { source, amount, description, date } = req.body;

            if (!businessId) {
                return res.status(400).json({ success: false, message: 'Business context required' });
            }
            if (!source || typeof source !== 'string' || !source.trim()) {
                return res.status(400).json({ success: false, message: 'Source is required' });
            }
            if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
                return res.status(400).json({ success: false, message: 'Amount must be greater than 0' });
            }

            if (clientId) {
                const existing = await incomeRepo.findByClientId(businessId, clientId);
                if (existing) {
                    return res.status(409).json({
                        success: false,
                        message: 'Income already recorded',
                        data: existing,
                    });
                }
            }

            const result = await recordIncomeUseCase.execute({
                userId,
                businessId,
                source,
                amount,
                description: description || '',
                date: date || new Date(),
                clientId,
            });

            res.status(201).json({
                success: true,
                message: 'Income recorded successfully',
                data: result
            });
        } catch (error) {
            if (error.code === '23505' && clientId) {
                const existing = await incomeRepo.findByClientId(businessId, clientId).catch(() => null);
                return res.status(409).json({
                    success: false,
                    message: 'Income already recorded',
                    data: existing,
                });
            }
            console.error('Error recording income:', error);
            res.status(500).json({
                success: false,
                message: error.message || 'Failed to record income'
            });
        }
    }
);

// =============================================
// GET /api/income/:id
// =============================================
router.get('/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const userId = req.user.id;
        const businessId = req.user.businessId;

        const income = await incomeRepo.findById(parseInt(id));
        if (!income) {
            return res.status(404).json({ success: false, message: 'Income record not found' });
        }
        const sameBusiness = income.business_id === businessId;
        const legacyOwnRow = income.business_id == null && income.user_id === userId;
        if (!sameBusiness && !legacyOwnRow) {
            return res.status(403).json({ success: false, message: 'Access denied' });
        }

        res.json({ success: true, data: income });
    } catch (error) {
        console.error('Error fetching income:', error);
        res.status(500).json({ success: false, message: error.message || 'Failed to fetch income' });
    }
});

// =============================================
// PUT /api/income/:id - BLOCKED (append-only)
// =============================================
router.put('/:id', (req, res) => {
    res.status(405).json({
        success: false,
        message: 'Income entries cannot be edited. Record a reversal entry instead.',
    });
});

// =============================================
// DELETE /api/income/:id - BLOCKED (append-only)
// =============================================
router.delete('/:id', (req, res) => {
    res.status(405).json({
        success: false,
        message: 'Income entries cannot be deleted. Record a reversal entry instead.',
    });
});

module.exports = router;