# Database schema changelog

Every change to the PostgreSQL schema is recorded here, newest first, in the same commit as its migration file. The migration files in [`migrations/`](migrations/) are the source of truth. This log explains *why* each change was made and anything operators need to know.

## How to make a schema change

1. Create the file: `npm run db:new -- describe_the_change` (for example `create_customers`). This writes `db/migrations/NNNN_describe_the_change.sql`.
2. Write the SQL. Each file runs **once**, inside a transaction. Don't add `BEGIN` or `COMMIT`.
   - For `CREATE INDEX CONCURRENTLY` on a large table, put `-- migrate:no-transaction` on its own line at the top. Such a file must contain exactly one statement.
3. Apply it locally with `npm run db:migrate`, then check with `npm run db:status`.
4. Add an entry below: what changed, why, and any data or deployment impact.
5. Commit the migration and this file together.

Rules:

- **Never edit or delete a migration that has been applied anywhere**, including a teammate's machine or the server. The runner refuses to start if an applied file's checksum changes. Correct mistakes with a new migration.
- **Forward-only.** There are no "down" migrations. In production, roll back by restoring the backup that the deploy script takes automatically before migrating (see [docs/DEPLOYMENT.md](../docs/DEPLOYMENT.md#backups)).
- New tables follow the conventions in [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md#data-access): `uuid` keys, `timestamptz` audit columns, money as `bigint` cents, `CHECK`-constrained statuses and explicit foreign-key actions.
- Changes that rewrite or lock large tables should state their expected duration and locking in the entry.

---

## 0002_identity_access (Milestone 2, 2026-11-29)

**What:** four new tables, all added; nothing existing is changed.

| Table | Contents |
| --- | --- |
| `users` | Staff accounts: email unique and stored lower-case, role, status `invited`/`active`/`disabled`, password hash, lockout counters |
| `sessions` | Sign-in sessions, keyed by the SHA-256 of the cookie token |
| `user_tokens` | Single-use invite and password-reset tokens, stored hashed |
| `audit_events` | Append-only audit trail. Triggers reject `UPDATE`, `DELETE` and `TRUNCATE` |

Also adds the trigger function `audit_events_reject_change()`.

**Why:** staff sign-in, roles and permissions, and an audit trail. Design: [docs/IDENTITY_ACCESS.md](../docs/IDENTITY_ACCESS.md).

**Constraints worth knowing:**

- `users` rows can't be deleted once they are referenced by audit events, tokens or other users (`ON DELETE RESTRICT`). Disable accounts instead.
- An `active` user must have a password hash (`users_active_requires_password`).
- Audit `action` values must look like `area.verb` (for example `user.created`).
- To correct the audit trail, append a new event. Rows can't be edited, and that's deliberate.

**Impact:** new empty tables only. No locks on existing data. Fast on any database.

---

## 0001_baseline_leads (Milestone 1, 2026-11-29)

**What:** creates the `leads` table and its four indexes (`created_at`, `status`, `lower(email)`, and a partial index on `next_follow_up_at`). The `schema_migrations` tracking table is created by the migration runner itself.

**Why:** brings the existing website lead schema, previously applied by hand from `db/schema.sql`, under migration control. `db/schema.sql` has been removed. This migration replaces it.

**Impact:**

- *New databases:* identical schema to the old `db/schema.sql`.
- *Existing databases* (any server set up by the earlier `deploy/setup-vps.sh`): every statement is `IF NOT EXISTS`, so the migration finds the objects already present, changes nothing, keeps all lead data, and is recorded as applied. This was verified by an automated test that loads the old schema with a lead row and then migrates.
- No locking or rewrite of existing data.
