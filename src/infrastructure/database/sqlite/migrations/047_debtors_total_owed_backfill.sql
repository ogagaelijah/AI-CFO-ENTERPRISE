-- 047_debtors_total_owed_backfill.sql
-- Debtor ledger tally fix: total_owed = total credit given.
--
-- RecordSaleUseCase before v4.0.4 incremented total_owed by
-- balanceRemaining only, while amount_paid incremented by the
-- upfront paidAmount on PARTIAL sales. So total_owed became
-- cumulative unpaid portions only and did not tally:
--   total_owed != amount_paid + balance_remaining
--
-- Correct industry-standard customer-account ledger:
--   total_owed (total credit given, cumulative)
--     = amount_paid (cumulative) + balance_remaining (current)
--
-- Backfill existing rows to that identity. updated_at = NOW()
-- so offline replica pull (?since=) receives corrected rows.
-- Idempotent: WHERE clause only touches mismatched rows.

UPDATE debtors
SET total_owed = COALESCE(amount_paid, 0) + COALESCE(balance_remaining, 0),
    updated_at = NOW()
WHERE deleted_at IS NULL
  AND COALESCE(total_owed, 0) <> COALESCE(amount_paid, 0) + COALESCE(balance_remaining, 0);