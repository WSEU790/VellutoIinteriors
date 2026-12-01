# Business decisions

Decisions the business has made about how the platform works, newest first. Each one says where it is applied, or which milestone applies it. The documents linked from here describe the behaviour in detail.

## 2026-11-30: after the Milestone 7 review

### Projects

| # | Decision | Status |
| --- | --- | --- |
| 1 | **Change orders do not increase the original sales opportunity's value.** Sales reporting stays separate from approved additional project work: the opportunity keeps the value of its accepted estimates, and the project carries the revised contract. | In place since Milestone 7 ([PROJECTS.md](PROJECTS.md#several-accepted-estimates-on-one-opportunity)) |
| 2 | **Approved change orders may move the target completion date** by their schedule impact. Project managers can override the date; every change is in the project trail and, for the target date, also in the audit log. | Applied: the override entry `project.target_date_changed` in the audit log |
| 3 | **Default project milestones:** Initial consultation and measurements · Design and scope approval · Contract and deposit received · Materials ordered · Site preparation · Materials delivered · Installation in progress · Final walkthrough and punch list · Project completion and sign-off. | Applied to new projects. Existing projects keep their milestones. |
| 4 | **Field crew may submit punch-list items** on projects they are assigned to. Project managers keep approval and resolution authority: a submitted item waits for approval (or rejection with a reason), and only a project manager closes or cancels punch items. | Applied (migration `0008_field_punch_items`) |
| 5 | **Change-order terms need review by a Florida attorney** before production use. | Open until the review: required before go-live |

### Brand

| # | Decision | Status |
| --- | --- | --- |
| 6 | **Velluto Interiors is an independent company.** "Designs By Julio" does not appear in branding, public website content, proposal and change-order branding or other customer-facing material, unless a legal disclosure requires it. | Checked: no such references in the website, dashboard, PDFs or documentation. The word remains only in the password blocklist (passwords containing it are refused), which is not customer-facing. |

### Leads and customers

| Policy | Status |
| --- | --- |
| Pantry and laundry services are offered on the website inquiry form. | Applied: *Pantry Design and Organization* and *Laundry Room Design* |
| A lead's status stays synchronized with its opportunity. | In place since Milestone 5 ([PIPELINE.md](PIPELINE.md#leads-customers-and-opportunities)) |
| Customers can be merged, and leads reassigned to another customer, with an audit record. | Scheduled: Milestone 13 |
| Leads are soft-deleted by default (archived, kept on record). | In place: leads are archived, never deleted. A permanent removal for privacy requests would be a separate, owner-only action if it is ever needed. |

### Security and operations

| Policy | Status |
| --- | --- |
| Sessions end after **8 hours idle** and **24 hours** after sign-in at most. | Applied as the defaults (`SESSION_IDLE_HOURS=8`, `SESSION_MAX_DAYS=1`). The server's `.env` doesn't set them, so they apply on upgrade; sessions already open keep their earlier limit unless everyone is signed out ([DEPLOYMENT.md](DEPLOYMENT.md#upgrading-to-milestone-8-invoices-and-statements)). |
| Privileged accounts (owners and administrators) use stronger authentication. | Scheduled: two-step sign-in (an authenticator app code) for owners and administrators, Milestone 13 ([IDENTITY_ACCESS.md](IDENTITY_ACCESS.md#account-policy)) |
| Owner and administrator accounts are separate, personal accounts. Credentials are never shared. | Policy, recorded in [IDENTITY_ACCESS.md](IDENTITY_ACCESS.md#account-policy). Every account belongs to one person already; the setup links make sharing unnecessary. |
| Database backups are copied off-site, encrypted. | Designed: [DEPLOYMENT.md](DEPLOYMENT.md#encrypted-off-site-backups-design). Set up before go-live (Milestone 13). |
| Business contact details and tax settings stay unset until confirmed. | In place: proposal contact details start empty and the default tax rate is 0% until confirmed. Nothing is invented. |
