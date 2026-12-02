
// src/jobs/subscriptionExpiryReminderJob.js
// v1.3.0-prod — Uses consistent Africa/Lagos calendar dates for
//                subscription expiry reminders.
//                Supports 3, 2, 1 and 0-day reminders.
//                Preserves existing subscription access and cron behaviour.

const cron = require('node-cron');

const SubscriptionRepository = require('../infrastructure/database/sqlite/repositories/SubscriptionRepository');
const NotificationService = require('../application/services/notificationService');
const NotificationRepository = require('../infrastructure/database/sqlite/repositories/NotificationRepository');
const DebtorRepository = require('../infrastructure/database/sqlite/repositories/DebtorRepository');

const logger = require('../shared/utils/logger');

const subRepo = new SubscriptionRepository();
const notificationRepo = new NotificationRepository();
const debtorRepo = new DebtorRepository();

const notificationService = new NotificationService({
    debtorRepository: debtorRepo,
    notificationRepository: notificationRepo
});

let isRunning = false;

const REMINDER_DAYS = 3;
const LAGOS_TIME_ZONE = 'Africa/Lagos';

function getLagosDateString(date = new Date()) {
    const value = date instanceof Date ? date : new Date(date);

    if (Number.isNaN(value.getTime())) {
        throw new TypeError('Invalid date supplied to getLagosDateString');
    }

    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: LAGOS_TIME_ZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
    }).formatToParts(value);

    const values = Object.fromEntries(
        parts.map(part => [part.type, part.value])
    );

    return `${values.year}-${values.month}-${values.day}`;
}

function getLagosCalendarDaysRemaining(expiryDate, now = new Date()) {
    if (!expiryDate) return null;

    const expiry = expiryDate instanceof Date
        ? expiryDate
        : new Date(expiryDate);

    const current = now instanceof Date ? now : new Date(now);

    if (
        Number.isNaN(expiry.getTime()) ||
        Number.isNaN(current.getTime())
    ) {
        return null;
    }

    const expiryDateString = getLagosDateString(expiry);
    const currentDateString = getLagosDateString(current);

    const toUtcDayNumber = dateString => {
        const [year, month, day] = dateString.split('-').map(Number);
        return Date.UTC(year, month - 1, day) / 86400000;
    };

    return toUtcDayNumber(expiryDateString) -
        toUtcDayNumber(currentDateString);
}

async function runExpiryReminders() {
    if (isRunning) {
        logger.warn(
            'Subscription expiry reminder job already running. Skipping.'
        );

        return { sent: 0, skipped: 0 };
    }

    isRunning = true;

    try {
        // Use one consistent timestamp for the entire execution.
        const now = new Date();
        const todayLagos = getLagosDateString(now);

        // Repository uses explicit Africa/Lagos timestamp boundaries.
        const expiring = await subRepo.findExpiringIn(
            REMINDER_DAYS,
            todayLagos
        );

        logger.info(
            { count: expiring.length, todayLagos },
            'subscription-expiry: found subscriptions to remind'
        );

        let sent = 0;
        let skipped = 0;

        // Prevent multiple reminders for the same business during this run.
        const processedBusinesses = new Set();

        for (const sub of expiring) {
            try {
                if (!sub || !sub.businessId) {
                    skipped++;
                    continue;
                }

                const businessKey = String(sub.businessId);

                if (processedBusinesses.has(businessKey)) {
                    skipped++;
                    continue;
                }

                // Trial subscriptions expire using trialEndDate.
                // Active subscriptions expire using endDate.
                const expiryDate =
                    sub.status === 'trial'
                        ? sub.trialEndDate
                        : sub.status === 'active'
                            ? sub.endDate
                            : null;

                const daysRemaining = getLagosCalendarDaysRemaining(
                    expiryDate,
                    now
                );

                // Only send reminders for the 3, 2, 1 and 0-day window.
                if (
                    !Number.isInteger(daysRemaining) ||
                    daysRemaining < 0 ||
                    daysRemaining > REMINDER_DAYS
                ) {
                    skipped++;
                    continue;
                }

                processedBusinesses.add(businessKey);

                const result =
                    await notificationService.createSubscriptionExpiryNotification(
                        sub.businessId,
                        sub.planId,
                        daysRemaining
                    );

                if (result && result.created > 0) {
                    sent++;
                }
            } catch (err) {
                logger.error(
                    {
                        subscriptionId: sub?.id,
                        businessId: sub?.businessId,
                        err: err.message
                    },
                    'subscription-expiry: failed for one subscription'
                );
            }
        }

        logger.info(
            { sent, skipped },
            'subscription-expiry: complete'
        );

        return { sent, skipped };
    } catch (err) {
        logger.error(
            { err: err.message },
            'subscription-expiry: job crashed'
        );

        return { sent: 0, skipped: 0, error: err.message };
    } finally {
        isRunning = false;
    }
}

function startSubscriptionExpiryReminderCron() {
    cron.schedule(
        '0 9 * * *',
        () => {
            runExpiryReminders().catch(err => {
                logger.error(
                    { err: err.message },
                    'subscription-expiry: scheduled execution failed'
                );
            });
        },
        {
            scheduled: true,
            timezone: LAGOS_TIME_ZONE
        }
    );

    logger.info(
        'Subscription expiry reminder cron scheduled for 09:00 AM (Africa/Lagos).'
    );
}

module.exports = {
    runExpiryReminders,
    startSubscriptionExpiryReminderCron,
    getLagosDateString,
    getLagosCalendarDaysRemaining
};
