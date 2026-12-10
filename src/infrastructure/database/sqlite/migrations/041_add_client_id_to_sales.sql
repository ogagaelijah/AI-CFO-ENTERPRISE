-- migrations/041_add_client_id_to_sales.sql
ALTER TABLE sales ADD COLUMN client_id TEXT;

-- This UNIQUE index is the ultimate guard against duplicates.
-- It ensures that a specific offline sale can only ever be saved ONCE per business.
CREATE UNIQUE INDEX idx_sales_business_client_id 
ON sales(business_id, client_id) 
WHERE client_id IS NOT NULL;