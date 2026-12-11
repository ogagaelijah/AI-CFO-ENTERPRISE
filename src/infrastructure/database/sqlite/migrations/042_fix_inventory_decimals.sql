-- migrations/042_fix_inventory_decimals.sql
-- v2 — Postgres. Covers ALL money + quantity columns.
-- v1 only fixed 7 columns. v2 adds missing columns first, then fixes types.
-- Style matches 001_schema.sql: no BEGIN/COMMIT, runner handles transaction.

-- ============================================================
-- 1. inventory — quantity INTEGER -> NUMERIC(15,3), reorder_level INTEGER -> NUMERIC(15,3)
-- cost_price / selling_price / last_purchase_cost already NUMERIC(15,2) in 001, keep them.
-- ============================================================
ALTER TABLE inventory ALTER COLUMN quantity TYPE NUMERIC(15,3);
ALTER TABLE inventory ALTER COLUMN reorder_level TYPE NUMERIC(15,3);
ALTER TABLE inventory ALTER COLUMN cost_price TYPE NUMERIC(15,2);
ALTER TABLE inventory ALTER COLUMN selling_price TYPE NUMERIC(15,2);
ALTER TABLE inventory ALTER COLUMN last_purchase_cost TYPE NUMERIC(15,2);

-- ============================================================
-- 2. inventory_packs — multiplier INTEGER -> NUMERIC(15,4)
-- 001 uses inventory_id, not inventory_item_id. cost_price does not exist in 001, add it.
-- ============================================================
ALTER TABLE inventory_packs ALTER COLUMN multiplier TYPE NUMERIC(15,4);
ALTER TABLE inventory_packs ALTER COLUMN selling_price TYPE NUMERIC(15,2);
ALTER TABLE inventory_packs ADD COLUMN IF NOT EXISTS cost_price NUMERIC(15,2) DEFAULT 0;

-- ============================================================
-- 3. sales — quantity INTEGER -> NUMERIC(15,3), add missing columns from later code
-- 001 sales has no base_qty / sold_unit / unit_multiplier / client_id. Add them first.
-- ============================================================
ALTER TABLE sales ALTER COLUMN quantity TYPE NUMERIC(15,3);
ALTER TABLE sales ALTER COLUMN unit_price TYPE NUMERIC(15,2);
ALTER TABLE sales ALTER COLUMN total_price TYPE NUMERIC(15,2);
ALTER TABLE sales ALTER COLUMN unit_cost TYPE NUMERIC(15,2);
ALTER TABLE sales ALTER COLUMN cogs TYPE NUMERIC(15,2);
ALTER TABLE sales ALTER COLUMN gross_profit TYPE NUMERIC(15,2);
ALTER TABLE sales ALTER COLUMN margin_percentage TYPE NUMERIC(10,2);
ALTER TABLE sales ALTER COLUMN amount_paid TYPE NUMERIC(15,2);
ALTER TABLE sales ALTER COLUMN balance_remaining TYPE NUMERIC(15,2);

ALTER TABLE sales ADD COLUMN IF NOT EXISTS client_id TEXT;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS base_qty NUMERIC(15,3) DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS sold_unit VARCHAR(50) DEFAULT 'Piece';
ALTER TABLE sales ADD COLUMN IF NOT EXISTS unit_multiplier NUMERIC(15,4) DEFAULT 1;

ALTER TABLE sales ALTER COLUMN base_qty TYPE NUMERIC(15,3);
ALTER TABLE sales ALTER COLUMN unit_multiplier TYPE NUMERIC(15,4);

-- ============================================================
-- 4. inventory_movements — quantity INTEGER -> NUMERIC(15,3), etc.
-- ============================================================
ALTER TABLE inventory_movements ALTER COLUMN quantity TYPE NUMERIC(15,3);
ALTER TABLE inventory_movements ALTER COLUMN quantity_before TYPE NUMERIC(15,3);
ALTER TABLE inventory_movements ALTER COLUMN quantity_after TYPE NUMERIC(15,3);
ALTER TABLE inventory_movements ALTER COLUMN unit_cost TYPE NUMERIC(15,2);
ALTER TABLE inventory_movements ALTER COLUMN total_cost TYPE NUMERIC(15,2);
ALTER TABLE inventory_movements ALTER COLUMN cost_price_before TYPE NUMERIC(15,2);
ALTER TABLE inventory_movements ALTER COLUMN cost_price_after TYPE NUMERIC(15,2);

-- ============================================================
-- 5. debtors — already NUMERIC(15,2) in 001, keep them. Add customer_phone if missing (used by UseCase).
-- ============================================================
ALTER TABLE debtors ALTER COLUMN total_owed TYPE NUMERIC(15,2);
ALTER TABLE debtors ALTER COLUMN balance_remaining TYPE NUMERIC(15,2);
ALTER TABLE debtors ALTER COLUMN amount_paid TYPE NUMERIC(15,2);
ALTER TABLE debtors ADD COLUMN IF NOT EXISTS customer_phone TEXT;