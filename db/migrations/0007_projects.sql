-- 0007_projects.sql
-- Purpose: projects created from accepted estimates, with scope, change
-- orders, payment schedule and payments, costs and budgets, milestones,
-- tasks and punch lists, installation schedule, materials and vendors,
-- progress updates and an audit trail (Milestone 7). Design: docs/PROJECTS.md.
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

-- ---------------------------------------------------------------------------
-- Guards shared by the tables below.
-- ---------------------------------------------------------------------------

-- Rows may change only in the listed columns (TG_ARGV); deletes are refused.
CREATE FUNCTION freeze_except() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows cannot be deleted', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - TG_ARGV) IS DISTINCT FROM (to_jsonb(OLD) - TG_ARGV) THEN
    RAISE EXCEPTION '% keeps its original record: only % may change', TG_TABLE_NAME, array_to_string(TG_ARGV, ', ') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- Financial records: never deleted or edited; voided once, with a reason.
CREATE FUNCTION void_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION '% rows are financial records and cannot be deleted; void them instead', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.voided_at IS NOT NULL THEN
    RAISE EXCEPTION 'this % row is already void', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['voided_at', 'voided_by', 'void_reason']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['voided_at', 'voided_by', 'void_reason']) THEN
    RAISE EXCEPTION '% rows are financial records: they can only be voided', TG_TABLE_NAME USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- Vendors: suppliers and subcontractors. Deactivated, never deleted.
-- ---------------------------------------------------------------------------
CREATE TABLE vendors (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text        NOT NULL DEFAULT 'supplier' CHECK (kind IN ('supplier', 'subcontractor', 'other')),
  name         text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  contact_name text        CHECK (length(contact_name) <= 120),
  phone        text        CHECK (length(phone) <= 40),
  email        text        CHECK (email = lower(email) AND length(email) <= 254),
  website      text        CHECK (length(website) <= 200),
  notes        text        CHECK (length(notes) <= 2000),
  active       boolean     NOT NULL DEFAULT true,
  created_by   uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX vendors_active_name ON vendors (lower(btrim(name))) WHERE active;

-- ---------------------------------------------------------------------------
-- Projects. One per accepted estimate unless another is explicitly
-- authorized (duplicate_reason). The original contract is frozen.
-- ---------------------------------------------------------------------------
CREATE TABLE projects (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  number                  integer     GENERATED ALWAYS AS IDENTITY (START WITH 1001) UNIQUE,
  customer_id             uuid        NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
  opportunity_id          uuid        NOT NULL REFERENCES opportunities (id) ON DELETE RESTRICT,
  estimate_id             uuid        NOT NULL REFERENCES estimates (id) ON DELETE RESTRICT,
  estimate_version_id     uuid        NOT NULL REFERENCES estimate_versions (id) ON DELETE RESTRICT,
  property_id             uuid        REFERENCES properties (id) ON DELETE RESTRICT,
  title                   text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  status                  text        NOT NULL DEFAULT 'planning'
                                      CHECK (status IN ('planning', 'scheduled', 'in_progress', 'on_hold', 'punch_list', 'completed', 'cancelled')),
  project_manager_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  start_on                date,
  target_completion_on    date,
  notes                   text        CHECK (length(notes) <= 4000),
  -- The accepted estimate, as accepted: total, tax, and revenue before tax.
  original_contract_cents bigint      NOT NULL,
  original_tax_cents      bigint      NOT NULL,
  original_revenue_cents  bigint      NOT NULL,
  duplicate_reason        text        CHECK (length(btrim(duplicate_reason)) BETWEEN 1 AND 500),
  duplicate_authorized_by uuid        REFERENCES users (id) ON DELETE RESTRICT,
  completed_at            timestamptz,
  completion_signed_by    text        CHECK (length(btrim(completion_signed_by)) BETWEEN 1 AND 120),
  completion_signed_on    date,
  completion_note         text        CHECK (length(completion_note) <= 2000),
  cancelled_at            timestamptz,
  cancel_reason           text        CHECK (length(cancel_reason) <= 500),
  created_by              uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT projects_duplicate CHECK ((duplicate_reason IS NULL) = (duplicate_authorized_by IS NULL)),
  CONSTRAINT projects_completed CHECK ((status = 'completed') = (completed_at IS NOT NULL)
                                       AND (status <> 'completed' OR (completion_signed_by IS NOT NULL AND completion_signed_on IS NOT NULL))),
  CONSTRAINT projects_cancelled CHECK ((status = 'cancelled') = (cancelled_at IS NOT NULL) AND (status <> 'cancelled' OR cancel_reason IS NOT NULL)),
  CONSTRAINT projects_dates CHECK (target_completion_on IS NULL OR start_on IS NULL OR target_completion_on >= start_on)
);
-- The duplicate rule: only one project per estimate without an authorized reason.
CREATE UNIQUE INDEX projects_one_per_estimate ON projects (estimate_id) WHERE duplicate_reason IS NULL;
CREATE INDEX projects_customer_idx ON projects (customer_id);
CREATE INDEX projects_opportunity_idx ON projects (opportunity_id);
CREATE INDEX projects_status_idx ON projects (status);

-- A project starts from an accepted estimate version, belongs to that
-- estimate's customer and opportunity, and its original contract is
-- exactly what the customer accepted.
CREATE FUNCTION project_source_check() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v record;
BEGIN
  SELECT ev.status, e.customer_id, e.opportunity_id, a.total_cents, a.tax_cents INTO v
    FROM estimate_versions ev
    JOIN estimates e ON e.id = ev.estimate_id
    LEFT JOIN estimate_acceptances a ON a.version_id = ev.id
   WHERE ev.id = NEW.estimate_version_id AND ev.estimate_id = NEW.estimate_id;
  IF NOT FOUND OR v.status <> 'accepted' OR v.total_cents IS NULL THEN
    RAISE EXCEPTION 'a project is created from an accepted version of its estimate' USING ERRCODE = 'check_violation';
  END IF;
  IF v.customer_id <> NEW.customer_id OR v.opportunity_id <> NEW.opportunity_id THEN
    RAISE EXCEPTION 'a project belongs to its estimate''s customer and opportunity' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.original_contract_cents <> v.total_cents OR NEW.original_tax_cents <> v.tax_cents
     OR NEW.original_revenue_cents <> v.total_cents - v.tax_cents THEN
    RAISE EXCEPTION 'a project''s original contract is the accepted total' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER projects_source BEFORE INSERT ON projects FOR EACH ROW EXECUTE FUNCTION project_source_check();

CREATE TRIGGER projects_guard BEFORE UPDATE OR DELETE ON projects
  FOR EACH ROW EXECUTE FUNCTION freeze_except(
    'title', 'status', 'project_manager_user_id', 'property_id', 'start_on', 'target_completion_on', 'notes',
    'completed_at', 'completion_signed_by', 'completion_signed_on', 'completion_note', 'cancelled_at', 'cancel_reason', 'updated_at');

CREATE TABLE project_members (
  project_id uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  role       text        NOT NULL DEFAULT 'installer' CHECK (role IN ('project_manager', 'lead_installer', 'installer', 'designer', 'other')),
  added_by   uuid        REFERENCES users (id) ON DELETE RESTRICT,
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user_idx ON project_members (user_id);

-- ---------------------------------------------------------------------------
-- Change orders: separately documented, frozen once sent, approved or
-- rejected on record. Amounts may be negative (credits).
-- ---------------------------------------------------------------------------
CREATE TABLE change_orders (
  id                   uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id           uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  number               integer     NOT NULL CHECK (number >= 1),
  status               text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'approved', 'rejected', 'void')),
  title                text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  reason               text        CHECK (length(reason) <= 2000),
  schedule_impact_days integer     NOT NULL DEFAULT 0 CHECK (schedule_impact_days BETWEEN -365 AND 365),
  tax_rate_bp          integer     NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 2500),
  billing              text        NOT NULL DEFAULT 'on_approval' CHECK (billing IN ('on_approval', 'with_final')),
  subtotal_cents       bigint      NOT NULL DEFAULT 0,
  tax_cents            bigint      NOT NULL DEFAULT 0,
  total_cents          bigint      NOT NULL DEFAULT 0,
  sent_at              timestamptz,
  sent_by              uuid        REFERENCES users (id) ON DELETE RESTRICT,
  decided_at           timestamptz,
  voided_at            timestamptz,
  voided_by            uuid        REFERENCES users (id) ON DELETE RESTRICT,
  void_reason          text        CHECK (length(void_reason) <= 500),
  created_by           uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, number),
  CONSTRAINT change_orders_sent CHECK (
    CASE status WHEN 'draft' THEN sent_at IS NULL WHEN 'void' THEN true ELSE sent_at IS NOT NULL END),
  CONSTRAINT change_orders_decided CHECK ((status IN ('approved', 'rejected')) = (decided_at IS NOT NULL)),
  CONSTRAINT change_orders_void CHECK ((status = 'void') = (voided_at IS NOT NULL) AND (status <> 'void' OR void_reason IS NOT NULL))
);

CREATE FUNCTION change_order_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'change orders cannot be deleted; void them instead' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'draft' AND (to_jsonb(NEW) - ARRAY['status', 'decided_at', 'voided_at', 'voided_by', 'void_reason', 'updated_at'])
                              IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status', 'decided_at', 'voided_at', 'voided_by', 'void_reason', 'updated_at']) THEN
    RAISE EXCEPTION 'change order % was sent to the customer and cannot be changed', OLD.number USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'draft' AND NEW.status IN ('sent', 'void'))
    OR (OLD.status = 'sent' AND NEW.status IN ('approved', 'rejected', 'void'))) THEN
    RAISE EXCEPTION 'change order % cannot go from % to %', OLD.number, OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER change_orders_guard BEFORE UPDATE OR DELETE ON change_orders FOR EACH ROW EXECUTE FUNCTION change_order_guard();

CREATE TABLE change_order_lines (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  change_order_id  uuid          NOT NULL REFERENCES change_orders (id) ON DELETE RESTRICT,
  position         integer       NOT NULL,
  kind             text          NOT NULL CHECK (kind IN ('service', 'labor', 'material', 'custom')),
  name             text          NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 140),
  description      text          CHECK (length(description) <= 2000),
  quantity         numeric(12,3) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  unit             text          NOT NULL CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  unit_price_cents bigint        NOT NULL CHECK (unit_price_cents BETWEEN -10000000000 AND 10000000000),
  taxable          boolean       NOT NULL DEFAULT false,
  UNIQUE (change_order_id, position)
);

-- Lines belong to their change order: only a draft's can change.
CREATE FUNCTION change_order_line_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status FROM change_orders WHERE id = coalesce(NEW.change_order_id, OLD.change_order_id);
  IF v_status IS DISTINCT FROM 'draft' THEN
    RAISE EXCEPTION 'lines of a change order that was sent cannot be changed' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER change_order_lines_guard BEFORE INSERT OR UPDATE OR DELETE ON change_order_lines
  FOR EACH ROW EXECUTE FUNCTION change_order_line_guard();

CREATE TABLE change_order_approvals (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  change_order_id uuid        NOT NULL UNIQUE REFERENCES change_orders (id) ON DELETE RESTRICT,
  decision        text        NOT NULL CHECK (decision IN ('approved', 'rejected')),
  signer_name     text        CHECK (length(btrim(signer_name)) BETWEEN 1 AND 120),
  method          text        CHECK (method IN ('signed_change_order', 'email', 'in_person', 'phone', 'other')),
  decided_at      timestamptz NOT NULL,
  reason          text        CHECK (length(reason) <= 1000),
  note            text        CHECK (length(note) <= 2000),
  recorded_by     uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT change_order_approvals_shape CHECK (
    CASE decision WHEN 'approved' THEN signer_name IS NOT NULL AND method IS NOT NULL ELSE reason IS NOT NULL END)
);
CREATE TRIGGER change_order_approvals_append_only BEFORE UPDATE OR DELETE ON change_order_approvals
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();

-- ---------------------------------------------------------------------------
-- Scope: frozen copies of the accepted lines, then of approved change orders.
-- ---------------------------------------------------------------------------
CREATE TABLE project_scope_items (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid          NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  position         integer       NOT NULL,
  source           text          NOT NULL CHECK (source IN ('estimate', 'change_order')),
  estimate_item_id uuid          REFERENCES estimate_items (id) ON DELETE RESTRICT,
  change_order_id  uuid          REFERENCES change_orders (id) ON DELETE RESTRICT,
  section_title    text          NOT NULL CHECK (length(section_title) <= 140),
  section_kind     text          NOT NULL CHECK (section_kind IN ('included', 'optional', 'choice', 'change_order')),
  kind             text          NOT NULL CHECK (kind IN ('service', 'labor', 'material', 'custom')),
  catalog_item_id  uuid          REFERENCES catalog_items (id) ON DELETE RESTRICT,
  name             text          NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 140),
  description      text          CHECK (length(description) <= 2000),
  quantity         numeric(12,3) NOT NULL,
  unit             text          NOT NULL,
  unit_price_cents bigint        NOT NULL,
  amount_cents     bigint        NOT NULL,
  taxable          boolean       NOT NULL,
  created_at       timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT project_scope_source CHECK (CASE source WHEN 'estimate' THEN estimate_item_id IS NOT NULL ELSE change_order_id IS NOT NULL END)
);
CREATE INDEX project_scope_items_project_idx ON project_scope_items (project_id, position);
CREATE TRIGGER project_scope_items_append_only BEFORE UPDATE OR DELETE ON project_scope_items
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();

-- ---------------------------------------------------------------------------
-- Milestones, tasks and punch items, installation schedule.
-- ---------------------------------------------------------------------------
CREATE TABLE project_milestones (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  position     integer     NOT NULL,
  title        text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  due_on       date,
  completed_at timestamptz,
  completed_by uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_milestones_project_idx ON project_milestones (project_id, position);

CREATE TABLE project_tasks (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id       uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  kind             text        NOT NULL DEFAULT 'task' CHECK (kind IN ('task', 'punch')),
  milestone_id     uuid        REFERENCES project_milestones (id) ON DELETE SET NULL,
  title            text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  description      text        CHECK (length(description) <= 2000),
  location         text        CHECK (length(location) <= 120),
  assignee_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  due_on           date,
  status           text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  completed_at     timestamptz,
  completed_by     uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_by       uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_tasks_done CHECK ((status = 'done') = (completed_at IS NOT NULL))
);
CREATE INDEX project_tasks_project_idx ON project_tasks (project_id, kind, status);
CREATE INDEX project_tasks_assignee_idx ON project_tasks (assignee_user_id) WHERE status IN ('open', 'in_progress');

CREATE TABLE project_schedule_entries (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  title      text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  starts_at  timestamptz NOT NULL,
  ends_at    timestamptz NOT NULL,
  status     text        NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'done', 'cancelled')),
  notes      text        CHECK (length(notes) <= 2000),
  created_by uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT project_schedule_times CHECK (ends_at > starts_at AND ends_at - starts_at <= interval '14 days')
);
CREATE INDEX project_schedule_entries_time_idx ON project_schedule_entries (starts_at, ends_at) WHERE status = 'scheduled';
CREATE INDEX project_schedule_entries_project_idx ON project_schedule_entries (project_id, starts_at);

CREATE TABLE project_schedule_assignees (
  entry_id uuid NOT NULL REFERENCES project_schedule_entries (id) ON DELETE CASCADE,
  user_id  uuid NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  PRIMARY KEY (entry_id, user_id)
);
CREATE INDEX project_schedule_assignees_user_idx ON project_schedule_assignees (user_id);

-- ---------------------------------------------------------------------------
-- Procurement, budgets and the cost ledger.
-- ---------------------------------------------------------------------------
CREATE TABLE project_materials (
  id                  uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id          uuid          NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  scope_item_id       uuid          REFERENCES project_scope_items (id) ON DELETE RESTRICT,
  vendor_id           uuid          REFERENCES vendors (id) ON DELETE RESTRICT,
  description         text          NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 200),
  quantity            numeric(12,3) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  unit                text          NOT NULL CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  status              text          NOT NULL DEFAULT 'to_order' CHECK (status IN ('to_order', 'ordered', 'received', 'installed', 'cancelled')),
  po_number           text          CHECK (length(po_number) <= 60),
  ordered_on          date,
  expected_on         date,
  received_on         date,
  expected_cost_cents bigint        CHECK (expected_cost_cents BETWEEN 0 AND 100000000000),
  notes               text          CHECK (length(notes) <= 2000),
  created_by          uuid          REFERENCES users (id) ON DELETE RESTRICT,
  created_at          timestamptz   NOT NULL DEFAULT now(),
  updated_at          timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX project_materials_project_idx ON project_materials (project_id);

CREATE TABLE project_budgets (
  project_id   uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  category     text        NOT NULL CHECK (category IN ('materials', 'labor', 'subcontractor', 'equipment', 'permits', 'other')),
  budget_cents bigint      NOT NULL CHECK (budget_cents BETWEEN 0 AND 100000000000),
  updated_by   uuid        REFERENCES users (id) ON DELETE RESTRICT,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, category)
);

CREATE TABLE project_costs (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id   uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  category     text        NOT NULL CHECK (category IN ('materials', 'labor', 'subcontractor', 'equipment', 'permits', 'other')),
  incurred_on  date        NOT NULL,
  vendor_id    uuid        REFERENCES vendors (id) ON DELETE RESTRICT,
  material_id  uuid        REFERENCES project_materials (id) ON DELETE RESTRICT,
  description  text        NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 200),
  reference    text        CHECK (length(reference) <= 80),
  -- Negative for a vendor credit.
  amount_cents bigint      NOT NULL CHECK (amount_cents <> 0 AND amount_cents BETWEEN -100000000000 AND 100000000000),
  recorded_by  uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    uuid        REFERENCES users (id) ON DELETE RESTRICT,
  void_reason  text        CHECK (length(void_reason) <= 500),
  CONSTRAINT project_costs_void CHECK ((voided_at IS NULL) = (void_reason IS NULL) AND (voided_at IS NULL) = (voided_by IS NULL))
);
CREATE INDEX project_costs_project_idx ON project_costs (project_id, incurred_on);
CREATE TRIGGER project_costs_void_only BEFORE UPDATE OR DELETE ON project_costs FOR EACH ROW EXECUTE FUNCTION void_only();

-- ---------------------------------------------------------------------------
-- Billing schedule and payments received.
-- ---------------------------------------------------------------------------
CREATE TABLE project_payment_items (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  position        integer     NOT NULL,
  kind            text        NOT NULL CHECK (kind IN ('deposit', 'progress', 'final', 'change_order')),
  label           text        NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 120),
  due_text        text        CHECK (length(due_text) <= 120),
  -- Negative for a change-order credit.
  amount_cents    bigint      NOT NULL,
  source          text        NOT NULL CHECK (source IN ('estimate', 'change_order')),
  change_order_id uuid        REFERENCES change_orders (id) ON DELETE RESTRICT,
  milestone_id    uuid        REFERENCES project_milestones (id) ON DELETE SET NULL,
  due_on          date,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, position),
  CONSTRAINT project_payment_items_source CHECK ((source = 'change_order') = (change_order_id IS NOT NULL))
);
CREATE TRIGGER project_payment_items_guard BEFORE UPDATE OR DELETE ON project_payment_items
  FOR EACH ROW EXECUTE FUNCTION freeze_except('due_on', 'milestone_id');

CREATE TABLE project_payments (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  payment_item_id uuid        REFERENCES project_payment_items (id) ON DELETE RESTRICT,
  received_on     date        NOT NULL,
  amount_cents    bigint      NOT NULL CHECK (amount_cents BETWEEN 1 AND 100000000000),
  method          text        NOT NULL CHECK (method IN ('check', 'ach', 'card', 'cash', 'wire', 'other')),
  reference       text        CHECK (length(reference) <= 80),
  note            text        CHECK (length(note) <= 1000),
  recorded_by     uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  voided_at       timestamptz,
  voided_by       uuid        REFERENCES users (id) ON DELETE RESTRICT,
  void_reason     text        CHECK (length(void_reason) <= 500),
  CONSTRAINT project_payments_void CHECK ((voided_at IS NULL) = (void_reason IS NULL) AND (voided_at IS NULL) = (voided_by IS NULL))
);
CREATE INDEX project_payments_project_idx ON project_payments (project_id, received_on);
CREATE TRIGGER project_payments_void_only BEFORE UPDATE OR DELETE ON project_payments FOR EACH ROW EXECUTE FUNCTION void_only();

-- ---------------------------------------------------------------------------
-- Progress updates, photo/document references and the trail (append-only).
-- ---------------------------------------------------------------------------
CREATE TABLE project_updates (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id     uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  kind           text        NOT NULL DEFAULT 'update' CHECK (kind IN ('update', 'site_visit', 'issue')),
  body           text        NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 4000),
  author_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_updates_project_idx ON project_updates (project_id, occurred_at DESC);
CREATE TRIGGER project_updates_append_only BEFORE UPDATE OR DELETE ON project_updates FOR EACH ROW EXECUTE FUNCTION reject_row_update();

CREATE TABLE project_references (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  update_id  uuid        REFERENCES project_updates (id) ON DELETE RESTRICT,
  kind       text        NOT NULL CHECK (kind IN ('photo', 'document', 'link')),
  title      text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  url        text        NOT NULL CHECK (url ~ '^https?://[^\s]+$' AND length(url) <= 2000),
  added_by   uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_references_project_idx ON project_references (project_id);
CREATE TRIGGER project_references_append_only BEFORE UPDATE OR DELETE ON project_references FOR EACH ROW EXECUTE FUNCTION reject_row_update();

CREATE TABLE project_events (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  project_id    uuid        NOT NULL REFERENCES projects (id) ON DELETE RESTRICT,
  kind          text        NOT NULL CHECK (kind IN (
    'created', 'updated', 'status_changed', 'completed', 'reopened', 'cancelled',
    'member_added', 'member_removed', 'milestone_added', 'milestone_updated', 'milestone_completed',
    'task_added', 'task_updated', 'schedule_added', 'schedule_updated', 'material_added', 'material_updated',
    'budget_updated', 'cost_recorded', 'cost_voided', 'payment_item_updated', 'payment_recorded', 'payment_voided',
    'change_order_created', 'change_order_saved', 'change_order_sent', 'change_order_approved', 'change_order_rejected', 'change_order_voided',
    'update_posted', 'pdf_generated')),
  actor_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  ip            inet,
  user_agent    text        CHECK (length(user_agent) <= 300),
  details       jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX project_events_project_idx ON project_events (project_id, id DESC);
CREATE TRIGGER project_events_append_only BEFORE UPDATE OR DELETE ON project_events FOR EACH ROW EXECUTE FUNCTION reject_row_update();

-- ---------------------------------------------------------------------------
-- Opportunity timeline: project milestones appear there (and so in the
-- customer's combined history).
-- ---------------------------------------------------------------------------
ALTER TABLE opportunity_activities DROP CONSTRAINT opportunity_activities_kind_check;
ALTER TABLE opportunity_activities ADD CONSTRAINT opportunity_activities_kind_check
  CHECK (kind IN ('created', 'note', 'call', 'email', 'meeting', 'stage_changed', 'updated', 'assigned', 'won', 'lost', 'reopened',
                  'estimate_issued', 'estimate_accepted', 'estimate_declined', 'project_created', 'project_completed', 'change_order_approved'));
