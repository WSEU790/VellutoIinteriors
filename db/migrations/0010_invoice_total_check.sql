-- 0010_invoice_total_check.sql
-- Purpose: an invoice total can't be negative once issued. 0009 applied the
-- rule to every status except draft, so a draft whose lines added up to a
-- credit couldn't be voided. Issued invoices are unaffected.
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

ALTER TABLE invoices DROP CONSTRAINT invoices_total;
ALTER TABLE invoices ADD CONSTRAINT invoices_total CHECK (status <> 'issued' OR total_cents >= 0);
