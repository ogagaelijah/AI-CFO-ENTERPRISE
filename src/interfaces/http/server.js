
// src/interfaces/http/server.js
// v2.25.0-prod — Adds the subscription expiry reminder cron.
// v2.24.0-prod — Adds Admin Partner Payout routes.
// v2.23.0-prod — Starts the auto-renewal cron.
// v2.22.0-prod — Adds Partner Referral routes.
// v2.21.0-prod — Starts the daily overdue notification cron and the morning daily report cron at 7:00 AM Africa/Lagos.

const { initSentry, Sentry } = require('../../shared/utils/sentry');
initSentry();

const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const pinoHttp = require('pino-http');
require('dotenv').config();

const logger = require('../../shared/utils/logger');
const { warmPool, poolStats } = require('../../infrastructure/database/sqlite/connection');

const app = express();
const PORT = process.env.PORT || process.env.HTTP_PORT || 5000;

const {
  loginIpLimiter,
  standardLimiter,
  generousLimiter,
} = require('./middleware/rateLimiter');

const { authMiddleware } = require('./middleware/authMiddleware');
const { planGuard } = require('./middleware/planGuard');

const ALLOWED_ORIGINS = (process.env.FRONTEND_URL || 'http://localhost:5173')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);

logger.info({ allowedOrigins: ALLOWED_ORIGINS }, 'cors config');

app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true);
    if (ALLOWED_ORIGINS.includes(origin)) return cb(null, true);
    logger.warn({ origin, allowed: ALLOWED_ORIGINS }, 'cors: rejected origin');
    return cb(new Error(`CORS: origin ${origin} not allowed`));
  },
  credentials: true,
}));

app.use('/api/auth/login', loginIpLimiter);

const paystackWebhookRoutes = require('./routes/paystackWebhookRoutes');
app.use('/api/payment/webhook', paystackWebhookRoutes);

app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

logger.info({
  nodeEnv: process.env.NODE_ENV || '(unset)',
  frontendUrl: process.env.FRONTEND_URL || '(unset)',
  cookieSecure: process.env.NODE_ENV !== 'development',
  cookieSameSite: process.env.NODE_ENV === 'development' ? 'lax' : 'none',
}, 'auth cookie config');

app.use(pinoHttp({
  logger,
  genReqId: (req) =>
    req.headers['x-request-id'] ||
    `srv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return 'error';
    if (res.statusCode >= 400) return 'warn';
    return 'info';
  },
  customSuccessMessage: (req, res) => `${req.method} ${req.url} ${res.statusCode}`,
  customErrorMessage: (req, res, err) =>
    `${req.method} ${req.url} ${res.statusCode} — ${err.message}`,
  serializers: {
    req: (req) => ({
      id: req.id,
      method: req.method,
      url: req.url,
      remoteAddress: req.remoteAddress,
    }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
}));

const authRoutes = require('./routes/authRoutes');
const userRoutes = require('./routes/userRoutes');
const businessRoutes = require('./routes/businessRoutes');
const reportRoutes = require('./routes/reportRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const subscriptionRoutes = require('./routes/subscriptionRoutes');
const salesRoutes = require('./routes/salesRoutes');
const inventoryRoutes = require('./routes/inventoryRoutes');
const debtorRoutes = require('./routes/debtorRoutes');
const incomeRoutes = require('./routes/incomeRoutes');
const expenseRoutes = require('./routes/expenseRoutes');
const purchaseRoutes = require('./routes/purchaseRoutes');
const creditorRoutes = require('./routes/creditorRoutes');
const supplierRoutes = require('./routes/supplierRoutes');
const customerRoutes = require('./routes/customerRoutes');
const analyticsRoutes = require('./routes/analyticsRoutes');
const forecastRoutes = require('./routes/forecastRoutes');
const riskRoutes = require('./routes/riskRoutes');
const decisionRoutes = require('./routes/decisionRoutes');
const advisorRoutes = require('./routes/advisorRoutes');
const dashboardRoutes = require('./routes/dashboardRoutes');
const projectRoutes = require('./routes/projectRoutes');
const timeEntryRoutes = require('./routes/timeEntryRoutes');
const invoiceRoutes = require('./routes/invoiceRoutes');
const studentRoutes = require('./routes/studentRoutes');
const classRoutes = require('./routes/classRoutes');
const enrollmentRoutes = require('./routes/enrollmentRoutes');
const termRoutes = require('./routes/termRoutes');
const feeRoutes = require('./routes/feeRoutes');
const pledgeRoutes = require('./routes/pledgeRoutes');
const donationRoutes = require('./routes/donationRoutes');
const chatRoutes = require('./routes/chatRoutes');
const teamRoutes = require('./routes/teamRoutes');
const platformRoutes = require('./routes/platformRoutes');
const notificationRoutes = require('./routes/notificationRoutes');
const commentRoutes = require('./routes/commentRoutes');
const partnerRoutes = require('./routes/partnerRoutes');
const adminPartnerRoutes = require('./routes/adminPartnerRoutes'); // ★ NEW

app.use('/api/auth', authRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/team', standardLimiter, teamRoutes);
app.use('/api/subscription', standardLimiter, subscriptionRoutes);
app.use('/api/payment', standardLimiter, paymentRoutes);

app.use('/api/comments', standardLimiter, authMiddleware, commentRoutes);
app.use('/api/notifications', standardLimiter, authMiddleware, notificationRoutes);
app.use('/api/platform', standardLimiter, authMiddleware, platformRoutes);

app.use('/api/users', standardLimiter, authMiddleware, userRoutes);
app.use('/api/business', standardLimiter, authMiddleware, businessRoutes);
app.use('/api/partners', standardLimiter, authMiddleware, partnerRoutes);
app.use('/api/admin/partners', standardLimiter, authMiddleware, adminPartnerRoutes); // ★ NEW

app.use('/api/sales', standardLimiter, authMiddleware, planGuard({ feature: 'sales' }), salesRoutes);
app.use('/api/inventory', standardLimiter, authMiddleware, planGuard({ feature: 'inventory' }), inventoryRoutes);
app.use('/api/debtors', standardLimiter, authMiddleware, planGuard({ feature: 'debtors' }), debtorRoutes);
app.use('/api/income', standardLimiter, authMiddleware, planGuard({ feature: 'income' }), incomeRoutes);
app.use('/api/expenses', standardLimiter, authMiddleware, planGuard({ feature: 'expenses' }), expenseRoutes);
app.use('/api/purchases', standardLimiter, authMiddleware, planGuard({ feature: 'purchases' }), purchaseRoutes);
app.use('/api/creditors', standardLimiter, authMiddleware, planGuard({ feature: 'creditors' }), creditorRoutes);
app.use('/api/suppliers', standardLimiter, authMiddleware, planGuard({ feature: 'suppliers' }), supplierRoutes);
app.use('/api/customers', standardLimiter, authMiddleware, planGuard({ feature: 'customers' }), customerRoutes);

app.use('/api/projects', standardLimiter, authMiddleware, planGuard({ feature: 'projects' }), projectRoutes);
app.use('/api/time-entries', standardLimiter, authMiddleware, planGuard({ feature: 'time_entries' }), timeEntryRoutes);
app.use('/api/invoices', standardLimiter, authMiddleware, planGuard({ feature: 'invoices' }), invoiceRoutes);

app.use('/api/students', standardLimiter, authMiddleware, planGuard({ feature: 'students' }), studentRoutes);
app.use('/api/classes', standardLimiter, authMiddleware, planGuard({ feature: 'classes' }), classRoutes);
app.use('/api/enrollments', standardLimiter, authMiddleware, planGuard({ feature: 'enrollments' }), enrollmentRoutes);
app.use('/api/terms', standardLimiter, authMiddleware, planGuard({ feature: 'terms' }), termRoutes);
app.use('/api/fees', standardLimiter, authMiddleware, planGuard({ feature: 'fees' }), feeRoutes);

app.use('/api/pledges', standardLimiter, authMiddleware, planGuard({ feature: 'pledges' }), pledgeRoutes);
app.use('/api/donations', standardLimiter, authMiddleware, planGuard({ feature: 'donations' }), donationRoutes);

app.use('/api/reports', generousLimiter, authMiddleware, planGuard({ feature: 'reports_basic' }), reportRoutes);

app.use('/api/analytics', generousLimiter, authMiddleware, planGuard({ feature: 'analytics' }), analyticsRoutes);
app.use('/api/forecast', generousLimiter, authMiddleware, planGuard({ feature: 'forecast' }), forecastRoutes);
app.use('/api/risk', generousLimiter, authMiddleware, planGuard({ feature: 'risk' }), riskRoutes);
app.use('/api/decision', generousLimiter, authMiddleware, planGuard({ feature: 'decisions' }), decisionRoutes);
app.use('/api/advisor', generousLimiter, authMiddleware, planGuard({ feature: 'ai_advisor' }), advisorRoutes);

app.use('/api/dashboard', generousLimiter, authMiddleware, planGuard({ feature: 'sales' }), dashboardRoutes);

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    message: 'AI CFO ENTERPRISE API is running',
    db: poolStats(),
  });
});

app.get('/api/debug/cookies', (req, res) => {
  res.json({
    receivedCookies: Object.keys(req.cookies || {}),
    hasToken: Boolean(req.cookies?.token),
    origin: req.headers.origin || null,
    host: req.headers.host,
    forwardedProto: req.headers['x-forwarded-proto'] || null,
    userAgent: req.headers['user-agent'],
  });
});

app.use((req, res) => {
  logger.warn({ method: req.method, url: req.originalUrl }, 'http: 404');
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.originalUrl} not found`,
  });
});

if (process.env.SENTRY_DSN) {
  Sentry.setupExpressErrorHandler(app);
}

app.use((err, req, res, _next) => {
  logger.error(
    { err: err.message, stack: err.stack, url: req.originalUrl },
    'http: unhandled error'
  );
  res.status(err.status || 500).json({
    success: false,
    message: err.message || 'Internal server error',
  });
});

const server = app.listen(PORT, () => {
  logger.info({ port: PORT }, 'http: server started');
  logger.info('rate limiting: auth-ip=pre-log, auth-email=in-route, standard=writes, generous=reads');
  logger.info('plan gating: active (authMiddleware → planGuard)');
  logger.info(process.env.SENTRY_DSN ? 'sentry: enabled' : 'sentry: disabled (no SENTRY_DSN)');
  logger.info(process.env.DEEPSEEK_API_KEY ? 'chat: enabled' : 'chat: disabled (no DEEPSEEK_API_KEY)');

  warmPool().catch((err) => {
    logger.error({ err: err.message }, 'db: warmPool failed');
  });

  // ── Paystack retry sweep (unchanged) ───────────────────────────
  if (process.env.PAYSTACK_RETRY_SWEEP_DISABLED !== 'true') {
    const PaystackWebhookRetryService = require('../../application/services/payment/PaystackWebhookRetryService');
    const retryService = new PaystackWebhookRetryService();
    const SWEEP_INTERVAL_MS = 60_000;
    const sweepTimer = setInterval(() => {
      retryService.sweep().catch((err) => {
        logger.error({ err: err.message }, 'paystack retry: sweep crashed');
      });
    }, SWEEP_INTERVAL_MS);
    if (typeof sweepTimer.unref === 'function') sweepTimer.unref();
    logger.info({ intervalMs: SWEEP_INTERVAL_MS }, 'paystack retry sweep: scheduled');
  } else {
    logger.info('paystack retry sweep: disabled by env');
  }

  // ★ Overdue notification cron (7:00 AM Africa/Lagos)
  try {
    const { startOverdueNotificationCron } = require('../../jobs/overdueNotificationJob');
    startOverdueNotificationCron();
    logger.info('overdue notifications: cron scheduled for 07:00 AM Africa/Lagos');
  } catch (err) {
    logger.error({ err: err.message }, 'overdue notifications: failed to schedule cron');
  }

  // ★ Morning Daily Report cron (7:00 AM Africa/Lagos)
  try {
    const { startDailyReportCron } = require('../../jobs/dailyReportNotificationJob');
    startDailyReportCron();
    logger.info('morning daily report: cron scheduled for 07:00 AM Africa/Lagos');
  } catch (err) {
    logger.error({ err: err.message }, 'morning daily report: failed to schedule cron');
  }

  // ★ Auto-Renewal cron (2:00 AM Africa/Lagos)
  try {
    const { startAutoRenewalCron } = require('../../jobs/autoRenewalCron');
    startAutoRenewalCron();
    logger.info('auto-renewal: cron scheduled for 02:00 AM Africa/Lagos');
  } catch (err) {
    logger.error({ err: err.message }, 'auto-renewal: failed to schedule cron');
  }

  // ★ Subscription Expiry Reminder cron (9:00 AM Africa/Lagos)
  try {
    const {
      startSubscriptionExpiryReminderCron,
    } = require('../../jobs/subscriptionExpiryReminderJob');

    startSubscriptionExpiryReminderCron();
    logger.info('subscription expiry reminders: cron scheduled for 09:00 AM Africa/Lagos');
  } catch (err) {
    logger.error(
      { err: err.message },
      'subscription expiry reminders: failed to schedule cron'
    );
  }
});

module.exports = { app, server };
