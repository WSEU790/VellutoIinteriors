# CRM Integration

The site captures leads through its own API and stores them durably. Three integration paths are ready, from simplest to most complete.

## 1. Webhook (no code)

Set `LEAD_WEBHOOK_URL` (and optionally `LEAD_WEBHOOK_SECRET`) in `.env`. Every new lead is POSTed as:

```json
{ "event": "lead.created", "lead": { "id": "…", "createdAt": "…", "status": "new", "name": "…", "email": "…", "phone": "…",
  "location": "…", "renovationType": "…", "budget": "…", "timeline": "…", "description": "…", "attachments": [ … ], "notes": [] } }
```

Point it at Zapier, Make, n8n or a CRM's inbound webhook to create contacts or deals and to send email alerts. Verify the `X-Webhook-Secret` header on the receiving side. Request metadata (IP address, user agent) is never sent.

## 2. Admin API (interim)

These bearer-token endpoints are a stop-gap. They are replaced by session-authenticated, role-checked endpoints when staff sign-in (Milestone 2) and lead management (Milestone 3) arrive.

Set `ADMIN_API_TOKEN` to a long random value. Then:

```bash
curl -H "Authorization: Bearer $TOKEN" https://your-domain.com/api/leads?status=new
curl -X PATCH -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"status":"consultation_scheduled","consultationAt":"2027-01-15T15:00:00Z","note":"Site visit booked"}' \
  https://your-domain.com/api/leads/<id>
```

Updatable fields: `status`, `consultationAt`, `estimateAmount`, `nextFollowUpAt`, `note` (appended to the notes history).

The statuses are `new`, `contacted`, `consultation_scheduled`, `estimate_sent`, `won`, `lost` and `archived`.

## 3. Custom notifier or repository (code)

- **Email notifications:** implement `LeadNotifier` in `apps/api/src/notifications/` (for example with an SMTP library or a transactional email provider) and register it in `createNotifiers()`. Keep credentials in `.env`.
- **Direct CRM sync:** implement a notifier that calls the CRM's API. Alternatively, implement `LeadRepository` if the CRM should be the system of record.
- **PostgreSQL:** the `leads` table (migration `db/migrations/0001_baseline_leads.sql`) is indexed for status, follow-up and email queries. Use `LEAD_STORAGE=postgres`; the JSON-file store is deprecated. Customers, opportunities, estimates and activities arrive as CRM modules (see [ROADMAP.md](ROADMAP.md)).

## Not yet implemented

These arrive as Growth Engine modules (see [ROADMAP.md](ROADMAP.md)):

- Lead inbox in the staff dashboard (Milestone 3). The dashboard shell itself is live at `/admin/` from Milestone 1.
- Calendar-based consultation booking (Milestone 9)
- Outbound email through the business's own SMTP server (Milestone 11)

The data model and API are shaped to add each one without breaking changes.
