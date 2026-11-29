-- 0004_customers.sql
-- Purpose: customers, their properties and a customer timeline, and links
-- from leads to customers (Milestone 4). Design: docs/CUSTOMERS.md.
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

-- ---------------------------------------------------------------------------
-- Customers. Never deleted (archived instead); `number` is the human
-- reference shown as C-1001 on estimates and invoices.
-- ---------------------------------------------------------------------------
CREATE TABLE customers (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  number            integer     GENERATED ALWAYS AS IDENTITY (START WITH 1001) UNIQUE,
  kind              text        NOT NULL DEFAULT 'individual' CHECK (kind IN ('individual', 'business')),
  name              text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  company_name      text        CHECK (length(company_name) <= 120),
  email             text        CHECK (email = lower(email) AND length(email) <= 254),
  phone             text        CHECK (length(phone) <= 40),
  phone_digits      text        GENERATED ALWAYS AS (regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g')) STORED,
  secondary_phone   text        CHECK (length(secondary_phone) <= 40),
  preferred_contact text        CHECK (preferred_contact IN ('phone', 'text', 'email')),
  billing_address   text        CHECK (length(billing_address) <= 400),
  status            text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  owner_user_id     uuid        REFERENCES users (id) ON DELETE RESTRICT,
  source_id         uuid        REFERENCES lead_sources (id) ON DELETE RESTRICT,
  created_by        uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT customers_contact_required CHECK (coalesce(btrim(email), '') <> '' OR coalesce(btrim(phone), '') <> '')
);
CREATE INDEX customers_email_idx ON customers (email) WHERE email IS NOT NULL;
CREATE INDEX customers_phone_digits_idx ON customers (phone_digits) WHERE phone_digits <> '';
CREATE INDEX customers_name_idx ON customers (lower(name));

-- ---------------------------------------------------------------------------
-- Properties: addresses where work happens.
-- ---------------------------------------------------------------------------
CREATE TABLE properties (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid        NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
  label             text        CHECK (length(label) <= 80),
  address_line1     text        NOT NULL CHECK (length(btrim(address_line1)) BETWEEN 1 AND 200),
  address_line2     text        CHECK (length(address_line2) <= 200),
  city              text        NOT NULL CHECK (length(btrim(city)) BETWEEN 1 AND 100),
  state             text        NOT NULL DEFAULT 'FL' CHECK (state ~ '^[A-Z]{2}$'),
  postal_code       text        CHECK (postal_code ~ '^[0-9]{5}(-[0-9]{4})?$'),
  access_notes      text        CHECK (length(access_notes) <= 2000),
  maintenance_plan  text        NOT NULL DEFAULT 'none' CHECK (maintenance_plan IN ('none', 'quarterly', 'semiannual', 'annual')),
  maintenance_since date,
  is_primary        boolean     NOT NULL DEFAULT false,
  archived          boolean     NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT properties_primary_not_archived CHECK (NOT (is_primary AND archived))
);
CREATE INDEX properties_customer_idx ON properties (customer_id);
-- At most one primary property per customer.
CREATE UNIQUE INDEX properties_one_primary ON properties (customer_id) WHERE is_primary;
CREATE INDEX properties_plan_idx ON properties (maintenance_plan) WHERE maintenance_plan <> 'none' AND NOT archived;

-- ---------------------------------------------------------------------------
-- Customer timeline (append-only, like lead_activities).
-- ---------------------------------------------------------------------------
CREATE TABLE customer_activities (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id    uuid        NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  author_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  kind           text        NOT NULL CHECK (kind IN ('created', 'note', 'call', 'email', 'meeting', 'updated', 'lead_linked', 'property_added', 'property_updated')),
  body           text        CHECK (length(body) <= 4000),
  details        jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX customer_activities_customer_idx ON customer_activities (customer_id, occurred_at DESC, id DESC);

CREATE TRIGGER customer_activities_no_update
  BEFORE UPDATE ON customer_activities
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();

-- ---------------------------------------------------------------------------
-- Leads link to the customer (and optionally the property) they became.
-- ---------------------------------------------------------------------------
ALTER TABLE leads
  ADD COLUMN customer_id uuid REFERENCES customers (id) ON DELETE RESTRICT,
  ADD COLUMN property_id uuid REFERENCES properties (id) ON DELETE RESTRICT;
CREATE INDEX leads_customer_idx ON leads (customer_id) WHERE customer_id IS NOT NULL;

ALTER TABLE lead_activities DROP CONSTRAINT lead_activities_kind_check;
ALTER TABLE lead_activities ADD CONSTRAINT lead_activities_kind_check
  CHECK (kind IN ('created', 'note', 'call', 'email', 'meeting', 'status_changed', 'assigned', 'updated', 'converted'));
