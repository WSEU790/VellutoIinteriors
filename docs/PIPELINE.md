# Sales Pipeline (Milestone 5)

This document designs the **Sales Pipeline** (module 4): the jobs being sold, the stages they move through, and how they are won or lost. Estimates (Milestone 6) and projects (Milestone 7) will hang off these records.

## Goals

- See every job being sold on one board, by stage, with its value, so nothing stalls unnoticed.
- Forecast: total and weighted value of open work, and what is expected to close this month.
- Learn from results: win rate, value won, and why jobs are lost.
- No double entry. When a job from a lead is won or lost, the lead follows automatically, so the lead inbox and the marketing report stay correct.

## Concepts

| Concept | What it is |
| --- | --- |
| **Opportunity** | A job being sold to a customer, such as "Kitchen remodel, 12 Ocean Ave". It belongs to a **customer** and optionally one of their **properties** and the **lead** it came from. It has a value, an expected close date, an owner and a **stage**. A customer can have many: a returning client's bathroom after their kitchen, or a maintenance plan. |
| **Stage** | A step in the sales process. Stages are **configurable** by owners and administrators: name, order and a **win probability** used for the weighted forecast. Seeded: *Qualified* (10%), *Consultation* (25%), *Design & measure* (40%), *Estimate sent* (60%), *Negotiation* (80%). |
| **Outcome** | Every opportunity is **open**, **won** or **lost**. Won and lost are outcomes, not stages, so renaming or reordering stages never changes results. A closed opportunity keeps the stage it reached, which shows where jobs are won and lost. |
| **Loss reason** | Required when a job is lost. It uses the same list as leads (price, timing, competitor…) so reports line up. An optional **outcome note** records why a job was won or lost in the team's own words. |

### Leads, customers and opportunities

- A **lead** is an enquiry. The inbox is where enquiries get a first response and are qualified.
- Once a lead is a real prospect, staff **convert** it (Milestone 4). The Convert dialog now also **adds it to the pipeline** (on by default), creating the customer, property and opportunity in one step. A lead converted earlier can be added from its page.
- From then on the **opportunity carries the sale**. The lead's status is no longer changed by hand. The lead page shows the opportunity instead, and:
  - when the opportunity is **won**, the lead becomes *Won* and takes the opportunity's value;
  - when it is **lost**, the lead becomes *Lost* with the same reason;
  - when it is **reopened**, the lead returns to the status it had before.

  The marketing report keeps working unchanged: it attributes won value to the lead's source and campaign.
- Opportunities can also be created directly for an existing customer, for example repeat work or maintenance plans, without a lead.
- A lead that was already won when it is added to the pipeline creates a won opportunity. A lost or archived lead must be reopened first.

## Permissions

| Permission | Owner | Administrator | Sales | Project manager | Field crew | Bookkeeper |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| `pipeline:read`: see the board, opportunities and results | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `pipeline:write`: create, move, edit, win, lose and reopen opportunities | ✓ | ✓ | ✓ | | | |
| `pipeline:manage`: configure stages | ✓ | ✓ | | | | |

- Project managers can see what work is coming. Bookkeepers can see the forecast.
- Converting a lead *and* adding it to the pipeline needs `leads:write`, `customers:write` and `pipeline:write`.

## Data model (migration `0005_pipeline`)

| Change | Detail |
| --- | --- |
| New `pipeline_stages` | Name (unique among active stages), position, probability 0–100, active flag. Five stages seeded. Stages are deactivated, never deleted. |
| New `opportunities` | Customer (required), property, lead (unique: one opportunity per lead), title, service, stage, status (`open`/`won`/`lost`), value in cents, expected close date, owner, source, loss reason, outcome note, closed at, created by, timestamps |
| New `opportunity_activities` | Append-only timeline: `created`, `note`, `call`, `email`, `meeting`, `stage_changed`, `updated`, `assigned`, `won`, `lost`, `reopened` |

Rules the database enforces: a lost opportunity has a loss reason; an open one has no close date; a stage can't be deactivated while open opportunities sit in it (checked by the API, which explains how to fix it).

## API

| Method and path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/pipeline/stages` | `pipeline:read` | Stages in order, with open count and value |
| `POST /api/pipeline/stages` | `pipeline:manage` | Add a stage |
| `PATCH /api/pipeline/stages/:id` | `pipeline:manage` | Rename, change probability, deactivate or reactivate |
| `PUT /api/pipeline/stages/order` | `pipeline:manage` | Reorder the active stages |
| `GET /api/opportunities` | `pipeline:read` | List: status, stage, owner, customer, closing-date and search filters, paging, with totals |
| `GET /api/opportunities/board` | `pipeline:read` | Open opportunities grouped by stage, with count, value and weighted value per stage |
| `GET /api/opportunities/results?from=&to=` | `pipeline:read` | Won and lost in a period (default: the last 90 days): counts, value, win rate, average days to win, losses by reason, stage reached |
| `GET /api/opportunities/summary` | `pipeline:read` | Open count, value and weighted value, what closes this month, past close date, and how many are yours (dashboard home) |
| `GET /api/opportunities/owners` | `pipeline:read` | People who can own opportunities (roles with `pipeline:write`) |
| `POST /api/opportunities` | `pipeline:write` | Create for a customer, or from a converted lead (defaults come from the lead) |
| `GET /api/opportunities/:id` | `pipeline:read` | The opportunity and its timeline |
| `PATCH /api/opportunities/:id` | `pipeline:write` | Edit, move stage, change owner, mark won or lost (reason required), reopen |
| `POST /api/opportunities/:id/activities` | `pipeline:write` | Log a note, call, email or meeting |
| `POST /api/leads/:id/convert` | as before, plus `pipeline:write` when `opportunity` is included | Convert, and add to the pipeline in the same transaction |

Changes to existing endpoints:

- `GET /api/leads/:id` and the lead list include the lead's opportunity (stage and status).
- `PATCH /api/leads/:id` refuses status changes for a lead in the pipeline (`409`, with the reason).
- `GET /api/customers/:id` includes the customer's opportunities, and the combined history includes opportunity activity. Automatic lead status changes made by the pipeline are left out of the combined history, so it doesn't show each change twice.

### Rules the API enforces

- **Defaults from a lead:**
  - service, value (the lead's estimate), property and source come from the lead;
  - the owner is the lead's owner if they can still work the pipeline, otherwise the person adding it;
  - the stage is the first active one, or the last for a lead that is already won.
- **Leads:**
  - only a lead converted to the same customer can be added, and only once (a second attempt answers `409`);
  - a lost or archived lead must be reopened first;
  - conversion with `opportunity` is all-or-nothing.
- **Outcomes:**
  - losing needs a reason;
  - a closed opportunity can't change stage until it is reopened;
  - a won opportunity's value can still be corrected, and its lead follows.
- **Timeline:** a final value or note given when winning or losing is recorded on that entry ("Value was $45,000"), not as a separate edit.
- **Stages:**
  - names must be unique among active stages, ignoring case;
  - a stage holding open opportunities can't be deactivated, and one active stage must remain;
  - a reactivated stage goes to the end;
  - reordering must list every active stage exactly once;
  - every stage change is written to the audit log.
- **Reopening** restores the lead's status from before the outcome, falling back to *Estimate sent*.

## Dashboard

- **Sales Pipeline:**
  - **Board:** a column per stage with count, total and weighted value. Cards show the customer, value, expected close date (overdue in red) and owner. Drag a card to another stage; the opportunity page offers the same move without a mouse.
  - **List:** sortable and filterable, including closed opportunities.
  - **Results:** win rate, value won, average days to close and losses by reason for a chosen period.
  - Headline figures: open value, weighted forecast, closing this month. Plus a *Mine / Everyone* filter.
- **Opportunity page:**
  - a stage bar to move between stages, and *Mark won* / *Mark lost* / *Reopen*
  - editable details, the customer, property and source lead
  - the timeline with a quick log form
- **New opportunity:** pick a customer by search, then a property, title, service, value, stage and expected close date. It is also offered from the customer page, which lists the customer's opportunities.
- **Lead page:** the Convert dialog gains *Add to the sales pipeline*. A lead in the pipeline shows a Pipeline card instead of the status control.
- **Settings → Pipeline stages** (owners and administrators): add, rename, reorder, set probabilities, deactivate.
- **Dashboard home:** a pipeline card with open value, weighted forecast and what closes this month.

## Estimates (from Milestone 6)

An opportunity can have estimates ([ESTIMATES.md](ESTIMATES.md)):

- issuing one sets an open opportunity's value to the proposal total, until an estimate is accepted, and can move it to a chosen stage;
- accepting one wins the opportunity, and its lead follows. The value is the sum of the opportunity's accepted estimates; a second accepted estimate must be confirmed as additional work (Milestone 7, [PROJECTS.md](PROJECTS.md#several-accepted-estimates-on-one-opportunity)).

The opportunity page lists its estimates, and estimate events appear on its timeline.

## Not in this milestone

- Custom fields and several pipelines (for example a separate one for maintenance contracts).
- Reason lists edited from Settings. Loss reasons are the fixed list shared with leads.
- Manual ordering of cards within a stage. Cards are ordered by expected close date.
- Estimates attached to opportunities: Milestone 6.
