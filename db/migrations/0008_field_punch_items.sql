-- 0008_field_punch_items.sql
-- Purpose: field crew may submit punch-list items on their projects; a
-- project manager approves (or rejects) them and decides their resolution.
-- A submitted item waits in the new status 'submitted'. Decision recorded in
-- docs/DECISIONS.md (2026-11-30).
--
-- Runs once, inside a transaction. Do not add BEGIN or COMMIT.
-- Never edit this file after it has been applied anywhere; add a new migration.
-- Record the change in db/SCHEMA_CHANGELOG.md in the same commit.

ALTER TABLE project_tasks DROP CONSTRAINT project_tasks_status_check;
ALTER TABLE project_tasks ADD CONSTRAINT project_tasks_status_check
  CHECK (status IN ('submitted', 'open', 'in_progress', 'done', 'cancelled'));

-- Only punch items can be submitted for approval.
ALTER TABLE project_tasks ADD CONSTRAINT project_tasks_submitted_punch
  CHECK (status <> 'submitted' OR kind = 'punch');

DROP INDEX project_tasks_assignee_idx;
CREATE INDEX project_tasks_assignee_idx ON project_tasks (assignee_user_id) WHERE status IN ('submitted', 'open', 'in_progress');
