-- Migration 045: sale void / reversal lifecycle
-- Run once. Safe to re-run.

-- ── SALES LIFECYCLE ──
ALTER TABLE sales ADD COLUMN IF NOT EXISTS lifecycle_status TEXT NOT NULL DEFAULT 'ACTIVE';
ALTER TABLE sales ADD COLUMN IF NOT EXISTS void_reason TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS voided_at TIMESTAMPTZ;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS voided_by INTEGER REFERENCES users(id);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS reversed_by INTEGER REFERENCES users(id);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS reversal_payment_id INTEGER;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sales_lifecycle_status_check') THEN
        ALTER TABLE sales ADD CONSTRAINT sales_lifecycle_status_check
            CHECK (lifecycle_status IN ('ACTIVE', 'VOIDED', 'REVERSED'));
    END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_sales_business_lifecycle
    ON sales(business_id, lifecycle_status);
CREATE INDEX IF NOT EXISTS idx_sales_business_updated_at
    ON sales(business_id, updated_at);

-- ── VOID / REVERSAL REQUESTS (audit trail) ──
CREATE TABLE IF NOT EXISTS sale_void_requests (
    id              SERIAL PRIMARY KEY,
    business_id     INTEGER NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    sale_id         INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
    client_id       TEXT,
    requested_by    INTEGER NOT NULL REFERENCES users(id),
    reason          TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'PENDING'
                    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    resolution_type TEXT CHECK (resolution_type IN ('VOID', 'REVERSAL')),
    reviewed_by     INTEGER REFERENCES users(id),
    reviewed_at     TIMESTAMPTZ,
    review_note     TEXT,
    created_at      TIMESTAMPTZ DEFAULT NOW(),
    updated_at      TIMESTAMPTZ DEFAULT NOW()
);

-- One pending request per sale, enforced by DB
CREATE UNIQUE INDEX IF NOT EXISTS idx_sale_void_one_pending
    ON sale_void_requests(sale_id) WHERE status = 'PENDING';
-- Offline retry safety
CREATE UNIQUE INDEX IF NOT EXISTS idx_sale_void_business_client_id
    ON sale_void_requests(business_id, client_id) WHERE client_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_sale_void_business_status
    ON sale_void_requests(business_id, status, created_at DESC);