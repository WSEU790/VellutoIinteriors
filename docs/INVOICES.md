# Invoices and Customer Statements (Milestone 8)

This document designs **Payments & Deposits** (module 7): invoices, payment allocation, receipts, customer statements, outstanding balances and overdue tracking. It builds on the project money model from Milestone 7 ([PROJECTS.md](PROJECTS.md)).

**Status: complete (Milestone 8, version 0.8.0).** It was built as designed. The rules settled during the build are listed under [Rules settled during the build](#rules-settled-during-the-build).

## What exists already

| Record (Milestone 7) | Holds |
| --- | --- |
| Project **original contract** | The accepted estimate's total, tax and revenue, frozen |
| Approved **change orders** | Signed amounts added to (or credited from) the contract |
| **Billing schedule** (`project_payment_items`) | What the customer pays and when: the accepted deposit, progress and final amounts, plus one item per approved change order. Amounts never change. Σ items = revised contract. |
| **Payments** (`project_payments`) | Money received: date, amount, method, reference. Void-only. |
| **Reconciliation** (shared code) | original contract + approved change orders = revised contract = billing schedule; − payments = outstanding |

## Principles

- **No second set of money records.** Revenue stays where it is: the accepted estimate and approved change orders. Money received stays in `project_payments`. An invoice is a **document that bills billing-schedule items**. A payment is **allocated** to invoices; nothing is copied.
- **Everything reconciles**, per project and per customer:

  > revised contract = billing schedule = invoiced + not yet invoiced
  >
  > payments received = allocated to invoices + unallocated credit
  >
  > receivable (billed, unpaid) = invoiced − allocated
  >
  > outstanding on the contract = revised contract − payments received

  An item can't be invoiced for more than its amount; a payment can't be allocated for more than it is; an invoice can't be paid beyond its total. The database enforces each.
- **Issued documents don't change.** An issued invoice is frozen (lines, amounts, bill-to details). It can be voided with a reason, keeping its number, and a corrected one issued. Allocations and payments are voided, never edited.
- **Sequential, gapless numbering** for issued invoices (`INV-1001`, `INV-1002`…) and for receipts (`RCT-1001`…). Drafts have no number; a void invoice keeps its number.

## Concepts

| Concept | What it is |
| --- | --- |
| **Invoice** | For one project (its customer). *Draft → issued*, or *void*. Kind: **deposit**, **progress**, **final** or **change order**, from what it bills. It has an issue date, a due date (issue date + the default terms, editable), notes, and snapshots of the bill-to and business details taken at issue. Its **status** follows from its allocations: *open*, *partly paid*, *paid*; *overdue* when open past its due date. |
| **Invoice line** | Bills one billing-schedule item: by default its whole amount still uninvoiced, or a smaller amount. Lines may be negative: a change-order credit billed on the final invoice. |
| **Final invoice** | Bills everything not yet invoiced: the final payment, change orders billed with it, and credits. After it, the whole revised contract is invoiced. |
| **Allocation** | Part of a payment applied to an invoice. When a payment is recorded it is applied to the invoice chosen, or by default to the project's oldest open invoices. Whatever isn't applied is **unallocated credit**, which can be applied later. Voiding a payment voids its allocations. |
| **Receipt** | One per payment (`RCT-…`), numbered when the payment is recorded, with a PDF: amount, method, reference, the invoices it paid, and the contract balance afterwards. Existing payments get receipt numbers in the migration. |
| **Statement** | Generated on demand for a customer and a period (by default the last 90 days): opening balance, invoices issued, payments received, closing balance, open invoices by age (current, 1–30, 31–60, 61–90, over 90 days) and any unallocated credit. Branded PDF. Every PDF generated is recorded in the audit log; viewing a statement on screen is not. |
| **Billing settings** | Default payment terms in days (0 = due on receipt), and optional invoice and statement notes. They start unset, like the business contact details, until the business confirms them. |

### Tax on invoices

Billing-schedule amounts are shares of the accepted total, **including tax**. Invoices bill those amounts and state that they include sales tax as accepted. The contract's tax total appears in the contract summary on each invoice; invoices don't recalculate tax per line. Whether Florida requires tax shown on each invoice is a question for the accountant (see [Decisions needed](#decisions-needed)).

## Permissions

| Permission | Owner | Admin | Sales | Project manager | Field crew | Bookkeeper |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| `invoices:read`: invoices, receipts, statements and receivables | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `invoices:write`: draft, issue and void invoices; billing settings | ✓ | ✓ | | | | ✓ |
| `payments:write` (Milestone 7): record and void payments; apply and unapply allocations | ✓ | ✓ | | | | ✓ |

Field crew see no invoices or payments: the API refuses them, as it already does for project money.

## Data model (migrations `0009_invoices` and `0010_invoice_total_check`)

| Table | Purpose |
| --- | --- |
| `document_counters` | Next number per document kind (`invoice`, `receipt`), taken under a row lock in the issuing transaction, so numbers have no gaps |
| `billing_settings` | One row: default terms (days), invoice notes, statement notes |
| `invoices` | Project, customer, kind, status (`draft`/`issued`/`void`), number (set at issue), issue and due dates, notes, total, bill-to and business snapshots, issue and void details |
| `invoice_lines` | Invoice, billing-schedule item, description, amount (signed) |
| `invoice_events` | Append-only trail: created, saved, issued, voided, PDF generated, allocation applied or removed; actor, IP, browser |
| `payment_allocations` | Payment, invoice, amount; void-only (time, person, reason) |
| `payment_receipts` | Payment, receipt number, issued at; append-only. Backfilled for existing payments in the order they were recorded. |

**Database-enforced rules:**

- an invoice belongs to its project's customer;
- an issued invoice can't change (only voiding sets the void fields); lines belong to drafts only; nothing is deleted (a draft that isn't needed is voided);
- at issue, each billing item's issued invoice lines stay within the item's amount (same sign, no more than it); an issued invoice's total can't be negative (`0010`: a draft may hold only a credit while it is edited, but it can't be issued);
- an allocation needs an issued invoice of the same project and a payment that isn't void; a payment's allocations never exceed it, and an invoice's never exceed its total;
- allocations are void-only; receipts and invoice events are append-only;
- invoice and receipt numbers are unique.

**Changes to existing tables:** `project_events.kind` gains `invoice_issued`, `invoice_voided`, `allocation_added` and `allocation_voided`, so the project trail shows billing. No existing data changes, apart from receipt numbers added for existing payments (a new table, no edits to payments).

## API

| Area | Endpoints (permission) |
| --- | --- |
| Invoices | `GET /api/invoices` (filters: status, overdue, customer, project, search) · `GET /api/invoices/summary` (receivables and aging) · `POST /api/projects/:id/invoices` from billing items (write) · `GET /api/invoices/:id` · `PUT /api/invoices/:id` (draft: lines, dates, notes) · `POST …/issue` · `POST …/void` with a reason (a draft or an issued invoice) · `GET …/pdf` |
| Payments and allocations | `POST /api/projects/:id/payments` (Milestone 7) gains the invoice to apply it to, and auto-applies otherwise · `GET /api/payments` (all projects) · `POST /api/payments/:id/allocations` (apply unallocated credit) · `POST /api/payments/:id/allocations/:aid/void` · `GET /api/payments/:id/receipt` (PDF) |
| Statements | `GET /api/customers/:id/statement?from=&to=` · `GET …/statement/pdf` (read) |
| Settings | `GET/PUT /api/billing/settings` (read / write) |

`GET /api/projects/:id` gains the project's invoices, and each billing item shows how much is invoiced and on which invoices.

## Dashboard

- **Payments & Deposits** becomes available:
  - **Receivables:** outstanding, overdue, aging buckets, and customers with balances;
  - **Invoices:** list with status and overdue filters;
  - **Payments:** every payment received, with receipts;
  - **Statements:** pick a customer and period, view, download the PDF;
  - **Billing settings** for owners, administrators and bookkeepers.
- **Invoice page:** draft editor (lines from billing items, amounts, dates, notes), issue, void, PDF, allocations, events.
- **Project → Payments:** invoices per billing item, *Create invoice* for the next item, *Final invoice*, payments with their allocations and receipts.
- **Customer page:** balance and a link to the statement.

## Implementation steps

1. This design.
2. Migration `0009` with its triggers, changelog and an upgrade test from a Milestone 7 database.
3. Shared calculations: invoice status and balances, billable amounts per item, allocation, aging and statements, with unit tests.
4. API: invoices, allocations, receipts, statements and settings, with integration tests for every role, including direct-SQL attempts against frozen records.
5. Branded PDFs: invoice, receipt and statement.
6. Dashboard, with tests.
7. Verification: full test suite, production build, browser workflows by role, PDF review, upgrade rehearsal from Milestone 7 data, documentation and the report.

## Rules settled during the build

- **Drafts are voided, not deleted.** A voided draft never had a number, so the invoice numbers stay gapless. Its trail is kept.
- **Choosing automatically.**
  - *Invoice next payment* drafts the earliest billing item that is due now: the deposit, an item whose date or milestone has come, or a change order billed on approval. If none is due, it drafts the next item in the schedule.
  - *Final invoice* drafts everything left.
  - Both leave out amounts already on another draft.
  - The hard limit is checked when an invoice is issued: no billing item can be invoiced beyond its amount. The API and the database both check it.
- **Credit is applied automatically:**
  - **when a payment is recorded:** to the invoice chosen, then to the project's oldest open invoices;
  - **when an invoice is issued:** the project's unallocated credit, oldest payment first. This is how payments recorded before Milestone 8 are applied to the first invoices.

  The bookkeeper can remove an allocation and apply the credit elsewhere.
- **Payments keep counting against billing items.** A payment recorded against an invoice that bills a single charge is also linked to that billing item. So the Milestone 7 reconciliation by item reads the same with or without invoices.
- **Voiding releases allocations first.** Voiding a payment or an issued invoice voids its allocations in the same transaction, with an entry on each invoice's trail. The database refuses to void either while an allocation is active.
- **Receipts for existing payments.** Migration `0009` numbered existing payments in the order they were recorded, from `RCT-1001`, including voided ones (their receipt PDF is marked VOID). New payments continue the sequence.
- **Dates follow the business day.** "Today" for issue dates, payments received, costs and sign-offs is the date in `BUSINESS_TIMEZONE`, on the server and in the dashboard; the session tells the dashboard the zone. Before this, a computer in another time zone could suggest a date the server refused as "in the future" during the evening.
- **Documents.** Invoices show the contract figures (original contract, approved change orders, revised contract, invoiced, paid, remaining), so the customer sees how each invoice fits the contract. The business address and license line appear once they are set in proposal settings.

## Not in this milestone

- Emailing invoices and statements (Milestone 11), and online payment.
- Refunds and credit notes: a credit balance is shown on statements but paid back outside the system for now.
- Invoices that aren't for a project (for example, a paid design consultation).
- Late fees and interest.

## Decisions needed

- **Default payment terms:** due on receipt until the business sets them under **Payments & Deposits → Billing settings** (company policy: left unset until confirmed).
- **Tax on invoices:** whether each invoice must show its share of sales tax (accountant).
- **Who issues invoices:** owners, administrators and bookkeepers in this design; project managers read only.
