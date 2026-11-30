# Customers and Properties (Milestone 4)

This document designs **Customer Management** (module 3): one record per client, with the properties where work happens, the leads that brought them in, and a single history. Estimates, projects and payments in later milestones hang off these records.

## Goals

- Turn a lead into a customer in one step, without retyping, and without creating duplicates.
- One customer can have several **properties**: a primary home and a condo, or a landlord's rentals. That supports property maintenance programmes.
- Show everything known about a customer in one place:
  - contact details and properties
  - their leads (past and present)
  - one combined timeline of calls, notes and changes
- Customers are never deleted, only archived, so history and future invoices stay intact.

## Concepts

| Concept | What it is |
| --- | --- |
| **Customer** | The person or business the company works for. **Individual** (a homeowner) or **business** (a property manager, landlord or builder). Each has a short human number, `C-1001`, for estimates and invoices later. |
| **Property** | An address where work happens. It has a label ("Home", "Ocean Ave rental"), access notes (gate code, parking, pets) and a **maintenance plan**: none, quarterly, semi-annual or annual. One property can be the **primary**. |
| **Lead → customer** | A lead links to one customer, and optionally one of that customer's properties. The lead keeps its own history. A customer can have many leads, for example a repeat client returning for a bathroom after their kitchen. |

## Converting a lead

From the lead page, choose **Convert to customer**. The dialog:

1. **Looks for existing customers** with the same email or phone number and offers to link the lead to one of them. This is how repeat clients and duplicate enquiries end up together.
2. Otherwise **creates a new customer**, prefilled from the lead: name, email, phone, and the lead's source as the customer's original source.
3. Optionally **adds a property**, prefilled from the lead's location, or links one of the existing customer's properties.

Conversion can happen at any stage. Typically it happens when a consultation is booked or the job is won. The lead page suggests it once a lead is marked won. Conversion appears on both timelines: "Converted to customer C-1001" on the lead, and "Lead linked" on the customer.

Merging two existing customers is **not** in this milestone. Possible duplicates are flagged on the customer page so staff can spot them, and merging can follow if it's needed.

## Permissions

| Permission | Owner | Administrator | Sales | Project manager | Field crew | Bookkeeper |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| `customers:read`: see customers, properties and history | ✓ | ✓ | ✓ | ✓ | | ✓ |
| `customers:write`: create, edit, add properties, log activity, archive | ✓ | ✓ | ✓ | ✓ | | |

- Converting a lead needs both `leads:write` and `customers:write`.
- **Field crew** get access through the jobs assigned to them when projects and scheduling arrive (Milestones 7 and 9), not to the whole customer list.

## Data model (migration `0004_customers`)

| Change | Detail |
| --- | --- |
| New `customers` | Number (`C-1001`…), kind, name, company name, email (stored lower-case), phone plus generated `phone_digits`, secondary phone, preferred contact (phone, text or email), billing address, status (`active`/`archived`), account owner, original source, created by, timestamps. An email or a phone is required. |
| New `properties` | Customer, label, address line 1 and 2, city, state (default `FL`), ZIP (validated), access notes, maintenance plan and start date, primary flag (at most one active primary per customer), archived flag |
| New `customer_activities` | Append-only timeline: `created`, `note`, `call`, `email`, `meeting`, `updated`, `lead_linked`, `property_added`, `property_updated` |
| `leads` | Adds `customer_id` and `property_id`. The `lead_activities` kinds gain `converted`. |

## API

| Method and path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/customers` | `customers:read` | List with search (name, company, email, phone digits, address), status and maintenance-plan filters, and paging |
| `GET /api/customers/matches?email=&phone=` | `customers:read` | Existing customers with that email or phone (for conversion and new-customer checks) |
| `GET /api/customers/owners` | `customers:read` | People who can own a customer account (roles with `customers:write`) |
| `POST /api/customers` | `customers:write` | Create, optionally with a first property and a note |
| `GET /api/customers/:id` | `customers:read` | The customer, properties, linked leads, combined history and possible duplicates |
| `PATCH /api/customers/:id` | `customers:write` | Edit details, change the owner, archive or restore |
| `POST /api/customers/:id/activities` | `customers:write` | Log a note, call, email or meeting |
| `POST /api/customers/:id/properties` | `customers:write` | Add a property |
| `PATCH /api/customers/:id/properties/:propertyId` | `customers:write` | Edit, make primary, or archive a property |
| `POST /api/leads/:id/convert` | `leads:write` + `customers:write` | Link the lead to a new or existing customer, and optionally a property |

**Combined history:** the customer's own activities plus every activity of its linked leads, newest first. Each entry is labelled with the lead it came from.

### Rules the API enforces

- **Matching:** emails match ignoring case; phone numbers match on their last ten digits, so `+1 (561) 555-0123` and `561.555.0123` agree. Fewer than seven digits never match.
- **Business customers** need a business name. `name` is then the contact person.
- **Primary property:** a customer's first property becomes primary unless told otherwise. Making another primary clears the old one. Archiving the primary hands it to the oldest remaining property.
- **Conversion:**
  - A lead links to one customer, once. A second attempt answers `409` and names the customer.
  - It can't be linked to an archived customer, or to another customer's property.
  - A new customer takes the lead's source. Its owner is the lead's owner if they can still own customers; otherwise it is the person converting.
  - Everything happens in one transaction: if any part is refused, nothing is saved.
- **Validation errors** for nested fields are keyed by path, for example `property.postalCode` or `customer.email`.
- **History** returns the newest 500 entries. From Milestone 5 it also includes the customer's opportunities' activity, labelled with the opportunity, and the customer page lists their opportunities ([PIPELINE.md](PIPELINE.md)).

## Dashboard

- **Customers list:**
  - search, plus active, archived and maintenance-plan filters
  - each row shows the primary address, the number of properties and any open leads
  - a **New customer** button that warns about likely duplicates as you type
- **Customer page:**
  - number, kind and tap-to-call, text and email buttons
  - contact details (editable), properties with maintenance plans and map links
  - linked leads with status and value
  - the combined history with a quick log form, and possible duplicates
- **Lead page:** a **Customer** card that links to the customer, or offers **Convert to customer** (with a prompt once the lead is won).
