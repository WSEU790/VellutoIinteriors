-- 0005_pipeline.sql
-- Purpose: the sales pipeline: configurable stages, opportunities and an
-- opportunity timeline (Milestone 5). Design: docs/PIPELINE.md.
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

-- ---------------------------------------------------------------------------
-- Stages: configurable steps of the sales process. Deactivated, never
-- deleted, so closed opportunities keep the stage they reached.
-- ---------------------------------------------------------------------------
CREATE TABLE pipeline_stages (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  position    integer     NOT NULL,
  probability integer     NOT NULL CHECK (probability BETWEEN 0 AND 100),
  active      boolean     NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
-- Two active stages can't share a name.
CREATE UNIQUE INDEX pipeline_stages_active_name ON pipeline_stages (lower(btrim(name))) WHERE active;

INSERT INTO pipeline_stages (name, position, probability) VALUES
  ('Qualified',        10, 10),
  ('Consultation',     20, 25),
  ('Design & measure', 30, 40),
  ('Estimate sent',    40, 60),
  ('Negotiation',      50, 80);

-- ---------------------------------------------------------------------------
-- Opportunities: jobs being sold. Open, won or lost; the stage is kept when
-- an opportunity closes. One opportunity per lead at most.
-- ---------------------------------------------------------------------------
CREATE TABLE opportunities (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id       uuid        NOT NULL REFERENCES customers (id) ON DELETE RESTRICT,
  property_id       uuid        REFERENCES properties (id) ON DELETE RESTRICT,
  lead_id           uuid        UNIQUE REFERENCES leads (id) ON DELETE RESTRICT,
  title             text        NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 140),
  service           text        CHECK (length(service) <= 120),
  stage_id          uuid        NOT NULL REFERENCES pipeline_stages (id) ON DELETE RESTRICT,
  status            text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'won', 'lost')),
  value_cents       bigint      CHECK (value_cents BETWEEN 0 AND 100000000000),
  expected_close_on date,
  owner_user_id     uuid        REFERENCES users (id) ON DELETE RESTRICT,
  source_id         uuid        REFERENCES lead_sources (id) ON DELETE RESTRICT,
  lost_reason       text        CHECK (lost_reason IN ('price', 'timing', 'competitor', 'out_of_area', 'no_response', 'not_a_fit', 'other')),
  outcome_note      text        CHECK (length(outcome_note) <= 2000),
  closed_at         timestamptz,
  created_by        uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT opportunities_lost_reason CHECK ((status = 'lost') = (lost_reason IS NOT NULL)),
  CONSTRAINT opportunities_closed_at CHECK ((status = 'open') = (closed_at IS NULL))
);
CREATE INDEX opportunities_customer_idx ON opportunities (customer_id);
CREATE INDEX opportunities_open_stage_idx ON opportunities (stage_id, expected_close_on) WHERE status = 'open';
CREATE INDEX opportunities_owner_idx ON opportunities (owner_user_id) WHERE status = 'open';
CREATE INDEX opportunities_closed_idx ON opportunities (closed_at) WHERE status <> 'open';

-- ---------------------------------------------------------------------------
-- Opportunity timeline (append-only, like the lead and customer timelines).
-- ---------------------------------------------------------------------------
CREATE TABLE opportunity_activities (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  opportunity_id uuid        NOT NULL REFERENCES opportunities (id) ON DELETE RESTRICT,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  author_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  kind           text        NOT NULL CHECK (kind IN ('created', 'note', 'call', 'email', 'meeting', 'stage_changed', 'updated', 'assigned', 'won', 'lost', 'reopened')),
  body           text        CHECK (length(body) <= 4000),
  details        jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX opportunity_activities_opportunity_idx ON opportunity_activities (opportunity_id, occurred_at DESC, id DESC);

CREATE TRIGGER opportunity_activities_no_update
  BEFORE UPDATE ON opportunity_activities
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();
