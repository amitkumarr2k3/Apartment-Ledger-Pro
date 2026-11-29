-- Accounting adjustment rows can be negative (for example round-off
-- corrections or expense reversals). The direction still identifies the ledger
-- movement, while the signed amount preserves the exact source total.
ALTER TABLE transactions
  DROP CONSTRAINT IF EXISTS transactions_amount_paise_check;
