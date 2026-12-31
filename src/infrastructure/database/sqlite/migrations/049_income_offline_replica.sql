-- 049_income_offline_replica.sql
-- Income offline replica: client_id (idempotent create),
-- deleted_at (soft delete tombstone), updated_at index (since pull).
ALTER TABLE income ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE income ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_income_business_client_id
    ON income(business_id, client_id)
    WHERE client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_income_business_updated_at
    ON income(business_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_income_business_deleted_at
    ON income(business_id, deleted_at)
    WHERE deleted_at IS NOT NULL;

UPDATE income SET updated_at = COALESCE(created_at, NOW()) WHERE updated_at IS NULL;