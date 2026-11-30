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

## 0010_invoice_total_check (Milestone 8, 2026-11-30)

**What:** `invoices_total` now applies only to issued invoices (`status <> 'issued' OR total_cents >= 0`). It was `status = 'draft' OR total_cents >= 0`.

**Why:** a draft whose lines were all credits (which can't be issued) couldn't be voided, because voiding changed its status away from draft. Found by the invoice integration tests before release.

**Impact:** one constraint dropped and recreated on `invoices`; no data changes.

---

## 0009_invoices (Milestone 8, 2026-11-30)

**What:**

- **`document_counters`:** the next invoice and receipt number, taken under a row lock when a document is issued, so numbers are sequential with no gaps.
- **`billing_settings`:** one row: default payment terms in days (empty means due on receipt), invoice notes and statement notes. All start empty.
- **`invoices`:**
  - project and customer (the project's), kind (`deposit`, `progress`, `final`, `change_order`), status `draft` → `issued`, or `void` from either
  - number (set at issue), issue and due dates, notes, total, and snapshots of the bill-to and business details taken at issue
  - never deleted: a draft that isn't needed is voided and keeps no number
- **`invoice_lines`:** each bills one billing-schedule item (`project_payment_items`), at most its amount and with the same sign. Credits are negative lines.
- **`payment_allocations`:** parts of recorded payments (`project_payments`) applied to issued invoices; void-only.
- **`payment_receipts`:** one receipt number per payment, append-only. **Existing payments are numbered** in the order they were recorded (from 1001).
- **`invoice_events`:** append-only trail with actor, IP address and browser.
- **Triggers:**
  - `invoice_customer_check()`: an invoice belongs to its project's customer.
  - `invoice_guard()`: issued invoices are frozen apart from voiding; only the lifecycle's status moves; issuing checks that the total equals the lines and that no billing item is invoiced beyond its amount; voiding needs the invoice's payments removed first; nothing is deleted.
  - `invoice_line_guard()`: lines change only on drafts, and only bill the invoice's own project.
  - `payment_allocation_check()`: allocations go to issued invoices of the payment's project, never beyond the payment's amount or the invoice's total; it locks both rows.
  - `payment_void_allocations_check()` on `project_payments`: a payment is voided only after its allocations are removed.
  - `void_only()` (from 0007) guards allocations; `reject_row_update()` (from 0003) guards receipts and invoice events.
- **`project_events.kind`:** adds `invoice_issued`, `invoice_voided`, `allocation_added`, `allocation_voided` (constraint dropped and recreated).

**Why:** invoices, receipts and statements that reconcile with the billing schedule and recorded payments without duplicating them. Design: [docs/INVOICES.md](../docs/INVOICES.md).

**Impact:**

- New tables and triggers; one check constraint widened, and one trigger added to `project_payments`.
- No existing rows change. Receipt numbers for existing payments are new rows in `payment_receipts`.

---

## 0008_field_punch_items (after the Milestone 7 review, 2026-11-30)

**What:**

- `project_tasks.status` gains `submitted`: a punch item that field crew submitted and a project manager hasn't approved yet (constraint dropped and recreated).
- New check `project_tasks_submitted_punch`: only punch items can be `submitted`.
- `project_tasks_assignee_idx` is rebuilt to include submitted items.

**Why:** business decision 4 ([DECISIONS.md](../docs/DECISIONS.md#projects)): field crew may submit punch-list items; project managers keep approval and resolution authority.

**Impact:** a constraint change and one index rebuild on `project_tasks`, which is small. No existing data changes.

---

## 0007_projects (Milestone 7, 2026-11-30)

**What:**

- **`vendors`:** suppliers and subcontractors with contact details; the name is unique among active vendors; deactivated, never deleted.
- **`projects`:**
  - number from 1001 (`P-1001`); customer, opportunity, estimate, accepted version (all required) and property
  - status `planning` / `scheduled` / `in_progress` / `on_hold` / `punch_list` / `completed` / `cancelled`; project manager, start and target dates
  - the **original contract**, frozen: accepted total, tax, and revenue before tax
  - completion sign-off (signer and date) and cancellation reason
  - `duplicate_reason` and `duplicate_authorized_by` mark an explicitly authorized extra project. The partial unique index `projects_one_per_estimate` allows only one project per estimate without them.
- **`project_members`:** personnel assigned to a project, with a role.
- **`project_scope_items`:** append-only copies of the accepted lines, then of approved change-order lines.
- **`project_milestones`, `project_tasks`:** phases, and tasks and punch items (`kind`) with assignee, location and status.
- **`project_schedule_entries`, `project_schedule_assignees`:** installation visits (at most 14 days long) and the crew on each.
- **`project_materials`:** procurement items with vendor, PO number, status and expected cost.
- **`project_budgets`, `project_costs`:** a budget per cost category, and the actual-cost ledger. Negative costs are vendor credits.
- **`change_orders`, `change_order_lines`, `change_order_approvals`:**
  - numbered per project (`CO-1`); lines may be negative (credits); tax rate, schedule impact and billing
  - `draft` → `sent` → `approved` / `rejected`, or `void` from draft or sent
  - approvals and rejections are append-only records: signer and method, or a reason
- **`project_payment_items`, `project_payments`:** the billing schedule (copied from the acceptance, plus one item per approved change order) and payments received.
- **`project_updates`, `project_references`:** append-only progress feed and links to photos and documents.
- **`project_events`:** append-only trail with actor, IP address and browser.
- **Functions and triggers:**
  - `project_source_check()`: a project must come from an accepted version of its estimate, belong to that estimate's customer and opportunity, and carry exactly the accepted total and tax.
  - `freeze_except(columns…)`: a row may change only in the listed columns and is never deleted. It guards `projects` (links, contract and creation details are frozen) and `project_payment_items` (only the due date and milestone can change).
  - `void_only()`: payments and costs are never deleted or edited; they can be voided once, with a reason.
  - `change_order_guard()` and `change_order_line_guard()`: content is frozen once sent, and status moves only forward. Change orders are never deleted.
  - `reject_row_update()` (from 0003) guards scope items, approvals, updates, references and events.
- **`opportunity_activities.kind`:** adds `project_created`, `project_completed` and `change_order_approved` (constraint dropped and recreated).

**Why:** turning accepted estimates into projects and running them. Design: [docs/PROJECTS.md](../docs/PROJECTS.md).

**Impact:**

- New tables; one check constraint widened. Recreating it scans `opportunity_activities` once, which is quick.
- No existing data changes. Estimates and acceptances are only read.
- A refused `projects` insert still uses up a project number, so numbers can have gaps.
- Opportunity values are not recalculated. Where Milestone 6 accepted two estimates on one opportunity, the stored value is the latest acceptance; see [DEPLOYMENT.md](../docs/DEPLOYMENT.md#upgrading-to-milestone-7-projects-and-operations) for a query that finds them.

---

## 0006_estimates (Milestone 6, 2026-11-30)

**What:**

- **`estimate_settings`:**
  - one row: business name, tagline and contact details (empty until filled in; nothing is invented)
  - default tax rate (0%), validity (30 days), sample terms (to be replaced after legal review) and a default payment schedule (30% deposit, 40% progress, balance on completion)
- **`catalog_items`:**
  - services, labor and materials with unit, unit price (cents) and a taxable flag
  - optional unique code; deactivated, never deleted
- **`estimates`:** number from 1001 (`E-1001`), opportunity and customer (both required), title, void details.
- **`estimate_versions`:**
  - numbered revisions with status `draft` → `issued` → `superseded` / `accepted` / `declined`
  - content: title, introduction, terms, property, valid until, tax rate, discount
  - frozen at issue: totals and a snapshot of client, property and business details
  - at most one draft and one accepted version per estimate
- **`estimate_sections`, `estimate_items`, `estimate_payments`:**
  - a version's content: sections (`included`/`optional`/`choice`), lines (quantity `numeric(12,3)`, cents, taxable, selected)
  - a payment schedule in which the final payment is always the balance
- **`estimate_acceptances`:** append-only; signer, method, time, chosen lines, frozen totals and payment amounts.
- **`estimate_events`:** append-only trail with actor, IP address and browser.
- **Triggers:**
  - `estimate_version_guard()` freezes a version's content once it leaves draft and allows only the lifecycle's status changes; only drafts can be deleted.
  - `estimate_content_guard()` refuses changes to sections, lines and payments of non-draft versions.
  - `reject_row_update()` (from 0003) guards acceptances and events.
- **`opportunity_activities.kind`:** adds `estimate_issued`, `estimate_accepted`, `estimate_declined` (constraint dropped and recreated).

**Why:** estimates and proposals. Design: [docs/ESTIMATES.md](../docs/ESTIMATES.md).

**Impact:**

- New tables; one check constraint widened. Recreating it scans `opportunity_activities` once, which is quick.
- No existing data changes.

---

## 0005_pipeline (Milestone 5, 2026-11-30)

**What:**

- **`pipeline_stages`:**
  - name, position, win probability (0–100) and an active flag
  - active names are unique, ignoring case
  - five stages seeded: Qualified 10%, Consultation 25%, Design & measure 40%, Estimate sent 60%, Negotiation 80%
- **`opportunities`:**
  - customer (required), property, lead (unique: at most one opportunity per lead)
  - title, service, stage, status (`open`/`won`/`lost`), value in cents, expected close date
  - owner, source, loss reason (same list as leads), outcome note, closed at, created by
  - checks: a loss reason exactly when lost; `closed_at` exactly when won or lost
- **`opportunity_activities`:** append-only timeline; `UPDATE` is rejected by the `reject_row_update()` trigger from 0003.

**Why:** the sales pipeline. Design: [docs/PIPELINE.md](../docs/PIPELINE.md).

**Impact:**

- New tables only; no existing data changes.
- Stages, opportunities and their activities use `ON DELETE RESTRICT`: deactivate stages, and close opportunities instead of deleting them.

---

## 0004_customers (Milestone 4, 2026-11-29)

**What:**

- **`customers`:**
  - number from 1001 (shown as `C-1001`); kind (individual or business); name and company
  - email (stored lower-case), phone with a generated `phone_digits`, and a secondary phone
  - preferred contact, billing address, status (`active`/`archived`), account owner and original lead source
  - an email or a phone is required
- **`properties`:**
  - label, address (state defaults to `FL`, ZIP validated) and access notes
  - maintenance plan and start date; primary and archived flags
  - at most one primary per customer (unique partial index), and a primary can't be archived
- **`customer_activities`:** append-only timeline; `UPDATE` is rejected by the `reject_row_update()` trigger from 0003.
- **`leads`:** adds `customer_id` and `property_id`.
- **`lead_activities.kind`:** now also allows `converted`. The check constraint was dropped and recreated with one extra value.

**Why:** customer management and lead conversion. Design: [docs/CUSTOMERS.md](../docs/CUSTOMERS.md).

**Impact:**

- Adds new tables plus two empty, nullable columns on `leads`.
- Recreating the `lead_activities` check scans that table once, which is quick.
- No existing data changes.
- Customers and properties use `ON DELETE RESTRICT`: archive them, never delete them.

---

## 0003_leads_and_sources (Milestone 3, 2026-11-29)

**What:**

- **New tables:**
  - `lead_sources`, seeded with 13 defaults; `website` can't be deactivated
  - `campaigns`: unique `code` used as `utm_campaign`, spend in cents
  - `lead_activities`: append-only timeline; `UPDATE` is rejected by a trigger
- **New trigger function** `reject_row_update()`.
- **New `leads` columns:** `source_id` (required), `campaign_id`, `owner_user_id`, `created_by`, `lost_reason`, `attribution`, `estimated_value_cents`, and a generated `phone_digits`.
- **Optional `leads` columns:** email, phone, location, service (`renovation_type`), budget, timeline, description and `consent_at` no longer need a value, because staff-entered leads may lack them.
- **New `leads` constraints:** an email or a phone is required, the name must be present, and a lost lead needs a reason.
- **Dropped `leads` columns:** `source`, `estimate_amount` and `notes`, after their data was moved (below).
- **New indexes** on owner (open leads only), source, campaign and phone digits.

**Data conversion:**

| Before | After |
| --- | --- |
| `source` text | `source_id`, matched by key; everything so far maps to **Website** |
| `estimate_amount` (dollars, numeric) | `estimated_value_cents` (rounded to the cent) |
| Each entry in the `notes` JSON array | One `note` activity with its original timestamp; blank notes are dropped |
| Every lead | A `created` activity at its creation time |
| Lost leads without a reason | `lost_reason = 'other'` |

**Why:** lead management and lead sources. Design: [docs/LEADS.md](../docs/LEADS.md).

**Impact:** rewrites the `leads` table once, because a generated column is added. That is quick for any realistic number of leads, though `leads` is locked while it runs. The deploy script backs the database up first. Rehearsed on a Milestone 2 database containing legacy leads, and covered by an automated test.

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
