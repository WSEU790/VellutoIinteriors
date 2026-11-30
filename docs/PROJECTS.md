# Projects and Operations (Milestone 7)

> **Status: delivered.** See the [roadmap](ROADMAP.md#milestone-7-projects-and-operations-complete) for the summary and [Rules settled during implementation](#rules-settled-during-implementation) for details decided while building it.

This document designs **Project Management** (module 6): turning an accepted estimate into a job the team delivers. It covers:

- scope, milestones, tasks and the installation schedule;
- crew assignments, materials and vendors;
- change orders, progress updates and the punch list;
- payments, costs and profitability.

It also settles how several accepted estimates affect an opportunity's value.

## Principles

- **An accepted estimate is never modified.** A project *copies* what was accepted. Every later change to scope or price is a **change order**: separately documented, frozen when sent to the customer, and approved or rejected on record.
- **One project per accepted estimate**, unless an owner or administrator explicitly authorizes another and gives a reason. The database enforces this.
- **Money records are kept, never rewritten.** Payments and costs are voided with a reason, never edited or deleted. A project's original contract value is frozen at creation.
- **Everything reconciles:**

  > original contract (the accepted estimate) + approved change orders = revised contract = the payment schedule's total
  >
  > revised contract − payments received = outstanding

  The project page shows this calculation line by line.

## Relationships

```
customer ─┬─ opportunity ─┬─ estimate ── version (accepted, frozen) ── acceptance
          │               │                                   │
          │               └─ project ◀── created from ────────┘
          │                    ├─ scope items (copied from the accepted lines; later from change orders)
          │                    ├─ change orders (+ lines, approval)
          │                    ├─ payment schedule items ── payments received
          │                    ├─ milestones ── tasks · punch list items
          │                    ├─ schedule entries ── crew assignments
          │                    ├─ team members (personnel)
          │                    ├─ materials ── vendors
          │                    ├─ budgets · costs (ledger)
          │                    ├─ progress updates ── photo / document references
          │                    └─ events (audit trail)
          └─ property ─────────┘
```

A project keeps its customer, opportunity, estimate, accepted version and property. Each link can be followed both ways in the dashboard.

## Several accepted estimates on one opportunity

Milestone 6 set the opportunity's value to the *latest* accepted estimate. That was wrong whenever a second estimate was additional work. From this milestone:

- An opportunity's value is the **sum of its accepted estimates**. Each accepted estimate is a separate contract and becomes its own project.
- Accepting a second estimate on the same opportunity requires an explicit confirmation that it is **additional work** (`additionalWork: true`). Without it the API refuses and names the estimate already accepted. A replacement for accepted work is not a new estimate: it is a change order on the project.
- Change orders do **not** change the opportunity's value. The opportunity keeps the sale as won, so the marketing report stays comparable over time. The project carries the revised contract value, and profitability reports use the project.

## Concepts

| Concept | What it is |
| --- | --- |
| **Project** | `P-1001`. Status: *planning → scheduled → in progress → punch list → completed*, with *on hold* and *cancelled* (cancelling needs a reason). It records the project manager, start and target dates, the frozen original contract (total, tax and revenue before tax) and the completion sign-off. |
| **Scope item** | A frozen copy of one accepted line: the section, kind (service, labor, material, custom), description, quantity, unit price and amount. It covers every included line, the chosen alternative of each choice and each selected upgrade. Approved change orders add their lines as scope items marked with the change order. |
| **Change order** | `CO-1`, `CO-2`… per project, with a title and reason, signed lines (credits allowed), tax, and schedule impact in days. *Draft → sent* (frozen) *→ approved* (signer, method, time) *or rejected* (reason); a draft or sent change order can be voided. Approval adds its scope and a payment schedule item, raising the revised contract. It can be printed as a PDF for signature. |
| **Payment schedule item** | Copied from the acceptance's frozen payment amounts (deposit, progress, final), plus one item for each approved change order. An item can be linked to a milestone: completing the milestone makes the payment due. Amounts never change after creation. |
| **Payment** | Money received: date, amount, method (check, ACH, card, cash, wire, other), reference, and the schedule item it pays. It can be voided with a reason, never edited. |
| **Milestone** | A phase checkpoint with a due date, completed on record. Nine are created by default ([decision 3](DECISIONS.md#projects)): *Initial consultation and measurements*, *Design and scope approval*, *Contract and deposit received*, *Materials ordered*, *Site preparation*, *Materials delivered*, *Installation in progress*, *Final walkthrough and punch list*, *Project completion and sign-off*. Projects created before this change keep the five they started with. |
| **Task / punch item** | Work items with an assignee, due date and status: *open, in progress, done, cancelled*. Punch items also have a location ("Pantry door") and are what remain at the end. A punch item submitted by field crew starts as *awaiting approval* until a project manager approves or rejects it. |
| **Schedule entry** | An installation visit or site appointment with start and end time and assigned crew. Overlapping bookings for a person are refused unless confirmed. |
| **Team member** | A user assigned to the project, with a role such as project manager, lead installer, installer or designer. |
| **Material** | A procurement item: description, quantity, vendor, PO number, status (*to order → ordered → received → installed*, or *cancelled*), dates and expected cost. Material lines of the scope are added automatically. |
| **Vendor** | A supplier or subcontractor, with contact details. Deactivated, never deleted. |
| **Budget and costs** | A cost budget per category (*materials, labor, subcontractors, equipment, permits, other*) and a ledger of actual costs. Each cost has a date, category, vendor, optional material and description. |
| **Progress update** | A note, site visit or issue posted to the project. It can carry **references**: links to photos or documents kept elsewhere (shared drive, phone gallery). File uploads arrive with Milestone 10. |
| **Profitability** | Revenue before tax (accepted estimate plus approved change orders) minus actual costs gives gross profit and margin. Budget against actual is shown by category. |

### Completion workflow

1. When installation is substantially done, the project moves to **punch list**.
2. The remaining items are recorded as punch items. Project managers add them; field crew submit what they find, and a project manager approves each one onto the punch list (assigning it) or rejects it with a reason ([decision 4](DECISIONS.md#projects)).
3. The crew works the items and marks them *in progress*; a project manager closes them (*done* or *cancelled*). Project managers keep resolution authority over the punch list.
4. **Complete** requires:
   - every task and punch item done or cancelled, and no submitted item awaiting approval;
   - no change order still in draft or awaiting the customer;
   - the customer's walkthrough sign-off (name and date).

   An outstanding balance doesn't block completion but is shown and recorded.
5. An owner or administrator can **reopen** a completed project, with a reason.

## Permissions

| Permission | Owner | Admin | Sales | Project manager | Field crew | Bookkeeper |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| `projects:read`: see all projects (scope, schedule, progress, change orders, payment status) | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `projects:write`: create from estimates, plan, schedule, assign, procure, change orders, punch list, completion | ✓ | ✓ | | ✓ | | |
| `projects:field`: only the projects they are assigned to. They can see scope, schedule, tasks and punch list, but no prices or money. They can move their tasks along (open, in progress, done) and their punch items (open, in progress), submit punch items for approval and post progress updates. | ✓ | ✓ | | | ✓ | |
| `projects:financials`: budgets, costs and profitability; record costs | ✓ | ✓ | | ✓ | | ✓ |
| `payments:write`: record and void customer payments | ✓ | ✓ | | | | ✓ |
| `projects:manage`: authorize a second project from an estimate, cancel, reopen | ✓ | ✓ | | | | |

Owners and administrators hold every permission. `projects:field` only limits someone who lacks `projects:read`.

The API scopes field crew to their assigned projects and removes prices, costs and payments from what it sends them. Hiding things in the dashboard is a convenience only.

## Data model (migration `0007_projects`)

| Table | Purpose |
| --- | --- |
| `vendors` | Suppliers and subcontractors |
| `projects` | The job, with links to customer, opportunity, estimate, accepted version and property. Frozen original contract: total, tax, revenue before tax. Status, dates, project manager, completion sign-off. `duplicate_reason` and `duplicate_authorized_by` mark an authorized extra project; a **partial unique index** allows only one project per estimate without a reason. |
| `project_members` | Personnel assignments (user and role) |
| `project_scope_items` | Frozen scope copied from the acceptance or an approved change order |
| `project_milestones` | Phases with due and completion dates |
| `project_tasks` | Tasks and punch items (`kind`), assignee, milestone, location, status |
| `project_schedule_entries`, `project_schedule_assignees` | Installation visits and the crew on each |
| `project_materials` | Procurement items with vendor and status |
| `project_budgets` | Budget per cost category |
| `project_costs` | Actual-cost ledger (void-only) |
| `change_orders`, `change_order_lines` | Change orders and their lines; frozen once sent |
| `change_order_approvals` | Append-only approval or rejection record |
| `project_payment_items` | The billing schedule |
| `project_payments` | Payments received (void-only) |
| `project_updates`, `project_references` | Progress feed and photo/document links |
| `project_events` | Append-only trail: who, when, IP, browser, details |

**Database-enforced rules (triggers and checks):**

- `projects`: created only from an accepted version of its estimate, for that estimate's customer and opportunity, with exactly the accepted total. The original contract, the estimate links and creation details can never change, and projects are never deleted.
- `project_scope_items`, `change_order_approvals`, `project_events`: append-only.
- `change_orders` and their lines: content is frozen once sent; status moves only *draft → sent → approved / rejected*, or to *void* from draft or sent.
- `project_payment_items`: amounts and sources never change; only the due date and milestone link can.
- `project_payments` and `project_costs`: no deletes. Only voiding can change a row (time, person, reason), and only once.

**Changes to existing tables:**

- `opportunity_activities.kind` gains `project_created`, `project_completed` and `change_order_approved`.
- No estimate data changes.

## API

| Area | Endpoints (permission) |
| --- | --- |
| Projects | `GET /api/projects` (read, or field crew: assigned only) · `POST /api/projects` from an accepted estimate (write; a second project needs `authorizeDuplicate` with a reason and `projects:manage`) · `GET /api/projects/people` (write) · `GET /api/projects/:id` · `PATCH /api/projects/:id` (write) · `POST …/status` (write) · `POST …/complete` (write) · `POST …/cancel`, `…/reopen` with a reason (manage) |
| Team and schedule | `POST …/members`, `DELETE …/members/:userId` · `POST/PATCH …/milestones` · `POST/PATCH …/tasks` (field crew: their own tasks' status) · `POST/PATCH …/schedule` (overlap check; `confirmOverlap` books anyway) |
| Procurement | `GET/POST/PATCH /api/vendors` · `POST/PATCH …/materials` (write) |
| Change orders | `POST …/change-orders` · `GET …/change-orders/:n` (read) · `PUT …/change-orders/:n` (draft) · `POST …/send`, `…/approve`, `…/reject`, `…/void` · `GET …/pdf` (read) |
| Money | `PATCH …/payment-items/:id` (due date, milestone; write or payments:write) · `POST …/payments` (`confirmOverpayment` for more than the balance), `…/payments/:id/void` (payments:write) · `PUT …/budget`, `POST …/costs`, `…/costs/:id/void` (financials) |
| Progress | `POST …/updates`, with references (write, or field crew on their projects) |
| Reports | `GET /api/projects/report` (financials): revenue, costs, profit, margin and outstanding per project, with totals |

Estimate and opportunity responses gain their projects.

## Dashboard

- **Project Management:**
  - a list with status filters and a *Mine* filter (field crew see only their own projects);
  - **Vendors** and **Profitability** tabs.
- **Project page tabs:**
  - **Overview:** status, dates, team, next milestones, the reconciliation panel;
  - **Scope:** the accepted scope plus change-order scope;
  - **Schedule & tasks:** milestones, tasks and installation visits with crew;
  - **Materials:** procurement;
  - **Change orders:** editor, PDF, approval;
  - **Payments:** schedule, receipts and outstanding;
  - **Costs & profit:** budget against actual, and the cost ledger;
  - **Punch list & completion;**
  - **Updates:** progress feed with references;
  - **History.**
- **Estimate page:** *Create project* once accepted, or a link to the project.
- **Opportunity page:** the projects card.

## Rules settled during implementation

- **Credits** (negative change orders) reduce the balance: they come off the final payment first, then the latest charges. A change order billed on approval keeps its own charge.
- **When a payment is due:** on its due date if one is set; otherwise when its linked milestone is complete; otherwise the deposit at once, progress payments once dated or linked, and the final payment (and change orders billed with it) when the project is completed. Payments not linked to an item count against the earliest open items.
- **Overpayment:** recording more than the outstanding balance needs a confirmation.
- **Approving a change order** moves the target completion date by its schedule impact, when a target date is set. Material lines with a positive price become procurement items. A project manager can override the date afterwards; each target-date change is recorded in the trail and in the audit log (`project.target_date_changed`, [decision 2](DECISIONS.md#projects)).
- **Change-order terms** printed for signature must be reviewed by a Florida attorney before production use ([decision 5](DECISIONS.md#projects)).
- **Cancelling a project** voids its draft and sent change orders. Payments and costs stay on record and can still be recorded.
- **Reopening:** a completed project returns to the punch list; the earlier sign-off stays in its trail. A cancelled one returns to planning.
- **Completed or cancelled projects** are locked for work (tasks, visits, materials, change orders). Payments and costs can still be recorded, and progress updates posted on a completed project.
- **Assigning work** (a task, a visit) to someone who isn't on the project adds them to the team.
- **Field crew** update the status of their own work (tasks up to *done*, punch items up to *in progress*), submit punch items for approval and post updates. They don't create tasks, assign work or close punch items.
- **Project numbers** can have gaps: a refused insert still uses up a number.
- **Issuing** a new estimate on an opportunity that already has an accepted estimate leaves the opportunity's value alone.

## Implementation steps (all delivered)

1. This design.
2. Migration `0007` with its triggers, changelog, and an upgrade test from a Milestone 6 database.
3. Shared calculations: change-order totals (signed amounts), project reconciliation, payment status and profitability, with unit tests.
4. The opportunity-value fix (sum of accepted estimates, with the confirmation), with tests.
5. API for projects and operations, then change orders, payments, costs and reports, with integration tests. These include direct-SQL attempts against the frozen records, field-crew scoping and duplicate prevention.
6. Change order PDF.
7. Dashboard, with tests.
8. Verification: full test suite, production build, browser workflows, upgrade rehearsal from Milestone 6 data, documentation and the report.

## Not in this milestone

- File uploads: references are links until Milestone 10.
- A cross-project calendar and reminders (Milestone 9).
- Invoices and statements sent to customers, and online payment (Milestone 8 builds on these payment records).
- Purchase-order documents sent to vendors.
- Time sheets: labor cost is recorded as cost entries.
