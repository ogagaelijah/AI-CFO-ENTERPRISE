-- Migration: debtors + payments offline-ready
-- Run once. Safe to re-run.

-- ── DEBTORS ──
ALTER TABLE debtors ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE debtors ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE debtors ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE debtors ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE debtors ADD COLUMN IF NOT EXISTS balance_remaining NUMERIC DEFAULT 0;
ALTER TABLE debtors ADD COLUMN IF NOT EXISTS amount_paid NUMERIC DEFAULT 0;
ALTER TABLE debtors ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'UNPAID';

CREATE UNIQUE INDEX IF NOT EXISTS idx_debtors_business_client_id
    ON debtors(business_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_debtors_business_updated_at
    ON debtors(business_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_debtors_business_deleted_at
    ON debtors(business_id, deleted_at) WHERE deleted_at IS NOT NULL;

-- ── PAYMENTS ──
ALTER TABLE payments ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE payments ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
ALTER TABLE payments ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS debtor_id BIGINT;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS amount NUMERIC DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_business_client_id
    ON payments(business_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_business_updated_at
    ON payments(business_id, updated_at);
CREATE INDEX IF NOT EXISTS idx_payments_business_deleted_at
    ON payments(business_id, deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payments_debtor_id
    ON payments(debtor_id);