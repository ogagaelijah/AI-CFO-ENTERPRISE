-- src/infrastructure/database/sqlite/migrations/043_offline_replica_sync_columns.sql
-- v2 — Postgres. Phase M6 (offline replica) schema gate.
-- Adds: client_id (idempotent create), deleted_at (soft delete), updated_at indexes (incremental pull)
--       on inventory + customers, and updated_at on sales (mutation timestamp for since).
-- Style matches 042: no BEGIN/COMMIT, runner handles transaction.

-- ============================================================
-- 1. inventory — client_id (idempotent create) + deleted_at (soft delete)
-- ============================================================
ALTER TABLE inventory ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE inventory ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_inventory_business_client_id
    ON inventory(business_id, client_id)
    WHERE client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_business_updated_at
    ON inventory(business_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_inventory_business_deleted_at
    ON inventory(business_id, deleted_at)
    WHERE deleted_at IS NOT NULL;

-- ============================================================
-- 2. customers — client_id + deleted_at
-- ============================================================
ALTER TABLE customers ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_business_client_id
    ON customers(business_id, client_id)
    WHERE client_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_customers_business_updated_at
    ON customers(business_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_customers_business_deleted_at
    ON customers(business_id, deleted_at)
    WHERE deleted_at IS NOT NULL;

-- ============================================================
-- 3. sales — add updated_at for incremental pull.
--    sale_date is business date, NOT mutation time. PARTIAL->PAID promotion
--    changes the row without changing sale_date, so since= must use updated_at.
-- ============================================================
ALTER TABLE sales ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_sales_business_updated_at
    ON sales(business_id, updated_at);

-- ============================================================
-- 4. Backfill safety — ensure no NULL updated_at (would be skipped by since forever)
-- ============================================================
UPDATE inventory SET updated_at = NOW() WHERE updated_at IS NULL;
UPDATE customers SET updated_at = NOW() WHERE updated_at IS NULL;
UPDATE sales SET updated_at = COALESCE(sale_date, NOW()) WHERE updated_at IS NULL;