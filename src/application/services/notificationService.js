
// src/application/services/notificationService.js
// v2.3.2-prod — Restricts subscription-expiry reminders to OWNER only.
//                Preserves existing overdue, deduplication,
//                push-notification, and backward-compatibility logic.

const logger = require('../../shared/utils/logger');
const UserRepository = require('../../infrastructure/database/sqlite/repositories/UserRepository');
const { sendBulkPushNotifications } = require('../../infrastructure/services/notifications/ExpoPushService');

const LAGOS_TIME_ZONE = 'Africa/Lagos';

// Returns the calendar date in Africa/Lagos as YYYY-MM-DD.
// Used for daily notification deduplication, not notification timestamps.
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

class NotificationService {
    constructor({ debtorRepository, notificationRepository }) {
        this.debtorRepository = debtorRepository;
        this.notificationRepository = notificationRepository;
        this.userRepo = new UserRepository();
    }

    // ─────────────────────────────────────────────────────────────
    // Format the aggregated message based on how many debtors exist
    // ─────────────────────────────────────────────────────────────
    _buildAggregatedMessage(debtors) {
        const count = debtors.length;
        const totalOwed = debtors.reduce(
            (sum, d) => sum + (Number(d.balance_remaining) || 0),
            0
        );
        const totalFormatted = `₦${totalOwed.toLocaleString()}`;

        // Sort by amount descending for the "top N" preview
        const sorted = [...debtors].sort(
            (a, b) =>
                (Number(b.balance_remaining) || 0) -
                (Number(a.balance_remaining) || 0)
        );

        if (count === 1) {
            const d = sorted[0];
            const days = Math.max(
                1,
                Math.ceil(
                    (new Date() - new Date(d.due_date)) /
                    (1000 * 60 * 60 * 24)
                )
            );

            return {
                title: `⚠️ Overdue Debtor: ${d.customer_name}`,
                message: `${d.customer_name} owes ₦${Number(d.balance_remaining).toLocaleString()} and is ${days} days overdue. Please follow up.`,
            };
        }

        if (count <= 4) {
            const names = sorted.map(d => d.customer_name);

            const namesList =
                names.length === 2
                    ? `${names[0]} and ${names[1]}`
                    : `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;

            return {
                title: `⚠️ ${count} Overdue Debtors`,
                message: `${namesList} owe you a total of ${totalFormatted}. Please follow up.`,
            };
        }

        // 5+
        const top3 = sorted
            .slice(0, 3)
            .map(
                d =>
                    `${d.customer_name} (₦${Number(d.balance_remaining).toLocaleString()})`
            )
            .join(', ');

        return {
            title: `⚠️ ${count} Overdue Debtors`,
            message: `${count} debtors owe you ${totalFormatted} total. Top: ${top3}. Please follow up.`,
        };
    }

    // ─────────────────────────────────────────────────────────────
    // Create one notification per business + push to all devices
    // ─────────────────────────────────────────────────────────────
    async createAggregatedNotification(businessId, debtors) {
        try {
            const { title, message } = this._buildAggregatedMessage(debtors);

            const topDebtor = debtors.reduce((max, d) =>
                (Number(d.balance_remaining) || 0) >
                (Number(max.balance_remaining) || 0)
                    ? d
                    : max
            );

            // Get ALL active members of this business (for bell notification rows)
            const allMembers = await this.userRepo.findAllByBusinessId(businessId);

            const ownersAndAdmins = allMembers.filter(m =>
                ['OWNER', 'ADMIN'].includes(m.role)
            );

            // Fallback: if no owner/admin found, notify debtor's original user_id
            const recipients = ownersAndAdmins.length > 0
                ? ownersAndAdmins
                : (
                    topDebtor.user_id
                        ? [{ user_id: topDebtor.user_id, role: 'OWNER' }]
                        : []
                );

            let created = 0;

            for (const member of recipients) {
                await this.notificationRepository.create({
                    user_id: member.user_id,
                    business_id: businessId,
                    debtor_id: topDebtor.id,
                    title,
                    message,
                    type: 'OVERDUE_DEBTOR',
                    is_read: false,
                    created_at: new Date().toISOString(),
                });

                created++;
            }

            logger.info(
                `✅ Aggregated notification created for ${created} recipient(s) in business ${businessId} (${debtors.length} debtors)`
            );

            // Push to all devices with a token in this business
            const membersWithTokens =
                await this.userRepo.findByBusinessIdWithPushTokens(businessId);

            const tokens = membersWithTokens
                .map(m => m.push_token)
                .filter(Boolean);

            if (tokens.length > 0) {
                await sendBulkPushNotifications(
                    tokens,
                    title,
                    message,
                    { screen: 'Debtors', debtorId: topDebtor.id }
                );

                logger.info(
                    `✅ Push sent to ${tokens.length} device(s) for business ${businessId}`
                );
            }

            return { created, pushSent: tokens.length };
        } catch (error) {
            logger.error(
                `❌ Failed to create aggregated notification for business ${businessId}: ${error.message}`
            );

            return { created: 0, pushSent: 0 };
        }
    }

    // ─────────────────────────────────────────────────────────────
    // Main entry: called by the cron at 7:00 AM
    // ─────────────────────────────────────────────────────────────
    async checkAndNotifyOverdueDebtors() {
        try {
            logger.info('🔍 Checking for overdue debtors...');

            const overdueDebtors =
                await this.debtorRepository.findAllOverdue();

            if (!overdueDebtors.length) {
                logger.info('✅ No overdue debtors found.');

                return {
                    notificationsCreated: 0,
                    businessesNotified: 0,
                };
            }

            // Group by business
            const byBusiness = new Map();

            for (const debtor of overdueDebtors) {
                if (!debtor.business_id) continue;

                if (!byBusiness.has(debtor.business_id)) {
                    byBusiness.set(debtor.business_id, []);
                }

                byBusiness.get(debtor.business_id).push(debtor);
            }

            let totalCreated = 0;
            let businessesNotified = 0;

            for (const [businessId, debtors] of byBusiness.entries()) {
                // Cadence rule: only fire if at least one debtor hits day 1, 5, or %7===0
                const shouldFire = debtors.some(d => {
                    const daysOverdue = Math.ceil(
                        (new Date() - new Date(d.due_date)) /
                        (1000 * 60 * 60 * 24)
                    );

                    return (
                        daysOverdue === 1 ||
                        daysOverdue === 5 ||
                        daysOverdue % 7 === 0
                    );
                });

                if (!shouldFire) continue;

                // Deduplicate by business, notification type, and
                // Africa/Lagos calendar day.
                const todayLagos = getLagosDateString();

                const existing =
                    await this.notificationRepository.findByBusinessTypeAndDay(
                        businessId,
                        'OVERDUE_DEBTOR',
                        todayLagos
                    );

                if (existing) continue;

                // Backward compatibility: older overdue notifications
                // may have NULL business_id because they were created
                // before migration 040.
                //
                // Retain the original debtor-level UTC-date check so
                // those records can still prevent duplicate reminders.
                const legacyTopDebtor = debtors[0];
                const todayUTC = new Date().toISOString().split('T')[0];

                const legacyExisting = legacyTopDebtor
                    ? await this.notificationRepository.findByDebtorAndDay(
                        legacyTopDebtor.id,
                        todayUTC
                    )
                    : null;

                if (legacyExisting) continue;

                const result = await this.createAggregatedNotification(
                    businessId,
                    debtors
                );

                totalCreated += result.created;

                if (result.created > 0) {
                    businessesNotified++;
                }

                // Throttle between businesses
                await new Promise(resolve => setTimeout(resolve, 100));
            }

            logger.info(
                `✅ Created ${totalCreated} notifications across ${businessesNotified} business(es)`
            );

            return {
                notificationsCreated: totalCreated,
                businessesNotified,
            };
        } catch (error) {
            logger.error(
                '❌ Error checking overdue debtors:',
                error.message
            );

            throw error;
        }
    }

    // ─────────────────────────────────────────────────────────────
    // Continuous Daily Subscription Expiry Reminder
    // OWNER ONLY
    // ─────────────────────────────────────────────────────────────
    async createSubscriptionExpiryNotification(
        businessId,
        planId,
        daysRemaining
    ) {
        try {
            const type = 'SUBSCRIPTION_EXPIRY';

            // Use the Lagos calendar date for daily deduplication.
            const todayLagos = getLagosDateString();

            // Keep the actual creation timestamp as an ISO timestamp.
            const createdAt = new Date().toISOString();

            // 1. Check if we already notified this business TODAY.
            const existing =
                await this.notificationRepository.findByBusinessTypeAndDay(
                    businessId,
                    type,
                    todayLagos
                );

            if (existing) {
                return { created: 0, pushSent: 0 };
            }

            // 2. Resolve OWNER only.
            const allMembers =
                await this.userRepo.findAllByBusinessId(businessId);

            const owners = allMembers.filter(
                member => member.role === 'OWNER'
            );

            let recipients = owners;

            // Fallback to the primary business owner if no active
            // OWNER membership was found.
            if (recipients.length === 0) {
                const bizRes = await this.notificationRepository._query(
                    'SELECT user_id FROM businesses WHERE id = $1',
                    [businessId]
                );

                if (bizRes.rows[0]?.user_id) {
                    recipients = [
                        {
                            user_id: bizRes.rows[0].user_id,
                            role: 'OWNER',
                        },
                    ];
                }
            }

            if (recipients.length === 0) {
                logger.warn(
                    `No business owner found for subscription expiry reminder: business ${businessId}`
                );

                return { created: 0, pushSent: 0 };
            }

            // 3. Build message.
            const title = '⚠️ Subscription Expiring Soon';

            const message = daysRemaining === 0
                ? `Your ${planId} plan expires today. Please renew to avoid read-only mode.`
                : `Your ${planId} plan expires in ${daysRemaining} day${daysRemaining === 1 ? '' : 's'}. Please renew soon.`;

            // 4. Create in-app notification rows for OWNER only.
            let created = 0;

            for (const member of recipients) {
                await this.notificationRepository.create({
                    user_id: member.user_id,
                    business_id: businessId,
                    debtor_id: null,
                    title,
                    message,
                    type,
                    is_read: false,
                    created_at: createdAt,
                });

                created++;
            }

            logger.info(
                `Subscription expiry reminder created for ${created} owner(s) in business ${businessId} (${daysRemaining} days left)`
            );

            // 5. Send push notifications to OWNER devices only.
            // Do not use the general business push-token list because
            // that would also notify admins and other staff.
            const ownerTokens = owners
                .map(member => member.push_token)
                .filter(Boolean);

            if (ownerTokens.length > 0) {
                await sendBulkPushNotifications(
                    ownerTokens,
                    title,
                    message,
                    { screen: 'Subscription' }
                );

                logger.info(
                    `Subscription expiry push sent to ${ownerTokens.length} owner device(s) for business ${businessId}`
                );
            }

            return { created, pushSent: ownerTokens.length };
        } catch (error) {
            logger.error(
                `❌ Failed to create subscription expiry notification for business ${businessId}: ${error.message}`
            );

            return { created: 0, pushSent: 0 };
        }
    }

    // ─────────────────────────────────────────────────────────────
    // Single-debtor helper kept for backward compatibility
    // (in case other code calls createNotification directly)
    // ─────────────────────────────────────────────────────────────
    async createNotification(userId, debtor, daysOverdue, businessId) {
        try {
            const notification = {
                user_id: userId,
                business_id: businessId ?? null,
                debtor_id: debtor.id,
                title: `⚠️ Overdue Debtor: ${debtor.customer_name}`,
                message: `${debtor.customer_name} owes ₦${Number(debtor.balance_remaining).toLocaleString()} and is ${daysOverdue} days overdue. Please follow up.`,
                type: 'OVERDUE_DEBTOR',
                is_read: false,
                created_at: new Date().toISOString(),
            };

            const result =
                await this.notificationRepository.create(notification);

            logger.info(
                `✅ Single notification created for user ${userId}`
            );

            if (businessId) {
                const membersWithTokens =
                    await this.userRepo.findByBusinessIdWithPushTokens(businessId);

                const tokens = membersWithTokens
                    .map(m => m.push_token)
                    .filter(Boolean);

                if (tokens.length > 0) {
                    await sendBulkPushNotifications(
                        tokens,
                        notification.title,
                        notification.message,
                        { screen: 'Debtors', debtorId: debtor.id }
                    );
                }
            }

            return result;
        } catch (error) {
            logger.error(
                '❌ Failed to create notification:',
                error.message
            );

            return null;
        }
    }

    async getUnreadNotifications(userId) {
        try {
            return await this.notificationRepository.findUnreadByUserId(userId);
        } catch (error) {
            logger.error(
                '❌ Error fetching unread notifications:',
                error.message
            );

            return [];
        }
    }

    async markAsRead(notificationId, userId) {
        try {
            return await this.notificationRepository.markAsRead(
                notificationId,
                userId
            );
        } catch (error) {
            logger.error(
                '❌ Error marking notification as read:',
                error.message
            );

            return false;
        }
    }

    async markAllAsRead(userId) {
        try {
            return await this.notificationRepository.markAllAsRead(userId);
        } catch (error) {
            logger.error(
                '❌ Error marking all notifications as read:',
                error.message
            );

            return false;
        }
    }
}

module.exports = NotificationService;
