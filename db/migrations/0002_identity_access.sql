-- 0002_identity_access.sql
-- Purpose: staff accounts, sessions, single-use setup/reset tokens and the
-- append-only audit log (Milestone 2). Design: docs/IDENTITY_ACCESS.md.
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

-- Staff accounts. Never deleted (only disabled), so history stays intact.
CREATE TABLE users (
  id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  email               text        NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254),
  full_name           text        NOT NULL CHECK (length(full_name) BETWEEN 1 AND 120),
  role                text        NOT NULL CHECK (role IN ('owner', 'admin', 'sales', 'project_manager', 'field', 'bookkeeper')),
  status              text        NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  password_hash       text,
  failed_login_count  integer     NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until        timestamptz,
  last_login_at       timestamptz,
  password_changed_at timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid        REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT users_active_requires_password CHECK (status <> 'active' OR password_hash IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_key ON users (email);
CREATE INDEX users_role_status_idx ON users (role, status);

-- Sign-in sessions. `id` is the SHA-256 (hex) of the cookie token; the token
-- itself is never stored.
CREATE TABLE sessions (
  id                  text        PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  user_id             uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  idle_expires_at     timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  ip                  inet,
  user_agent          text
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);
CREATE INDEX sessions_idle_expires_at_idx ON sessions (idle_expires_at);

-- Single-use invite and password-reset tokens (SHA-256 hex of the secret).
CREATE TABLE user_tokens (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  purpose     text        NOT NULL CHECK (purpose IN ('invite', 'password_reset')),
  token_hash  text        NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid        REFERENCES users (id) ON DELETE RESTRICT
);
CREATE INDEX user_tokens_user_id_idx ON user_tokens (user_id);

-- Append-only audit trail. actor_email is a snapshot so the record stays
-- meaningful if the user's email later changes.
CREATE TABLE audit_events (
  id            bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  actor_user_id uuid        REFERENCES users (id) ON DELETE RESTRICT,
  actor_email   text,
  action        text        NOT NULL CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$'),
  target_type   text,
  target_id     text,
  ip            inet,
  user_agent    text,
  details       jsonb       NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX audit_events_target_idx ON audit_events (target_type, target_id);
CREATE INDEX audit_events_actor_idx ON audit_events (actor_user_id);

CREATE FUNCTION audit_events_reject_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_events is append-only (% rejected)', TG_OP;
END;
$$;

CREATE TRIGGER audit_events_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION audit_events_reject_change();

CREATE TRIGGER audit_events_no_truncate
  BEFORE TRUNCATE ON audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION audit_events_reject_change();
