# Velluto Growth Engine — Roadmap

The platform is built in small milestones. Each milestone leaves the application runnable and tested, ships its own migrations and documentation, and ends with a report of completed work, test results and open issues. Nothing goes to production without explicit approval.

| # | Milestone | Modules | Status |
| --- | --- | --- | --- |
| 1 | **Foundation**: monorepo, API skeleton, PostgreSQL and migrations, health checks, logging, dashboard shell, tests, backups, Windows setup | — | ✅ Done |
| 2 | **Identity and access**: users, roles and permissions, session sign-in, CSRF, audit log, first-owner bootstrap CLI ([design](IDENTITY_ACCESS.md)) | 13 Settings and User Management (users) | ✅ Done |
| 3 | **Leads**: lead inbox, statuses, assignment, follow-ups; website leads flow straight in; lead sources and campaign attribution ([design](LEADS.md)) | 2 Lead Management · 11 Marketing and Lead Sources | ✅ Done |
| 4 | **Customers**: customer and property records, lead-to-customer conversion, duplicate detection, full history timeline ([design](CUSTOMERS.md)) | 3 Customer Management | ✅ Done |
| 5 | **Pipeline**: opportunities, configurable stages, board and list views, win/loss reasons ([design](PIPELINE.md)) | 4 Sales Pipeline | ✅ Done |
| 6 | **Estimates and proposals**: line items, service catalogue, options and allowances, versions, printable PDF proposals, acceptance ([design](ESTIMATES.md)) | 5 Estimates and Proposals | ✅ Done |
| 7 | **Projects**: projects from accepted proposals, milestones and tasks, scheduling and crews, change orders, procurement, payments and costs, completion ([design](PROJECTS.md)) | 6 Project Management | ✅ Done |
| 8 | **Payments**: deposits, progress-payment schedules, recorded payments, outstanding balances, statements | 7 Payments and Deposits | Planned |
| 9 | **Scheduling and tasks**: calendar, consultations and site visits, crew assignments, task lists and reminders | 8 Scheduling and Tasks | Planned |
| 10 | **Files and documents**: uploads per customer and project, photo galleries, contracts, access control | 10 File and Document Management | Planned |
| 11 | **Communication**: logged calls and notes, email over the business's own SMTP, templates, communication history | 9 Customer Communication | Planned |
| 12 | **Dashboard and analytics**: KPIs, revenue and pipeline reports, lead-source ROI, project profitability | 1 Dashboard · 12 Business Analytics | Planned |
| 13 | **Settings and hardening**: business settings, maintenance-programme support, performance, security review, production go-live | 13 Settings (business) | Planned |

The order follows data dependencies. Leads feed customers, customers feed opportunities, and accepted estimates create projects and payment schedules. The order can change on request.

## Milestone 7: Projects and operations (complete)

Delivered (design: [PROJECTS.md](PROJECTS.md)):

- migration `0007`:
  - projects (`P-1001`…) linked to their customer, opportunity, estimate, accepted version and property, with a **frozen original contract**
  - scope copied from the acceptance, change orders (`CO-1`…) with lines and approvals, a billing schedule and payments, budgets and a cost ledger
  - milestones, tasks and punch items, installation visits and crew, team members, materials and vendors, progress updates with links, and an append-only trail
- **database-enforced rules:**
  - a project must match an accepted version of its estimate, its customer and opportunity, and the accepted total
  - one project per estimate unless an owner or administrator authorizes another with a reason (a partial unique index)
  - scope, approvals, updates and the trail are append-only; change orders are frozen once sent and only move forward
  - payment amounts never change; payments and costs are never edited or deleted, only voided with a reason
- **opportunity value:** the sum of its accepted estimates. A second acceptance on the same opportunity needs a confirmation that it is additional work. Change orders don't change it.
- **one shared calculation** for change orders (credits allowed), the reconciliation (original contract + approved change orders = revised contract = billing schedule; − payments = outstanding), payment status and profitability
- six permissions: `projects:read`, `projects:write`, `projects:field` (field crew: their projects only, no prices or money), `projects:financials`, `payments:write` and `projects:manage`
- **operations:** team, milestones, tasks, visits with a double-booking check, materials with order and receipt dates, vendors
- **change orders:** draft, send (frozen), approve with signer and method (adds scope, a billing item and procurement, and moves the target date by the schedule impact), reject, void; a branded PDF for signature that shows how the contract total moves
- **money:** billing schedule with due dates or milestones, payments with overpayment confirmation, budgets by category, costs including vendor credits, profitability and a report across projects
- **completion:** the punch list, tasks and change orders must be settled and the customer's sign-off recorded; owners and administrators can cancel or reopen with a reason
- **audit:** every step in the project trail with person, IP address and browser; key steps in the central audit log; project milestones on the opportunity timeline and the customer's history
- **dashboard:** Project Management with list, vendors and profitability; the project page with overview, scope, schedule and tasks, materials, change orders, payments, costs and profit, punch list and completion, updates and history; *Create project* on accepted estimates; projects on opportunity and customer pages

## Milestone 6: Estimates and proposals (complete)

Delivered (design: [ESTIMATES.md](ESTIMATES.md)):

- migration `0006`:
  - a price catalogue and proposal settings
  - estimates (`E-1001`…) with numbered versions, sections, lines and payment schedules
  - append-only acceptances and an estimate trail
- **database-enforced immutability:** once a version is issued, triggers refuse any change to it, its lines or its payment schedule, and only let its status move along the lifecycle. Every revision is kept.
- **one shared calculation** (integer cents, half-up rounding) used by the API, the dashboard's live totals and the PDF:
  - included lines, optional upgrades and alternatives;
  - percentage or fixed discounts;
  - tax on taxable lines after their share of the discount;
  - payment schedules whose final payment is always the balance.
- three permissions: `estimates:read` (everyone but field crew), `estimates:write` (sales, owners, administrators) and `estimates:manage` (catalogue prices and terms: owners and administrators)
- **lifecycle:**
  - create from an opportunity with the business's default terms, tax, validity and schedule, then edit the draft;
  - issue: the opportunity takes the value and can move to *Estimate sent*;
  - revise, which supersedes the previous version when issued;
  - record acceptance with the customer's choices: totals and payment amounts are frozen, and the opportunity and its lead are won;
  - record a decline, or void;
  - accepting after the expiry date needs an explicit confirmation.
- **PDF proposals** generated on the server (pdfkit) in the website's typefaces:
  - cover, scope and selections, investment summary, payment schedule, terms, and an acceptance page with signatures;
  - drafts, superseded, declined and expired versions are watermarked; accepted ones are stamped with the signer and the choices.
- **audit trail:**
  - every step is recorded in the estimate's trail with the person, IP address and browser, including each PDF produced;
  - issued, accepted, declined, void, catalogue and settings changes also go to the central audit log;
  - estimate events appear on the opportunity's timeline and in the customer's history.
- **dashboard:**
  - estimate list; draft editor with live totals and an issue checklist; issued, accepted and superseded views;
  - acceptance dialog with the customer's choices and a live total;
  - Catalogue and Proposal settings; an Estimates card on each opportunity.

## Milestone 5: Sales pipeline (complete)

Delivered (design: [PIPELINE.md](PIPELINE.md)):

- migration `0005`:
  - configurable `pipeline_stages`, five seeded with win probabilities
  - `opportunities`: one per lead at most, open, won or lost, with a loss reason and outcome note
  - an append-only opportunity timeline
- three permissions: `pipeline:read` (everyone but field crew), `pipeline:write` (sales, owners, administrators) and `pipeline:manage` (owners, administrators)
- **Sales Pipeline:**
  - headline figures: open value, weighted forecast, closing this month, past close date
  - board: a column per stage with totals, and drag-and-drop between stages
  - list: outcome, stage, close-date and search filters
  - results: win rate, value won and lost, days to win, why jobs were lost, and the stage they closed at
- opportunity page:
  - a stage bar to move between stages
  - win (final value and why), lose (reason required) and reopen
  - editable details, owner, source lead and a timeline
- New opportunity: from the board (customer search), from a customer's page, or from a converted lead (title, service and value prefilled)
- the Convert dialog adds the lead to the pipeline in the same step (on by default)
- a lead in the pipeline:
  - follows its opportunity: won with the final value, lost with the reason, reopened to its earlier status
  - so the marketing report keeps counting won value correctly
- the lead inbox shows each lead's pipeline stage; customer pages list opportunities, and the combined history includes them
- Settings → Pipeline stages: add, rename, set probabilities, reorder, deactivate and reactivate (audited)
- a Sales pipeline card on the dashboard home

## Milestone 4: Customers and properties (complete)

Delivered (design: [CUSTOMERS.md](CUSTOMERS.md)):

- migration `0004`: `customers` (numbered from C-1001), `properties` with maintenance plans, an append-only customer timeline, and links from leads to the customer and property they became
- two permissions, `customers:read` and `customers:write`. Field crew get neither until projects arrive; bookkeepers can read.
- customer list:
  - search by name, company, email, phone digits, address or C-number
  - active, archived and maintenance-plan filters, sorting and paging
- New customer form that warns about likely duplicates while you type
- customer page:
  - tap-to-call, text and email
  - contact details and the account owner
  - properties with map links, access notes, maintenance plans, a primary property, and archive or restore
  - linked leads, possible duplicates, and one combined history with call, note, email and meeting logging
- lead conversion from the lead page:
  - suggests itself once a lead is won
  - offers existing customers with the same email or phone, with their primary property pre-selected
  - otherwise creates a customer prefilled from the lead, reading city, state and ZIP out of its location
  - the lead's source and owner carry over
- API validation errors for nested fields are now keyed by path (`property.postalCode`), so forms can show them next to the right field

## Milestone 3: Leads and lead sources (complete)

Delivered (design: [LEADS.md](LEADS.md)):

- migration `0003`: lead sources (13 seeded), campaigns with spend, and an append-only lead timeline. Existing leads were converted in place (notes, estimates in cents, source).
- website intake unchanged for visitors, plus first-party campaign attribution (UTM parameters, Google and Facebook click ids, referrer, landing page) and automatic source and campaign matching
- lead inbox:
  - status tabs with counts
  - Mine / Unassigned / Follow-up due filters
  - source filter and search, including phone digits
  - paging
- lead page:
  - tap-to-call, text and email links
  - photos, owner, status (a lost reason is required) and follow-up quick picks
  - consultation time and estimated value
  - source, campaign and attribution details
  - possible duplicates, and a plain-language timeline with call, note, email and meeting logging
- New lead form for walk-ins, calls and referrals
- Marketing & Lead Sources:
  - a report by source (any date range) and by campaign: cost per lead, win rate, won value and return on spend
  - campaign management with ready-to-share tracking links
  - source management
- dashboard home leads card; navigation hides modules a role can't use
- retired: the `ADMIN_API_TOKEN` endpoints and JSON-file lead storage (with a one-time `leads import-json`)

## Milestone 2: Identity and access (complete)

Delivered (design: [IDENTITY_ACCESS.md](IDENTITY_ACCESS.md)):

- migration `0002`: `users`, `sessions`, `user_tokens`, and an append-only `audit_events` table enforced by database triggers
- six roles and a shared permission matrix (`users:read`, `users:manage`, `audit:read`), enforced by the API and mirrored in the dashboard
- sign-in with cookie sessions that store only a token hash; idle and absolute expiry, rotation, and revocation that takes effect immediately
- protection: scrypt password hashing, a NIST-style password policy, per-IP rate limits, account lockout, identical failure responses, CSRF checks
- invitation and reset links (single use, kept in the URL fragment), so nobody sets another person's password
- user management guard rails: admins can't touch owners, nobody changes their own role, the last owner can't be removed (race-safe)
- dashboard: sign-in and set-password pages, route protection, user menu, Settings & Users (users, audit log), My account
- server CLI `users create-owner | reset-link | list` for bootstrap and recovery

## Milestone 1: Foundation (complete)

Delivered:

- npm-workspaces monorepo: `apps/web`, `apps/admin`, `apps/api`, `packages/shared`, `packages/brand`
- the existing public website moved into `apps/web` unchanged (verified byte-for-byte)
- a branded CRM dashboard shell at `/admin` with navigation for all 13 modules, a responsive layout and a live system-status panel
- an Express API split into `createApp()` and `server.ts`, with zod-validated configuration, structured logging, request ids, a central error handler and graceful shutdown
- PostgreSQL pool configuration plus liveness and readiness health checks
- the migration runner and CLI, with migration `0001` adopting the existing `leads` table
- automated tests for the API, configuration, migration runner and dashboard
- a nightly database backup script and timer, plus a backup taken before each deploy
- README instructions for Windows development (native PostgreSQL or Docker)

Not in scope: CRM modules, sign-in (Milestone 2) and production deployment.

### Open decisions before go-live

- **Brand naming.** The platform uses *Velluto Interiors* and *Velluto Growth Engine*. Confirm whether "Designs By Julio" (DBJ) should appear anywhere, for example as a legal or trading name.
- **Service list.** The website form still lacks pantry and laundry installations and property maintenance programmes. Staff-entered leads can name any service already. Adding them to the website changes public content, so it awaits your go-ahead.
- **Privacy requests.** Leads are archived, never deleted. Decide whether owners need a "delete permanently" action (with the photos) for removal requests.
- **Off-site backups.** Choose where nightly backups are copied (a second VPS, a NAS or an object store). See [DEPLOYMENT.md](DEPLOYMENT.md#backups).
- **Session lengths.** Sessions end after 12 idle hours and 7 days at most (configurable). Confirm these suit staff who work from phones on site.
- **Role responsibilities.** Each role's access to the business modules is settled as each module is built. Confirm who should be an owner and who an administrator.
- **Proposal terms and tax.**
  - The terms on proposals are a sample; have them reviewed by an attorney under **Estimates → Proposal settings**, including any notices Florida law requires for residential construction contracts.
  - The default tax rate is 0%: confirm with your accountant which work and materials are taxable.
  - Proposal contact details (phone, email, address, license) start empty and must be filled in before the first proposal is issued.
- **Online acceptance.** Customers can't yet accept a proposal online; staff record acceptance, typically from the signed PDF. A secure acceptance link could follow email delivery (Milestone 11).
- **Customer merging and unlinking.** Possible duplicate customers are flagged, but not merged. A lead linked to the wrong customer can't be unlinked from the dashboard yet. Say if either is needed before Milestone 5.
- **Invitation delivery.** Until email arrives (Milestone 11), invite and reset links are shared by hand. Decide on the business's sending address before then.
