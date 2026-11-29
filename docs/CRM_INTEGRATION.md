# CRM Integration

Since Milestone 3, the Growth Engine **is** the CRM. Website enquiries go straight into the lead inbox (`/admin/leads`), with their photos and marketing attribution. This page covers how to connect it to other tools and how to move older data in.

## 1. Webhook for new leads (no code)

Set `LEAD_WEBHOOK_URL` (and optionally `LEAD_WEBHOOK_SECRET`) in `.env`. Every new **website** lead is POSTed as:

```json
{ "event": "lead.created", "lead": {
    "id": "…", "createdAt": "…", "updatedAt": "…", "status": "new",
    "source": "instagram", "sourceName": "Instagram", "campaign": "Spring Kitchens",
    "name": "…", "email": "…", "phone": "…", "location": "…", "renovationType": "…",
    "budget": "…", "timeline": "…", "description": "…", "consentAt": "…",
    "attachments": [ { "id": "…", "originalName": "…", "mimeType": "image/jpeg", "size": 123456 } ],
    "consultationAt": null, "estimateAmount": null, "nextFollowUpAt": null, "notes": [] } }
```

- **Compatible with earlier automations.** The field names match the payload sent before Milestone 3, so existing Zapier, Make or n8n flows keep working. `sourceName` and `campaign` are new, and `source` is now the lead source's key (`website`, `instagram`, …).
- Use it for alerts (email or text the team) or to copy leads elsewhere. Verify the `X-Webhook-Secret` header on the receiving side.
- The request's IP address and user agent are never sent. Photos stay on the server; staff view them in the dashboard.
- A failing webhook never loses a lead. The lead is stored first, and the failure is logged.

## 2. Tracking links for marketing

Every campaign under **Marketing & Lead Sources → Campaigns** has a ready-made link:

```
https://your-domain.com/?utm_source=<source key>&utm_campaign=<campaign code>
```

Use it in ads, social posts, newsletters and QR codes. The website remembers the campaign for 30 days, in the visitor's own browser only. Enquiries are then credited to that campaign and source automatically. Other `utm_*` parameters, `gclid` and `fbclid` are recorded too, and shown on the lead page.

## 3. Moving older leads in

- **JSON-file leads** (the retired `LEAD_STORAGE=json` setting) are imported with:

  ```bash
  npm run leads -- import-json                      # development; reads STORAGE_DIR/leads
  sudo -u velluto node /srv/velluto/app/apps/api/dist/leads.js import-json   # on the server
  ```

  It is safe to run more than once: leads already imported are skipped. Ids, notes and photos are kept.
- **Leads in PostgreSQL before Milestone 3** are converted automatically by migration `0003` (see [db/SCHEMA_CHANGELOG.md](../db/SCHEMA_CHANGELOG.md)).
- **Spreadsheets or another CRM:** there is no importer yet. Leads can be entered with **New lead** in the dashboard. A CSV import can be added if needed.

## Removed in Milestone 3

The interim `ADMIN_API_TOKEN` endpoints (`GET`/`PATCH /api/leads` with a bearer token) no longer exist. The same data is available to signed-in staff in the dashboard, with permissions and an activity history. If `ADMIN_API_TOKEN` is still set, the API logs a warning at start-up, and the line can be deleted from `.env`.

## For developers

- **Lead API:** signed-in endpoints under `/api/leads` and `/api/marketing`. See [LEADS.md](LEADS.md#api).
- **Notifications:** implement `LeadNotifier` in `apps/api/src/notifications/` (for example for SMS) and register it in `createNotifiers()`. Keep credentials in `.env`.

## Still to come

These arrive as Growth Engine modules (see [ROADMAP.md](ROADMAP.md)):

- Converting won leads into customers and projects (Milestones 4–7)
- Calendar-based consultation booking (Milestone 9)
- Outbound email through the business's own SMTP server (Milestone 11)
