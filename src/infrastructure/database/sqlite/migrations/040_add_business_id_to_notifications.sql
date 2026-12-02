
-- 040_add_business_id_to_notifications.sql
-- Adds business_id to notifications to support tenant-scoped alerts
-- such as subscription expiry reminders.
-- Additive and nullable: existing debtor notifications remain valid.
--
-- Transaction is managed by scripts/migrate.js.

ALTER TABLE notifications
ADD COLUMN business_id INTEGER REFERENCES businesses(id) ON DELETE CASCADE;

-- Supports business/type/date notification deduplication.
CREATE INDEX idx_notifications_business_type_day
ON notifications(business_id, type, created_at);
