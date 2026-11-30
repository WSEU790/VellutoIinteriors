-- 0006_estimates.sql
-- Purpose: estimates and proposals: a price catalogue, proposal settings,
-- estimates with immutable issued versions, acceptances and an audit trail
-- (Milestone 6). Design: docs/ESTIMATES.md.
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

-- ---------------------------------------------------------------------------
-- Proposal settings: one row. Contact details start empty: nothing invented.
-- ---------------------------------------------------------------------------
CREATE TABLE estimate_settings (
  id                       boolean     PRIMARY KEY DEFAULT true CHECK (id),
  business_name            text        NOT NULL DEFAULT 'Velluto Interiors LLC' CHECK (length(btrim(business_name)) BETWEEN 1 AND 120),
  tagline                  text        CHECK (length(tagline) <= 120) DEFAULT 'Where Craftsmanship Meets Distinction.',
  address                  text        CHECK (length(address) <= 300),
  phone                    text        CHECK (length(phone) <= 40),
  email                    text        CHECK (length(email) <= 254),
  website                  text        CHECK (length(website) <= 200),
  license_number           text        CHECK (length(license_number) <= 60),
  default_tax_rate_bp      integer     NOT NULL DEFAULT 0 CHECK (default_tax_rate_bp BETWEEN 0 AND 2500),
  default_valid_days       integer     NOT NULL DEFAULT 30 CHECK (default_valid_days BETWEEN 1 AND 365),
  default_terms            text        NOT NULL CHECK (length(default_terms) <= 20000),
  default_payment_schedule jsonb       NOT NULL,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               uuid        REFERENCES users (id) ON DELETE RESTRICT
);

INSERT INTO estimate_settings (default_terms, default_payment_schedule) VALUES (
$terms$SAMPLE TERMS: replace with terms reviewed by the company's attorney (Settings > Proposal settings), including any notices Florida law requires for residential construction contracts.

1. Scope. The work is limited to the items, quantities and selections in this proposal. Anything else is extra work, priced in a written change order before it begins.
2. Selections. Finishes, materials and appliances are as described. Natural materials vary in colour and veining; samples are representative.
3. Schedule. Dates depend on timely selections, site access and the lead times of manufacturers and suppliers.
4. Payments. Payments are due as set out in the payment schedule. Work may pause while a payment is overdue.
5. Site. The client provides clear access, power and water, and removes or protects personal property in the work area.
6. Concealed conditions. Conditions hidden behind walls, floors or ceilings that require extra work are handled by change order.
7. Warranty. Workmanship is warranted for one year from completion. Manufacturer warranties apply to products and appliances.
8. Validity. This proposal is valid until the date shown.$terms$,
  '[{"kind":"deposit","label":"Deposit","due":"On acceptance","percentBp":3000},
    {"kind":"progress","label":"Progress payment","due":"On cabinet delivery","percentBp":4000},
    {"kind":"final","label":"Final payment","due":"On completion"}]'::jsonb
);

-- ---------------------------------------------------------------------------
-- Catalogue: reusable services, labor and materials. Deactivated, never
-- deleted; estimates copy what they use, so price changes never alter one.
-- ---------------------------------------------------------------------------
CREATE TABLE catalog_items (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text        NOT NULL CHECK (kind IN ('service', 'labor', 'material')),
  code             text        CHECK (length(btrim(code)) BETWEEN 1 AND 40),
  name             text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 140),
  description      text        CHECK (length(description) <= 2000),
  unit             text        NOT NULL DEFAULT 'each' CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  unit_price_cents bigint      NOT NULL CHECK (unit_price_cents BETWEEN 0 AND 10000000000),
  taxable          boolean     NOT NULL DEFAULT false,
  active           boolean     NOT NULL DEFAULT true,
  created_by       uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX catalog_items_code ON catalog_items (lower(btrim(code))) WHERE code IS NOT NULL;
CREATE INDEX catalog_items_name_idx ON catalog_items (lower(name));

-- ---------------------------------------------------------------------------
-- Estimates and their versions. Estimates are voided, never deleted.
-- ---------------------------------------------------------------------------
CREATE TABLE estimates (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  number         integer     GENERATED ALWAYS AS IDENTITY (START WITH 1001) UNIQUE,
  opportunity_id uuid        NOT NULL REFERENCES opportunities (id) ON DELETE RESTRICT,
  customer_id    uuid        NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
  title          text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  voided_at      timestamptz,
  void_reason    text        CHECK (length(void_reason) <= 500),
  voided_by      uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_by     uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT estimates_void_reason CHECK ((voided_at IS NULL) = (void_reason IS NULL))
);
CREATE INDEX estimates_opportunity_idx ON estimates (opportunity_id);
CREATE INDEX estimates_customer_idx ON estimates (customer_id);

CREATE TABLE estimate_versions (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  estimate_id    uuid        NOT NULL REFERENCES estimates (id) ON DELETE RESTRICT,
  version        integer     NOT NULL CHECK (version >= 1),
  status         text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'superseded', 'accepted', 'declined')),
  -- Content: editable while draft, frozen once issued.
  title          text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  introduction   text        CHECK (length(introduction) <= 4000),
  terms          text        CHECK (length(terms) <= 20000),
  property_id    uuid        REFERENCES properties (id) ON DELETE RESTRICT,
  valid_until    date,
  tax_rate_bp    integer     NOT NULL DEFAULT 0 CHECK (tax_rate_bp BETWEEN 0 AND 2500),
  discount_kind  text        NOT NULL DEFAULT 'none' CHECK (discount_kind IN ('none', 'percent', 'amount')),
  discount_value bigint      NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  discount_label text        CHECK (length(discount_label) <= 80),
  -- Set when issued: the proposed configuration's totals and a snapshot of
  -- the client, property and business details printed on the proposal.
  subtotal_cents bigint,
  discount_cents bigint,
  tax_cents      bigint,
  total_cents    bigint,
  snapshot       jsonb,
  issued_at      timestamptz,
  issued_by      uuid        REFERENCES users (id) ON DELETE RESTRICT,
  superseded_at  timestamptz,
  declined_at    timestamptz,
  decline_reason text        CHECK (length(decline_reason) <= 1000),
  declined_by    uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_by     uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (estimate_id, version),
  CONSTRAINT estimate_versions_percent CHECK (discount_kind <> 'percent' OR discount_value <= 10000),
  CONSTRAINT estimate_versions_issued CHECK (
    (status = 'draft') = (issued_at IS NULL)
    AND (status = 'draft' OR (total_cents IS NOT NULL AND subtotal_cents IS NOT NULL AND snapshot IS NOT NULL AND valid_until IS NOT NULL))
  ),
  CONSTRAINT estimate_versions_declined CHECK ((status = 'declined') = (declined_at IS NOT NULL)),
  CONSTRAINT estimate_versions_superseded CHECK ((status = 'superseded') = (superseded_at IS NOT NULL))
);
-- At most one draft and one accepted version per estimate.
CREATE UNIQUE INDEX estimate_versions_one_draft ON estimate_versions (estimate_id) WHERE status = 'draft';
CREATE UNIQUE INDEX estimate_versions_one_accepted ON estimate_versions (estimate_id) WHERE status = 'accepted';

CREATE TABLE estimate_sections (
  id          uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id  uuid    NOT NULL REFERENCES estimate_versions (id) ON DELETE CASCADE,
  position    integer NOT NULL,
  kind        text    NOT NULL CHECK (kind IN ('included', 'optional', 'choice')),
  title       text    NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  description text    CHECK (length(description) <= 4000),
  UNIQUE (version_id, position)
);

CREATE TABLE estimate_items (
  id               uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id       uuid          NOT NULL REFERENCES estimate_versions (id) ON DELETE CASCADE,
  section_id       uuid          NOT NULL REFERENCES estimate_sections (id) ON DELETE CASCADE,
  position         integer       NOT NULL,
  kind             text          NOT NULL CHECK (kind IN ('service', 'labor', 'material', 'custom')),
  catalog_item_id  uuid          REFERENCES catalog_items (id) ON DELETE RESTRICT,
  name             text          NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 140),
  description      text          CHECK (length(description) <= 2000),
  quantity         numeric(12,3) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  unit             text          NOT NULL CHECK (length(btrim(unit)) BETWEEN 1 AND 20),
  unit_price_cents bigint        NOT NULL CHECK (unit_price_cents BETWEEN 0 AND 10000000000),
  taxable          boolean       NOT NULL DEFAULT false,
  -- Included lines: always true. Optional upgrades: proposed or not.
  -- Choose-one sections: the proposed alternative (exactly one).
  selected         boolean       NOT NULL DEFAULT true,
  UNIQUE (section_id, position),
  -- A custom line has no catalogue source; other lines may or may not.
  CONSTRAINT estimate_items_custom CHECK (kind <> 'custom' OR catalog_item_id IS NULL)
);
CREATE INDEX estimate_items_version_idx ON estimate_items (version_id);

CREATE TABLE estimate_payments (
  id           uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id   uuid    NOT NULL REFERENCES estimate_versions (id) ON DELETE CASCADE,
  position     integer NOT NULL,
  kind         text    NOT NULL CHECK (kind IN ('deposit', 'progress', 'final')),
  label        text    NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 80),
  due          text    CHECK (length(due) <= 120),
  percent_bp   integer CHECK (percent_bp BETWEEN 1 AND 10000),
  amount_cents bigint  CHECK (amount_cents >= 0),
  UNIQUE (version_id, position),
  -- The final payment is the balance; every other payment is a percentage or an amount.
  CONSTRAINT estimate_payments_basis CHECK (
    CASE WHEN kind = 'final' THEN percent_bp IS NULL AND amount_cents IS NULL
         ELSE (percent_bp IS NULL) <> (amount_cents IS NULL) END
  )
);

-- ---------------------------------------------------------------------------
-- Acceptances and the event trail (both append-only).
-- ---------------------------------------------------------------------------
CREATE TABLE estimate_acceptances (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  version_id        uuid        NOT NULL UNIQUE REFERENCES estimate_versions (id) ON DELETE RESTRICT,
  accepted_at       timestamptz NOT NULL,
  signer_name       text        NOT NULL CHECK (length(btrim(signer_name)) BETWEEN 1 AND 120),
  signer_email      text        CHECK (length(signer_email) <= 254),
  method            text        NOT NULL CHECK (method IN ('signed_proposal', 'email', 'in_person', 'phone', 'other')),
  selected_item_ids uuid[]      NOT NULL,
  subtotal_cents    bigint      NOT NULL,
  discount_cents    bigint      NOT NULL,
  tax_cents         bigint      NOT NULL,
  total_cents       bigint      NOT NULL,
  payments          jsonb       NOT NULL,
  accepted_after_expiry boolean NOT NULL DEFAULT false,
  note              text        CHECK (length(note) <= 2000),
  recorded_by       uuid        NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
  recorded_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE estimate_events (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  estimate_id   uuid        NOT NULL REFERENCES estimates (id) ON DELETE RESTRICT,
  version       integer,
  kind          text        NOT NULL CHECK (kind IN ('created', 'draft_saved', 'issued', 'revised', 'accepted', 'declined', 'draft_discarded', 'voided', 'pdf_generated')),
  actor_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  ip            inet,
  user_agent    text        CHECK (length(user_agent) <= 300),
  details       jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX estimate_events_estimate_idx ON estimate_events (estimate_id, id DESC);

CREATE TRIGGER estimate_acceptances_no_update BEFORE UPDATE OR DELETE ON estimate_acceptances
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();
CREATE TRIGGER estimate_events_no_update BEFORE UPDATE OR DELETE ON estimate_events
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();

-- ---------------------------------------------------------------------------
-- Immutability: once a version leaves draft, its content and totals are
-- frozen and only its status may move along the lifecycle
-- (issued -> superseded | accepted | declined). Only drafts can be deleted.
-- ---------------------------------------------------------------------------
CREATE FUNCTION estimate_version_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'estimate version % is % and cannot be deleted', OLD.version, OLD.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.status = 'draft' THEN
    IF NEW.status NOT IN ('draft', 'issued') THEN
      RAISE EXCEPTION 'a draft estimate version can only be issued' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.estimate_id, NEW.version, NEW.title, NEW.introduction, NEW.terms, NEW.property_id, NEW.valid_until,
      NEW.tax_rate_bp, NEW.discount_kind, NEW.discount_value, NEW.discount_label,
      NEW.subtotal_cents, NEW.discount_cents, NEW.tax_cents, NEW.total_cents, NEW.snapshot,
      NEW.issued_at, NEW.issued_by, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.estimate_id, OLD.version, OLD.title, OLD.introduction, OLD.terms, OLD.property_id, OLD.valid_until,
      OLD.tax_rate_bp, OLD.discount_kind, OLD.discount_value, OLD.discount_label,
      OLD.subtotal_cents, OLD.discount_cents, OLD.tax_cents, OLD.total_cents, OLD.snapshot,
      OLD.issued_at, OLD.issued_by, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'estimate version % was issued and cannot be changed; revise the estimate instead', OLD.version
      USING ERRCODE = 'check_violation';
  END IF;

  IF NEW.status <> OLD.status AND NOT (OLD.status = 'issued' AND NEW.status IN ('superseded', 'accepted', 'declined')) THEN
    RAISE EXCEPTION 'estimate version % cannot go from % to %', OLD.version, OLD.status, NEW.status USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER estimate_versions_guard BEFORE UPDATE OR DELETE ON estimate_versions
  FOR EACH ROW EXECUTE FUNCTION estimate_version_guard();

-- Sections, lines and payments belong to their version: only a draft's can change.
-- (While a draft is deleted its children cascade; the version row is then
-- already gone, which counts as allowed.)
CREATE FUNCTION estimate_content_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  v_status text;
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    SELECT status INTO v_status FROM estimate_versions WHERE id = OLD.version_id;
    IF v_status IS NOT NULL AND v_status <> 'draft' THEN
      RAISE EXCEPTION '% of an issued estimate version cannot be changed', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    SELECT status INTO v_status FROM estimate_versions WHERE id = NEW.version_id;
    IF v_status IS DISTINCT FROM 'draft' THEN
      RAISE EXCEPTION '% can only be added to a draft estimate version', TG_TABLE_NAME USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  RETURN OLD;
END;
$$;

CREATE TRIGGER estimate_sections_guard BEFORE INSERT OR UPDATE OR DELETE ON estimate_sections
  FOR EACH ROW EXECUTE FUNCTION estimate_content_guard();
CREATE TRIGGER estimate_items_guard BEFORE INSERT OR UPDATE OR DELETE ON estimate_items
  FOR EACH ROW EXECUTE FUNCTION estimate_content_guard();
CREATE TRIGGER estimate_payments_guard BEFORE INSERT OR UPDATE OR DELETE ON estimate_payments
  FOR EACH ROW EXECUTE FUNCTION estimate_content_guard();

-- ---------------------------------------------------------------------------
-- Opportunity timeline: estimate events appear there (and so in the
-- customer's combined history).
-- ---------------------------------------------------------------------------
ALTER TABLE opportunity_activities DROP CONSTRAINT opportunity_activities_kind_check;
ALTER TABLE opportunity_activities ADD CONSTRAINT opportunity_activities_kind_check
  CHECK (kind IN ('created', 'note', 'call', 'email', 'meeting', 'stage_changed', 'updated', 'assigned', 'won', 'lost', 'reopened',
                  'estimate_issued', 'estimate_accepted', 'estimate_declined'));
