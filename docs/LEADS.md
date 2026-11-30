# Leads and Lead Sources (Milestone 3)

This document designs two modules: **Lead Management** (module 2) and **Marketing & Lead Sources** (module 11). Every enquiry, from the website or taken by phone, lands in one inbox. Staff own and follow up each one, and the business can see which channels and campaigns bring work.

## Goals

- Website consultation requests appear in the dashboard immediately, with their photos.
- Staff can log leads that arrive by phone, referral, walk-in or event.
- Every lead has an owner, a status, a follow-up date and a full activity timeline.
- Every lead records where it came from: a source (Instagram, referral, …) and optionally a campaign. Campaign spend gives cost per lead and return on spend.
- Leads are stored only in PostgreSQL. The interim token API and the JSON-file store are retired.

## Lead lifecycle

The existing statuses stay the same, so there is no retraining and no data rewrite. Their meaning is now fixed:

| Status | Meaning | Open? |
| --- | --- | :-: |
| `new` | Arrived, nobody has responded yet | ✓ |
| `contacted` | First contact made | ✓ |
| `consultation_scheduled` | Site visit or showroom consultation booked | ✓ |
| `estimate_sent` | Estimate or proposal delivered | ✓ |
| `won` | Signed. The lead page then suggests converting it to a customer ([CUSTOMERS.md](CUSTOMERS.md)); projects follow in Milestone 7 | |
| `lost` | Did not proceed; **a reason is required** (price, timing, chose competitor, out of area, no response, other) | |
| `archived` | Spam, duplicates, tests: kept for the record, excluded from reports | |

Every change to status, owner, follow-up date or details is written to the lead's **activity timeline**, alongside the notes, calls, emails and meetings staff log.

From Milestone 5, a lead added to the **sales pipeline** no longer has its status changed by hand. It follows its opportunity: won, lost (with the same reason) or reopened. See [PIPELINE.md](PIPELINE.md#leads-customers-and-opportunities).

## Where leads come from

### Website form (unchanged URL)

`POST /api/leads` keeps working exactly as before: multipart form, photos checked by their file signature, honeypot, rate limit. The changes:

- The website records **first-party attribution**:
  - the `utm_*` parameters, `gclid` and `fbclid`
  - the external referrer
  - the landing page

  It stores them in `localStorage` for 30 days (the most recent campaign visit wins) and sends them with the form. Nothing goes to third parties. If the data is missing or malformed, it is ignored; it never blocks a submission.
- **Source resolution** for website leads:
  1. If `utm_campaign` matches a campaign's **code**, the lead gets that campaign and the campaign's source.
  2. Otherwise, if `utm_source` matches a source's **key** (for example `instagram`), the lead gets that source.
  3. Otherwise the source is **Website**.

### Staff entry

Staff record walk-ins, calls, referrals and show contacts with a short form. A lead needs only a name and an email or phone number. Everything else is optional.

## Lead sources and campaigns

- **Sources** are channels: the place a lead came from. Defaults are seeded:
  - Website, Referral, Repeat client
  - Google Search, Google Business Profile
  - Instagram, Facebook, Houzz, Nextdoor
  - Showroom / walk-in, Home show / event, Yard sign, Other

  Owners and administrators can rename sources, reorder them, retire them and add new ones. The `website` source is permanent, because the form relies on it.
- **Campaigns** are specific efforts within a source, for example "Spring kitchen promo – Instagram". Each has an optional date range and **spend**. Its **code** is what goes in `utm_campaign`, so links like `…?utm_source=instagram&utm_campaign=spring-kitchens` attribute leads automatically.
- **Report:** leads, won, conversion rate and won value, by source and by campaign, for a chosen period. Campaigns also show cost per lead (spend ÷ leads) and return on spend (won value ÷ spend). Archived leads are excluded.

Full business analytics (revenue, profitability) arrive in Milestone 12. These numbers answer the marketing question now.

## Permissions

New permissions, added to the shared role matrix:

| Permission | Owner | Administrator | Sales | Project manager | Field crew | Bookkeeper |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| `leads:read`: see the inbox, leads and photos | ✓ | ✓ | ✓ | ✓ | | |
| `leads:write`: create, update, assign and log activity | ✓ | ✓ | ✓ | | | |
| `marketing:read`: see sources, campaigns and the report | ✓ | ✓ | ✓ | | | ✓ |
| `marketing:manage`: edit sources and campaigns, including spend | ✓ | ✓ | | | | |

Leads can be assigned to any active user whose role has `leads:write`. Anyone with `leads:read` can also list sources and campaigns, so lead pages can show and filter by them. The report itself still needs `marketing:read`.

## Data model (migration `0003_leads_and_sources`)

| Change | Detail |
| --- | --- |
| New `lead_sources` | key (stable code), name, active, sort order. Seeded with the defaults above. |
| New `campaigns` | source, name, unique code, optional dates, spend in **cents**, notes, active |
| New `lead_activities` | append-only timeline: kind (`created`, `note`, `call`, `email`, `meeting`, `status_changed`, `assigned`, `updated`), body, author, details |
| `leads.source` (text) → `source_id` | Existing rows map to **Website** |
| `leads.notes` (JSON array) → `lead_activities` | Each existing note becomes a `note` activity with its original timestamp |
| `leads.estimate_amount` (numeric) → `estimated_value_cents` | Money is stored in whole cents everywhere |
| New lead columns | `owner_user_id`, `campaign_id`, `created_by`, `lost_reason`, `attribution` (JSON), `phone_digits` (generated, for search and duplicate checks) |
| Relaxed lead columns | location, service, budget, timeline, description, consent and email become optional (staff-entered leads). A check constraint still requires an email or a phone number. |

Leads are never deleted through the dashboard; they are archived. Soft deletion is the default by company policy ([DECISIONS.md](DECISIONS.md#leads-and-customers)). Photos stay in `STORAGE_DIR/uploads/<lead id>/` and are served only to signed-in users with `leads:read`.

## API

| Method and path | Permission | Purpose |
| --- | --- | --- |
| `POST /api/leads` | public (rate-limited) | Website form (unchanged) |
| `GET /api/leads` | `leads:read` | Inbox: filters (status, open, mine, unassigned, follow-up due, source, campaign, search), paging, counts by status |
| `GET /api/leads/summary` | `leads:read` | Counts for the dashboard home |
| `POST /api/leads/manual` | `leads:write` | Staff-entered lead |
| `GET /api/leads/:id` | `leads:read` | Lead, timeline and possible duplicates (same email or phone) |
| `PATCH /api/leads/:id` | `leads:write` | Status (and lost reason), owner, follow-up, consultation date, estimated value, details, source, campaign. Status changes answer `409` for a lead in the pipeline. |
| `POST /api/leads/:id/activities` | `leads:write` | Log a note, call, email or meeting |
| `GET /api/leads/:id/attachments/:attachmentId` | `leads:read` | A photo from the enquiry |
| `GET /api/leads/assignees` | `leads:read` | People a lead can be assigned to |
| `GET/POST/PATCH /api/marketing/sources` | `marketing:read` or `leads:read` / `marketing:manage` | Lead sources |
| `GET/POST/PATCH /api/marketing/campaigns` | `marketing:read` or `leads:read` / `marketing:manage` | Campaigns and spend |
| `GET /api/marketing/report?from=&to=` | `marketing:read` | Leads, won and conversion by source and campaign |

## Retired in this milestone

- **`ADMIN_API_TOKEN` endpoints** (`GET`/`PATCH /api/leads` with a bearer token) are replaced by the signed-in endpoints above. If the variable is set, the API warns that it is no longer used.
- **`LEAD_STORAGE=json`.** Leads always go to PostgreSQL. `npm run leads -- import-json` imports any JSON-file leads once; it skips leads already imported and keeps their photos.
- The **lead webhook** (`LEAD_WEBHOOK_URL`) stays, and its payload keeps its field names, so existing Zapier or Make automations continue to work.

## Dashboard

- **Lead Management:**
  - an inbox with status tabs and counts, filters (Mine, Unassigned, Follow-up due), search, and a mobile-friendly list
  - a lead page with tap-to-call and email links, photos, status and owner controls, follow-up date, attribution, possible duplicates, and the timeline with a quick log form
  - a Customer card on the lead page that links to the customer, or converts the lead (from Milestone 4; see [CUSTOMERS.md](CUSTOMERS.md#converting-a-lead))
  - a "New lead" form
- **Marketing & Lead Sources:** the report, plus source and campaign management, including campaign links ready to copy.
- **Dashboard home:** a leads card (new, unassigned, follow-ups due today or overdue).
