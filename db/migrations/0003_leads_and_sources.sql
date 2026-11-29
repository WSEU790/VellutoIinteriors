-- 0003_leads_and_sources.sql
-- Purpose: lead management and lead sources (Milestone 3): sources,
-- campaigns, an activity timeline per lead, assignment and attribution.
-- Design: docs/LEADS.md.
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

-- Generic guard for append-only tables (UPDATE is rejected; rows can only be added).
CREATE FUNCTION reject_row_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP;
END;
$$;

-- ---------------------------------------------------------------------------
-- Lead sources: the channels leads come from.
-- ---------------------------------------------------------------------------
CREATE TABLE lead_sources (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  key         text        NOT NULL UNIQUE CHECK (key ~ '^[a-z0-9]+(_[a-z0-9]+)*$' AND length(key) <= 40),
  name        text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  active      boolean     NOT NULL DEFAULT true,
  sort_order  integer     NOT NULL DEFAULT 100,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  -- The website form depends on this source.
  CONSTRAINT lead_sources_website_active CHECK (key <> 'website' OR active)
);

INSERT INTO lead_sources (key, name, sort_order) VALUES
  ('website',         'Website',                 10),
  ('referral',        'Referral',                20),
  ('repeat_client',   'Repeat client',           30),
  ('google_search',   'Google Search',           40),
  ('google_business', 'Google Business Profile', 50),
  ('instagram',       'Instagram',               60),
  ('facebook',        'Facebook',                70),
  ('houzz',           'Houzz',                   80),
  ('nextdoor',        'Nextdoor',                90),
  ('showroom',        'Showroom / walk-in',     100),
  ('home_show',       'Home show / event',      110),
  ('yard_sign',       'Yard sign',              120),
  ('other',           'Other',                  200);

-- ---------------------------------------------------------------------------
-- Campaigns: specific marketing efforts within a source, with spend.
-- `code` is what goes in utm_campaign.
-- ---------------------------------------------------------------------------
CREATE TABLE campaigns (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id   uuid        NOT NULL REFERENCES lead_sources (id) ON DELETE RESTRICT,
  name        text        NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  code        text        NOT NULL UNIQUE CHECK (code ~ '^[a-z0-9]+([_-][a-z0-9]+)*$' AND length(code) <= 60),
  starts_on   date,
  ends_on     date,
  spend_cents bigint      NOT NULL DEFAULT 0 CHECK (spend_cents >= 0),
  notes       text        CHECK (length(notes) <= 2000),
  active      boolean     NOT NULL DEFAULT true,
  created_by  uuid        REFERENCES users (id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaigns_date_order CHECK (starts_on IS NULL OR ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX campaigns_source_idx ON campaigns (source_id);

-- ---------------------------------------------------------------------------
-- Leads: assignment, attribution, money in cents, optional details for
-- staff-entered leads.
-- ---------------------------------------------------------------------------
ALTER TABLE leads
  ADD COLUMN source_id             uuid   REFERENCES lead_sources (id) ON DELETE RESTRICT,
  ADD COLUMN campaign_id           uuid   REFERENCES campaigns (id) ON DELETE RESTRICT,
  ADD COLUMN owner_user_id         uuid   REFERENCES users (id) ON DELETE RESTRICT,
  ADD COLUMN created_by            uuid   REFERENCES users (id) ON DELETE RESTRICT,
  ADD COLUMN lost_reason           text   CHECK (lost_reason IN ('price', 'timing', 'competitor', 'out_of_area', 'no_response', 'not_a_fit', 'other')),
  ADD COLUMN attribution           jsonb  NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN estimated_value_cents bigint CHECK (estimated_value_cents >= 0),
  ADD COLUMN phone_digits          text   GENERATED ALWAYS AS (regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g')) STORED;

-- Existing leads: source text -> source row (everything so far came from the website).
UPDATE leads l
   SET source_id = coalesce(
         (SELECT s.id FROM lead_sources s WHERE s.key = lower(l.source)),
         (SELECT s.id FROM lead_sources s WHERE s.key = 'website'));

-- Existing estimates: dollars (numeric) -> whole cents.
UPDATE leads SET estimated_value_cents = round(estimate_amount * 100)::bigint WHERE estimate_amount IS NOT NULL;

-- Existing lost leads predate the reason requirement.
UPDATE leads SET lost_reason = 'other' WHERE status = 'lost';

ALTER TABLE leads
  ALTER COLUMN source_id SET NOT NULL,
  ALTER COLUMN email DROP NOT NULL,
  ALTER COLUMN phone DROP NOT NULL,
  ALTER COLUMN location DROP NOT NULL,
  ALTER COLUMN renovation_type DROP NOT NULL,
  ALTER COLUMN budget DROP NOT NULL,
  ALTER COLUMN timeline DROP NOT NULL,
  ALTER COLUMN description DROP NOT NULL,
  ALTER COLUMN consent_at DROP NOT NULL,
  ADD CONSTRAINT leads_contact_required CHECK (coalesce(btrim(email), '') <> '' OR coalesce(btrim(phone), '') <> ''),
  ADD CONSTRAINT leads_name_present CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  ADD CONSTRAINT leads_lost_needs_reason CHECK (status <> 'lost' OR lost_reason IS NOT NULL);

CREATE INDEX leads_owner_open_idx ON leads (owner_user_id)
  WHERE status IN ('new', 'contacted', 'consultation_scheduled', 'estimate_sent');
CREATE INDEX leads_source_idx ON leads (source_id);
CREATE INDEX leads_campaign_idx ON leads (campaign_id) WHERE campaign_id IS NOT NULL;
CREATE INDEX leads_phone_digits_idx ON leads (phone_digits) WHERE phone_digits <> '';

-- ---------------------------------------------------------------------------
-- Lead activity timeline (append-only).
-- ---------------------------------------------------------------------------
CREATE TABLE lead_activities (
  id             bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  lead_id        uuid        NOT NULL REFERENCES leads (id) ON DELETE CASCADE,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  author_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  kind           text        NOT NULL CHECK (kind IN ('created', 'note', 'call', 'email', 'meeting', 'status_changed', 'assigned', 'updated')),
  body           text        CHECK (length(body) <= 4000),
  details        jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX lead_activities_lead_idx ON lead_activities (lead_id, occurred_at DESC, id DESC);

CREATE TRIGGER lead_activities_no_update
  BEFORE UPDATE ON lead_activities
  FOR EACH ROW EXECUTE FUNCTION reject_row_update();

-- Every existing lead gets its "created" entry, then its notes move over
-- with their original timestamps.
INSERT INTO lead_activities (lead_id, occurred_at, kind, details)
  SELECT id, created_at, 'created', jsonb_build_object('via', 'website')
    FROM leads ORDER BY created_at;

INSERT INTO lead_activities (lead_id, occurred_at, kind, body)
  SELECT l.id, coalesce((n ->> 'at')::timestamptz, l.created_at), 'note', left(n ->> 'text', 4000)
    FROM leads l
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(l.notes) = 'array' THEN l.notes ELSE '[]'::jsonb END) AS n
   WHERE coalesce(btrim(n ->> 'text'), '') <> ''
   ORDER BY 2;

ALTER TABLE leads
  DROP COLUMN source,
  DROP COLUMN estimate_amount,
  DROP COLUMN notes;
