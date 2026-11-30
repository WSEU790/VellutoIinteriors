-- 0009_invoices.sql
-- Purpose: invoices that bill the project billing schedule, allocation of
-- recorded payments to invoices, numbered receipts, billing settings and an
-- invoice trail (Milestone 8). Design: docs/INVOICES.md.
--
-- No money is recorded twice: invoices reference project_payment_items and
-- allocations reference project_payments. Revenue stays with the accepted
-- estimate and approved change orders.
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

-- ---------------------------------------------------------------------------
-- Gapless numbering: the next number per document kind, taken under a row
-- lock in the transaction that issues the document.
-- ---------------------------------------------------------------------------
CREATE TABLE document_counters (
  kind        text    PRIMARY KEY CHECK (kind IN ('invoice', 'receipt')),
  next_number integer NOT NULL CHECK (next_number >= 1)
);

-- ---------------------------------------------------------------------------
-- Billing settings: one row. Unset until the business confirms them.
-- ---------------------------------------------------------------------------
CREATE TABLE billing_settings (
  id               boolean     PRIMARY KEY DEFAULT true CHECK (id),
  -- Days from issue to due date; NULL means due on receipt.
  default_due_days integer     CHECK (default_due_days BETWEEN 0 AND 365),
  invoice_notes    text        CHECK (length(invoice_notes) <= 2000),
  statement_notes  text        CHECK (length(statement_notes) <= 2000),
  updated_by       uuid        REFERENCES users (id) ON DELETE RESTRICT,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
INSERT INTO billing_settings DEFAULT VALUES;

-- ---------------------------------------------------------------------------
-- Invoices. Drafts have no number; issuing numbers and freezes them; a draft
-- or an issued invoice can be voided with a reason. Nothing is deleted.
-- ---------------------------------------------------------------------------
CREATE TABLE invoices (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  number      integer     UNIQUE CHECK (number >= 1),
  project_id  uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  customer_id uuid        NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
  kind        text        NOT NULL CHECK (kind IN ('deposit', 'progress', 'final', 'change_order')),
  status      text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'void')),
  issue_date  date,
  due_date    date,
  notes       text        CHECK (length(notes) <= 2000),
  total_cents bigint      NOT NULL DEFAULT 0,
  -- Taken at issue: who the invoice is addressed to, and the business details printed on it.
  bill_to     jsonb,
  business    jsonb,
  issued_at   timestamptz,
  issued_by   uuid        REFERENCES users (id) ON DELETE RESTRICT,
  voided_at   timestamptz,
  voided_by   uuid        REFERENCES users (id) ON DELETE RESTRICT,
  void_reason text        CHECK (length(void_reason) <= 500),
  created_by  uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoices_numbered CHECK (
    CASE status WHEN 'draft' THEN number IS NULL WHEN 'issued' THEN number IS NOT NULL ELSE true END),
  CONSTRAINT invoices_issued CHECK (
    (number IS NULL) = (issued_at IS NULL)
    AND (issued_at IS NULL OR (issue_date IS NOT NULL AND due_date IS NOT NULL AND bill_to IS NOT NULL AND business IS NOT NULL AND issued_by IS NOT NULL))),
  CONSTRAINT invoices_dates CHECK (due_date IS NULL OR issue_date IS NULL OR due_date >= issue_date),
  CONSTRAINT invoices_total CHECK (status = 'draft' OR total_cents >= 0),
  CONSTRAINT invoices_void CHECK ((status = 'void') = (voided_at IS NOT NULL) AND (status <> 'void' OR (void_reason IS NOT NULL AND voided_by IS NOT NULL)))
);
CREATE INDEX invoices_project_idx ON invoices (project_id);
CREATE INDEX invoices_customer_idx ON invoices (customer_id, status);
CREATE INDEX invoices_open_due_idx ON invoices (due_date) WHERE status = 'issued';

CREATE TABLE invoice_lines (
  id              uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      uuid    NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  position        integer NOT NULL,
  payment_item_id uuid    NOT NULL REFERENCES project_payment_items (id) ON DELETE RESTRICT,
  description     text    NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 200),
  -- Negative for a change-order credit.
  amount_cents    bigint  NOT NULL CHECK (amount_cents <> 0),
  UNIQUE (invoice_id, position),
  UNIQUE (invoice_id, payment_item_id)
);
CREATE INDEX invoice_lines_item_idx ON invoice_lines (payment_item_id);

-- An invoice belongs to its project's customer.
CREATE FUNCTION invoice_customer_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = NEW.project_id AND customer_id = NEW.customer_id) THEN
    RAISE EXCEPTION 'an invoice belongs to its project''s customer' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoices_customer BEFORE INSERT OR UPDATE OF project_id, customer_id ON invoices
  FOR EACH ROW EXECUTE FUNCTION invoice_customer_check();

-- Lifecycle and immutability. Issuing also checks that no billing item is
-- invoiced beyond its amount and that the total matches the lines.
CREATE FUNCTION invoice_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  over record;
  lines_total bigint;
  line_count integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'invoices are kept on record: void them instead' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'void' THEN
    RAISE EXCEPTION 'invoice % is void and cannot change', coalesce(OLD.number::text, '(draft)') USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'issued' THEN
    IF NEW.status <> 'void' OR (to_jsonb(NEW) - ARRAY['status', 'voided_at', 'voided_by', 'void_reason', 'updated_at'])
                               IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'voided_at', 'voided_by', 'void_reason', 'updated_at']) THEN
      RAISE EXCEPTION 'invoice % was issued and cannot be changed; void it and issue a corrected one', OLD.number USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF NEW.status = 'void' AND OLD.status <> 'void'
     AND EXISTS (SELECT 1 FROM payment_allocations WHERE invoice_id = OLD.id AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'remove the payments applied to this invoice before voiding it' USING ERRCODE = 'check_violation';
  END IF;

  IF OLD.status = 'draft' AND NEW.status = 'issued' THEN
    SELECT coalesce(sum(amount_cents), 0), count(*) INTO lines_total, line_count FROM invoice_lines WHERE invoice_id = NEW.id;
    IF line_count = 0 THEN
      RAISE EXCEPTION 'an invoice needs at least one line' USING ERRCODE = 'check_violation';
    END IF;
    IF lines_total <> NEW.total_cents THEN
      RAISE EXCEPTION 'an invoice total must equal its lines' USING ERRCODE = 'check_violation';
    END IF;
    -- Every item on this invoice, with what issued invoices (this one included) bill of it.
    SELECT i.id, i.label, i.amount_cents, billed.total INTO over
      FROM project_payment_items i
      JOIN LATERAL (
        SELECT sum(l.amount_cents) AS total
          FROM invoice_lines l JOIN invoices v ON v.id = l.invoice_id
         WHERE l.payment_item_id = i.id AND (v.status = 'issued' OR v.id = NEW.id)
      ) billed ON true
     WHERE i.id IN (SELECT payment_item_id FROM invoice_lines WHERE invoice_id = NEW.id)
       AND (i.project_id <> NEW.project_id
            OR sign(billed.total) * sign(i.amount_cents) < 0
            OR abs(billed.total) > abs(i.amount_cents))
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'billing item "%" would be invoiced beyond its amount', over.label USING ERRCODE = 'check_violation';
    END IF;
  ELSIF NEW.status <> OLD.status AND NOT ((OLD.status = 'draft' AND NEW.status IN ('issued', 'void')) OR (OLD.status = 'issued' AND NEW.status = 'void')) THEN
    RAISE EXCEPTION 'an invoice cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoices_guard BEFORE UPDATE OR DELETE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_guard();

-- Lines belong to drafts, bill items of the same project, and never more than an item's amount.
CREATE FUNCTION invoice_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  inv record;
  item record;
BEGIN
  SELECT status, project_id INTO inv FROM invoices WHERE id = coalesce(NEW.invoice_id, OLD.invoice_id);
  IF inv.status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'lines of an issued or void invoice cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  SELECT project_id, amount_cents INTO item FROM project_payment_items WHERE id = NEW.payment_item_id;
  IF item.project_id IS DISTINCT FROM inv.project_id THEN
    RAISE EXCEPTION 'an invoice bills its own project''s billing schedule' USING ERRCODE = 'check_violation';
  END IF;
  IF sign(NEW.amount_cents) <> sign(item.amount_cents) OR abs(NEW.amount_cents) > abs(item.amount_cents) THEN
    RAISE EXCEPTION 'an invoice line cannot exceed its billing item' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON invoice_lines
  FOR EACH ROW EXECUTE FUNCTION invoice_line_guard();

-- ---------------------------------------------------------------------------
-- Allocations: parts of recorded payments applied to issued invoices.
-- ---------------------------------------------------------------------------
CREATE TABLE payment_allocations (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id   uuid        NOT NULL REFERENCES project_payments (id) ON DELETE RESTRICT,
  invoice_id   uuid        NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  amount_cents bigint      NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000000),
  created_by   uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    uuid        REFERENCES users (id) ON DELETE RESTRICT,
  void_reason  text        CHECK (length(void_reason) <= 500),
  CONSTRAINT payment_allocations_void CHECK ((voided_at IS NULL) = (void_reason IS NULL) AND (voided_at IS NULL) = (voided_by IS NULL))
);
CREATE INDEX payment_allocations_payment_idx ON payment_allocations (payment_id) WHERE voided_at IS NULL;
CREATE INDEX payment_allocations_invoice_idx ON payment_allocations (invoice_id) WHERE voided_at IS NULL;
CREATE TRIGGER payment_allocations_void_only BEFORE UPDATE OR DELETE ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION void_only();

-- A payment is never applied beyond its amount, nor an invoice paid beyond its total.
CREATE FUNCTION payment_allocation_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  pay record;
  inv record;
  used bigint;
  paid bigint;
BEGIN
  -- Lock both rows so concurrent allocations are checked one after another.
  SELECT project_id, amount_cents, voided_at INTO pay FROM project_payments WHERE id = NEW.payment_id FOR UPDATE;
  SELECT project_id, status, total_cents, number INTO inv FROM invoices WHERE id = NEW.invoice_id FOR UPDATE;
  IF pay.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'a void payment cannot be applied' USING ERRCODE = 'check_violation';
  END IF;
  IF inv.status <> 'issued' THEN
    RAISE EXCEPTION 'payments are applied to issued invoices only' USING ERRCODE = 'check_violation';
  END IF;
  IF pay.project_id <> inv.project_id THEN
    RAISE EXCEPTION 'a payment is applied to invoices of its own project' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO used FROM payment_allocations WHERE payment_id = NEW.payment_id AND voided_at IS NULL;
  IF used + NEW.amount_cents > pay.amount_cents THEN
    RAISE EXCEPTION 'a payment cannot be applied beyond its amount' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(amount_cents), 0) INTO paid FROM payment_allocations WHERE invoice_id = NEW.invoice_id AND voided_at IS NULL;
  IF paid + NEW.amount_cents > inv.total_cents THEN
    RAISE EXCEPTION 'invoice % cannot be paid beyond its total', inv.number USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER payment_allocations_check BEFORE INSERT ON payment_allocations
  FOR EACH ROW EXECUTE FUNCTION payment_allocation_check();

-- A payment is voided only once its allocations are removed.
CREATE FUNCTION payment_void_allocations_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.voided_at IS NOT NULL AND OLD.voided_at IS NULL
     AND EXISTS (SELECT 1 FROM payment_allocations WHERE payment_id = NEW.id AND voided_at IS NULL) THEN
    RAISE EXCEPTION 'remove this payment''s allocations before voiding it' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER project_payments_allocations BEFORE UPDATE ON project_payments
  FOR EACH ROW EXECUTE FUNCTION payment_void_allocations_check();

-- ---------------------------------------------------------------------------
-- Receipts: one number per payment, append-only. Existing payments are
-- numbered in the order they were recorded.
-- ---------------------------------------------------------------------------
CREATE TABLE payment_receipts (
  payment_id uuid        PRIMARY KEY REFERENCES project_payments (id) ON DELETE RESTRICT,
  number     integer     NOT NULL UNIQUE CHECK (number >= 1),
  issued_at  timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER payment_receipts_append_only BEFORE UPDATE OR DELETE ON payment_receipts
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();

INSERT INTO payment_receipts (payment_id, number, issued_at)
SELECT id, 1000 + row_number() OVER (ORDER BY recorded_at, id), recorded_at FROM project_payments;

INSERT INTO document_counters (kind, next_number) VALUES
  ('invoice', 1001),
  ('receipt', 1001 + (SELECT count(*) FROM payment_receipts));

-- ---------------------------------------------------------------------------
-- The invoice trail (append-only).
-- ---------------------------------------------------------------------------
CREATE TABLE invoice_events (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  invoice_id    uuid        NOT NULL REFERENCES invoices (id) ON DELETE RESTRICT,
  kind          text        NOT NULL CHECK (kind IN ('created', 'saved', 'issued', 'voided', 'pdf_generated', 'allocation_added', 'allocation_voided')),
  actor_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  ip            inet,
  user_agent    text        CHECK (length(user_agent) <= 300),
  details       jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX invoice_events_invoice_idx ON invoice_events (invoice_id, id DESC);
CREATE TRIGGER invoice_events_append_only BEFORE UPDATE OR DELETE ON invoice_events
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();

-- ---------------------------------------------------------------------------
-- The project trail shows billing too.
-- ---------------------------------------------------------------------------
ALTER TABLE project_events DROP CONSTRAINT project_events_kind_check;
ALTER TABLE project_events ADD CONSTRAINT project_events_kind_check CHECK (kind IN (
  'created', 'updated', 'status_changed', 'completed', 'reopened', 'cancelled',
  'member_added', 'member_removed', 'milestone_added', 'milestone_updated', 'milestone_completed',
  'task_added', 'task_updated', 'schedule_added', 'schedule_updated', 'material_added', 'material_updated',
  'budget_updated', 'cost_recorded', 'cost_voided', 'payment_item_updated', 'payment_recorded', 'payment_voided',
  'change_order_created', 'change_order_saved', 'change_order_sent', 'change_order_approved', 'change_order_rejected', 'change_order_voided',
  'update_posted', 'pdf_generated',
  'invoice_issued', 'invoice_voided', 'allocation_added', 'allocation_voided'));
