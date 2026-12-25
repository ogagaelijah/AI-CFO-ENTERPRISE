-- 046_payments_allow_sale_reversal_ref.sql
-- Add 'SALE_REVERSAL' to allowed reference_type values on payments and
-- transactions so sale void/reversal refunds can be recorded distinctly
-- from ordinary SALE receipts.
--
-- Existing allowed values (after migration 017):
--   SALE, PURCHASE, EXPENSE, INCOME, DEBTOR, CREDITOR,
--   INVOICE, OTHER, FEE, DONATION
-- We add: SALE_REVERSAL

-- ── payments.reference_type ──
ALTER TABLE payments
    DROP CONSTRAINT IF EXISTS payments_reference_type_check;

ALTER TABLE payments
    ADD CONSTRAINT payments_reference_type_check
    CHECK (
        reference_type = ANY (ARRAY[
            'SALE'::text,
            'PURCHASE'::text,
            'EXPENSE'::text,
            'INCOME'::text,
            'DEBTOR'::text,
            'CREDITOR'::text,
            'INVOICE'::text,
            'OTHER'::text,
            'FEE'::text,
            'DONATION'::text,
            'SALE_REVERSAL'::text
        ])
    );

-- ── transactions.reference_type ──
ALTER TABLE transactions
    DROP CONSTRAINT IF EXISTS transactions_reference_type_check;

ALTER TABLE transactions
    ADD CONSTRAINT transactions_reference_type_check
    CHECK (
        (reference_type = ANY (ARRAY[
            'SALE'::text,
            'PURCHASE'::text,
            'EXPENSE'::text,
            'INCOME'::text,
            'DEBTOR'::text,
            'CREDITOR'::text,
            'INVOICE'::text,
            'OTHER'::text,
            'FEE'::text,
            'DONATION'::text,
            'SALE_REVERSAL'::text
        ]))
        OR (reference_type IS NULL)
    );