# Estimates and Proposals (Milestone 6)

This document designs **Estimates and Proposals** (module 5): priced proposals for a customer's job, built from a reusable catalogue, issued as branded PDF proposals, revised without ever losing what the customer saw, and accepted with a full record. Projects (Milestone 7) start from accepted estimates, and payments (Milestone 8) collect against their payment schedules.

## Goals

- An estimate belongs to an **opportunity** in the sales pipeline, and through it to the **customer** and property. Issuing and accepting move the opportunity along automatically.
- Build estimates quickly:
  - pick reusable **services, labor and materials** from a catalogue, or add **custom lines**;
  - offer **optional upgrades** and **alternative configurations**.
- **Exact money:** integer cents throughout, one calculation shared by the server, the dashboard and the PDF, with explicit rounding rules.
- Payment terms the business uses: **deposit, progress payments, final payment**.
- **Nothing issued is ever overwritten.** Every revision is kept; issued and accepted versions are frozen by the database itself, not just the application.
- A **premium PDF proposal** that looks like Velluto Interiors.
- **Acceptance tracking:** who accepted, when, how, and which options they chose.
- A **complete audit trail** of every estimate.

## Concepts

| Concept | What it is |
| --- | --- |
| **Catalogue item** | A reusable priced item: a **service** (e.g. "Kitchen design and space planning"), **labor** (e.g. "Cabinet installation, per hour") or **material** (e.g. "Quartz countertop, per sq ft"). It has a unit, a unit price and whether it is taxable. Catalogue items are deactivated, never deleted. |
| **Estimate** | The proposal document for one job: a number (`E-1001`), a title, its opportunity and customer. It holds one or more **versions**. An opportunity can have several estimates (for example kitchen and closets separately). |
| **Version** | One revision of the estimate: its content, prices and terms. Version 1 starts as a **draft**. Issuing **freezes** it. Any later change is a new version (2, 3…) copied from the latest one. |
| **Section** | A titled group of lines inside a version: *Included* (in the price), *Optional upgrades* (the customer may add any), or *Choose one* (alternative configurations; exactly one is chosen, one is proposed by default). |
| **Line** | Description, quantity (up to three decimals), unit, unit price, taxable flag, and its source: a catalogue item (copied, so later catalogue price changes never alter an estimate) or a custom line. |
| **Payment schedule** | Ordered payments: an optional **deposit** (first), any number of **progress** payments ("On cabinet delivery"), and a **final** payment (last) that is always the remaining balance. Each non-final payment is a percentage of the total or a fixed amount. |
| **Acceptance** | The customer's approval of one issued version, recorded by staff: signer name, method (signed proposal, email, in person, phone), date and time, the options they chose, and the resulting totals and payment amounts, frozen. |

### Version lifecycle

```
draft ──issue──▶ issued ──accept──▶ accepted   (final; the opportunity is won)
  ▲                │  └──decline──▶ declined
  │                └── a newer version is issued ──▶ superseded
  └──── revise (copies the latest version into a new draft) ────┘
```

- Only a **draft** can be edited, and there is at most one draft per estimate.
- **Issuing:**
  - checks the version is complete;
  - snapshots the customer, property and business details, so the PDF of an issued version never changes;
  - freezes the totals;
  - marks the previously issued version *superseded*.
- **Accepted is final.** At most one version per estimate can be accepted, and an accepted estimate can't be revised. Work added after acceptance becomes a change order in Milestone 7.
- **Expiry:** each issued version has a *valid until* date. Accepting after it requires an explicit override, recorded in the trail.
- **Mistakes:**
  - a revision draft can be discarded;
  - an estimate that was never accepted can be **voided** with a reason. It stays on record, read-only and hidden from the default list.
  - Nothing is deleted.

### Calculation

All amounts are integer cents, and every rounding step rounds half up to the cent.

1. **Line amount** = quantity × unit price.
2. **Subtotal** = the sum of the selected lines: every *Included* line, the chosen line of each *Choose one* section, and each chosen *Optional upgrade*.
3. **Discount**: none, a percentage of the subtotal, or a fixed amount (never more than the subtotal).
4. **Tax** = tax rate × (taxable subtotal − its proportional share of the discount). Only taxable lines are taxed.
5. **Total** = subtotal − discount + tax.
6. **Payments**: each percentage payment is that share of the total, and fixed payments are as entered. The final payment is the balance, so the schedule always adds up to the total exactly. A schedule whose other payments exceed the total can't be issued.

The PDF shows the proposed configuration's total, each upgrade's price, and each alternative's difference from the proposed choice. Acceptance recomputes everything with the customer's choices and freezes the result.

### How estimates move the opportunity

| Event | Opportunity | Lead (via the pipeline, Milestone 5) |
| --- | --- | --- |
| Estimate created | Must be open or won; a lost opportunity must be reopened first | — |
| Version issued | Value becomes the estimate total (if open and nothing is accepted yet); optionally moved to a chosen stage (the dashboard proposes the "Estimate sent" stage) | — |
| Version accepted | Won. Its value is the **sum of its accepted estimates**. A second accepted estimate must be confirmed as additional work (`additionalWork: true`), otherwise the API answers `409` and names the estimate already accepted (from Milestone 7, see [PROJECTS.md](PROJECTS.md#several-accepted-estimates-on-one-opportunity)) | Won, with the same value, so the marketing report counts it |
| Version declined | Stays open: the estimate can be revised | — |

Each of these is also written to the opportunity's timeline, so it appears in the customer's combined history.

## Permissions

| Permission | Owner | Administrator | Sales | Project manager | Field crew | Bookkeeper |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| `estimates:read`: see estimates, versions, PDFs and the catalogue | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `estimates:write`: create, edit drafts, issue, revise, record acceptance or decline, void | ✓ | ✓ | ✓ | | | |
| `estimates:manage`: catalogue prices and proposal settings (terms, defaults, business details) | ✓ | ✓ | | | | |

Every rule is enforced by the API. The dashboard only hides what a role can't use.

## Data model (migration `0006_estimates`)

| Change | Detail |
| --- | --- |
| New `estimate_settings` (one row) | Business name, tagline, address, phone, email, website, license number; default tax rate, validity days, terms and payment schedule |
| New `catalog_items` | Kind (service/labor/material), optional code, name, description, unit, unit price (cents), taxable, active |
| New `estimates` | Number (`E-1001`…), opportunity, customer, title, void details, created by, timestamps |
| New `estimate_versions` | Estimate, version number, status (`draft`/`issued`/`superseded`/`accepted`/`declined`), title, introduction, terms, property, valid until, tax rate (basis points), discount (kind, value, label), frozen totals, a snapshot of customer, property and business details, and issued/declined/superseded details. One draft and one accepted version per estimate at most. |
| New `estimate_sections`, `estimate_items`, `estimate_payments` | A version's content: sections (included, optional, choice), lines, and payment schedule |
| New `estimate_acceptances` | Append-only: one per accepted version, with signer, method, time, chosen lines, frozen totals and payment amounts, and who recorded it |
| New `estimate_events` | Append-only trail per estimate: created, draft saved (with totals before and after), issued, revised, accepted, declined, draft discarded, voided, PDF generated. Each entry records the person, IP address and browser. |
| `opportunity_activities.kind` | Adds `estimate_issued`, `estimate_accepted`, `estimate_declined` |

**Database-enforced immutability:**

- A trigger on `estimate_versions` lets a version that has left *draft* change only its status, and only along the lifecycle above. Its content and totals can't change, and it can't be deleted.
- Triggers on sections, lines and payments refuse any insert, update or delete for a version that is not a draft.
- Acceptances and events reject `UPDATE` and `DELETE`.

These hold even for a bug in the API or someone with database access running a stray `UPDATE`.

Key money and approval events (issued, accepted, declined, voided, catalogue and settings changes) are also written to the central audit log shown under Settings.

## API

| Method and path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/catalog` | `estimates:read` | Catalogue items: search, kind filter, include inactive |
| `POST /api/catalog`, `PATCH /api/catalog/:id` | `estimates:manage` | Add, edit, deactivate |
| `GET /api/estimates/settings` | `estimates:read` | Proposal defaults and business details |
| `PUT /api/estimates/settings` | `estimates:manage` | Change them |
| `GET /api/estimates` | `estimates:read` | List with status, opportunity, customer and search filters |
| `POST /api/estimates` | `estimates:write` | Create for an opportunity: a draft version 1 with the default terms, tax rate, validity and payment schedule |
| `GET /api/estimates/:id` | `estimates:read` | The estimate, its versions (with totals) and its event trail |
| `GET /api/estimates/:id/versions/:n` | `estimates:read` | One version in full, with calculated totals and acceptance |
| `PUT /api/estimates/:id/draft` | `estimates:write` | Save the draft (the whole document) |
| `DELETE /api/estimates/:id/draft` | `estimates:write` | Discard a revision draft |
| `POST /api/estimates/:id/issue` | `estimates:write` | Validate and freeze the draft; update the opportunity |
| `POST /api/estimates/:id/revise` | `estimates:write` | New draft copied from the latest version |
| `POST /api/estimates/:id/accept` | `estimates:write` | Record acceptance of the issued version with the customer's choices; win the opportunity |
| `POST /api/estimates/:id/decline` | `estimates:write` | Record a decline with a reason |
| `POST /api/estimates/:id/void` | `estimates:write` | Void an estimate that was never accepted |
| `GET /api/estimates/:id/versions/:n/pdf` | `estimates:read` | The proposal PDF (drafts carry a DRAFT watermark) |

`GET /api/opportunities/:id` gains the opportunity's estimates.

## PDF proposal

The PDF is generated on the server with **pdfkit** (open source, pure JavaScript): no browser, no outside service, and it works the same on the VPS. It embeds the website's typefaces, **Cormorant Garamond** for display and **Jost** for text. US Letter, printable on white paper.

- **Cover:** the Velluto monogram and letter-spaced wordmark, "Proposal" in large light serif, the project title, client and property, the proposal number, revision and date, and fine champagne-gold rules.
- **Introduction**, then each **section** as a clean table: description, quantity, unit price and amount, using tabular figures.
  - Optional upgrades show their price.
  - Alternatives show *Included* or the difference (+$4,200 / −$800).
- **Investment summary:** subtotal, discount, tax and total in a gold-ruled panel, then the **payment schedule** with amounts.
- **Terms and conditions**, then an **acceptance page**: checkboxes for upgrades and alternatives, and signature and date lines for the client and for Velluto Interiors.
- Every page has a running header with the proposal number and a footer with contact details and "Page 2 of 6".
- Watermarks and stamps:
  - drafts carry a **DRAFT** watermark;
  - superseded versions are marked **SUPERSEDED**;
  - accepted versions carry an **ACCEPTED** stamp with the signer, date and chosen options.

Colours follow the brand tokens: onyx text, champagne gold `#b89a64` for rules and accents, marine teal only for small status details.

## Dashboard

- **Estimates & Proposals:**
  - **list:** number, title, customer, status (Draft, Issued, Accepted, Declined, Expired, Void) and total, with filters;
  - **Catalogue** tab;
  - **Proposal settings** tab (owners and administrators).
- **Estimate page:**
  - a version selector and the event trail;
  - **Draft:**
    - an editor for sections and lines (add from the catalogue or custom, reorder, mark upgrades and alternatives);
    - discount, tax, payment schedule, introduction and terms;
    - a live totals panel using the same calculation as the server;
    - a checklist of what still blocks issuing.
  - **Issued:** a read-only proposal view, *Download PDF*, *Record acceptance* (tick the customer's choices with a live total), *Record decline*, *Revise*.
  - **Accepted:** the acceptance record and the frozen totals.
- **Opportunity page:** an Estimates card with *New estimate*.

## Notes from the build

- **An estimate's title** follows the title of its latest saved draft, so lists show the current proposal title.
- **On screens narrower than 1536px**, the editor's totals become a bar pinned to the bottom of the window, so the editor gets the full width.
- **Fonts:** the PDF embeds the latin and latin-ext subsets of both typefaces and switches automatically, so names like Łukasz print correctly. Characters outside Latin scripts (for example Chinese) are not covered.
- **A draft's PDF** previews with today's customer and business details. An issued version always prints the snapshot taken when it was issued.

## Implementation steps

Each step leaves the application runnable and tested.

1. This design.
2. Migration `0006` with immutability triggers, changelog, and an upgrade test from a Milestone 5 database.
3. Shared calculation and validation, with unit tests for rounding, discounts, tax, options, alternatives and payment schedules.
4. API: catalogue, settings, estimates and versioning, issue, revise, accept, decline, void, opportunity integration and the audit trail. Integration tests against PostgreSQL, including direct-SQL attempts to change issued versions.
5. PDF generation, with tests that read the generated PDF's text back, plus a visual review.
6. Dashboard, with tests.
7. Verification: the full test suite, the production build, a browser run on the production build (including the downloaded PDF), an upgrade rehearsal from Milestone 5 data, documentation, and the report.

## Not in this milestone

- **Customers accepting online** through a secure link. This needs email delivery (Milestone 11). Until then, staff record acceptance, typically from a signed PDF.
- E-signatures, and attaching the signed PDF (file storage arrives in Milestone 10).
- Estimate templates, margins and costs (job costing belongs with projects and analytics), and multiple tax rates on one estimate.
- Change orders after acceptance (Milestone 7).
