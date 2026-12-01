# Deployment (VPS)

Target: Ubuntu 22.04 or 24.04 on a VPS the business controls, running Node.js 22, PostgreSQL, Nginx and systemd.

> **Approval required.** Production deployments happen only with the business owner's explicit approval. The installer deploys the `main` branch, so merging to `main` and then running it is a production release.

## What runs on the server

```
Nginx :80/:443 (TLS)  ──►  velluto.service: node apps/api/dist/server.js  (127.0.0.1:3001)
                              ├── /api/*    REST API
                              ├── /admin/*  dashboard  (apps/admin/dist)
                              └── /*        website    (apps/web/dist)
                           PostgreSQL (localhost only)  ·  uploads in /srv/velluto/storage
velluto-backup.timer  ──►  nightly backup to /var/backups/velluto
```

| Path | Contents |
| --- | --- |
| `/srv/velluto/app` | The code checkout and builds, owned by the `velluto` system user |
| `/srv/velluto/app/.env` | Configuration and secrets (mode `600`) |
| `/srv/velluto/storage` | Uploaded files (outside any served directory) |
| `/var/backups/velluto` | Database dumps and upload archives (root only, mode `700`) |

## Quick setup (recommended)

`deploy/setup-vps.sh` does everything in one command. It installs Node.js 22, PostgreSQL, Nginx, Certbot and the firewall. It clones and builds the code, creates `.env` (with a generated database password), backs up the database, applies migrations, runs the app under systemd, installs the nightly backup timer, and issues an HTTPS certificate.

1. **Point DNS at the server.** At your domain registrar, create an `A` record for `@` and another for `www`, both pointing to the VPS's IPv4 address.
2. **Run the script** over SSH:

   ```bash
   curl -fsSLO https://raw.githubusercontent.com/WSEU790/VellutoIinteriors/main/deploy/setup-vps.sh
   sudo bash setup-vps.sh --domain your-domain.com --email you@your-domain.com
   ```

3. **Add your contact details.** Edit `/srv/velluto/app/.env` (`VITE_PUBLIC_PHONE`, `VITE_PUBLIC_EMAIL` and so on), then re-run the script.
4. **Create the first owner account** (once HTTPS is working):

   ```bash
   sudo -u velluto node /srv/velluto/app/apps/api/dist/users.js create-owner --email you@your-domain.com --name "Your Name"
   ```

   This prints a one-time link (`https://your-domain.com/admin/setup#token=…`, valid for 72 hours). Open it to choose your password. Invite everyone else from **Settings & Users** in the dashboard.

> **Sign-in requires HTTPS.** In production the session cookie is `Secure` (`__Host-` prefixed), so browsers only keep it over HTTPS. If the script skipped the certificate, fix DNS and re-run it before creating accounts.

Re-running the script is safe and is how you update. Each run:

1. pulls the latest code
2. rebuilds
3. **backs up the database**
4. applies pending migrations
5. restarts the service

It keeps `.env`, the database, uploads and the HTTPS setup. If DNS isn't pointing at the server yet, the script skips HTTPS and tells you; re-run it once DNS has updated.

### Upgrading to Milestone 8 (invoices and statements)

Re-running the script takes the usual backup, then applies three migrations:

- `0008_field_punch_items`: field crew can report punch list items for a project manager to approve.
- `0009_invoices`: adds invoices, payment allocations, receipts, billing settings and document numbering. Existing payments receive receipt numbers (`RCT-1001`…) in the order they were recorded, in a new table; the payments themselves don't change.
- `0010_invoice_total_check`: lets a draft hold only a credit while it is edited.

No existing rows change, and no new packages are needed. The rehearsal from Milestone 7 data compared every existing table before and after the upgrade and found them identical.

**Sessions.** The default lifetime is now 8 hours idle and 24 hours after sign-in (company policy). The `.env` made by the setup script doesn't set these values, so the new defaults apply after the restart. If you added `SESSION_IDLE_HOURS` or `SESSION_MAX_DAYS` to `.env` yourself, change them to `8` and `1`. Sessions that already exist keep the limit they were given at sign-in (up to 7 days under the old setting). To apply the new limit at once, sign everyone out; each person signs in again:

```bash
sudo -u postgres psql velluto -c "DELETE FROM sessions"
```

Afterwards:

- Set the default payment terms and any invoice or statement notes under **Payments & Deposits → Billing settings**. Until then invoices are due on receipt.
- Fill in the business address and license under **Estimates → Proposal settings**, if not already done; invoices, receipts and statements show them.
- Payments recorded before the upgrade show as credit on their project. Each is applied when the first invoices for that project are issued.

### Upgrading to Milestone 7 (projects and operations)

Re-running the script takes the usual backup, then applies migration `0007_projects`. It adds the project tables and their triggers, and widens one check on `opportunity_activities`. No existing data changes, and existing sessions stay valid. Nothing in `.env` changes and no new packages are needed.

Afterwards:

- Invite field crew under **Settings & Users** with the *Field crew* role. They only see projects they are on.
- Add the suppliers and subcontractors you order from under **Project Management → Vendors**.
- Milestone 6 set an opportunity's value to its latest accepted estimate. From Milestone 7 it is the sum of its accepted estimates. Values already stored are not recalculated; this query lists opportunities with more than one accepted estimate so an owner can review them:

  ```sql
  SELECT o.title, o.value_cents, sum(a.total_cents) AS accepted_cents
    FROM opportunities o
    JOIN estimates e ON e.opportunity_id = o.id
    JOIN estimate_versions v ON v.estimate_id = e.id AND v.status = 'accepted'
    JOIN estimate_acceptances a ON a.version_id = v.id
   GROUP BY o.id HAVING count(*) > 1;
  ```

### Upgrading to Milestone 6 (estimates and proposals)

Re-running the script takes the usual backup, then applies migration `0006_estimates`. It adds the estimate tables and their immutability triggers, a catalogue and one row of proposal settings. It also widens one check on `opportunity_activities`. No existing data changes, and existing sessions stay valid. `npm ci` installs the new PDF library (pdfkit) and the brand fonts; no system packages are needed.

Before issuing the first proposal, an owner should:

- fill in the business details under **Estimates → Proposal settings** (phone, email, address, license number);
- replace the sample terms with terms reviewed by the company's attorney, and confirm the default tax rate (0%) with the accountant;
- add the services, labor and materials priced most often under **Estimates → Catalogue**.

### Upgrading to Milestone 5 (sales pipeline)

Re-running the script takes the usual backup, then applies migration `0005_pipeline`. It only adds tables (stages, opportunities and their timeline) and seeds five stages; no existing data changes. Existing sessions stay valid. Nothing in `.env` changes.

Afterwards:

- Review the seeded stages under **Settings → Pipeline stages** and adjust names and probabilities to the business's own process.
- Existing customers' leads are not added to the pipeline automatically. Add the open ones from each lead's page (**Add to the sales pipeline**).
- Sales can work the pipeline; project managers and bookkeepers can view it. See [PIPELINE.md](PIPELINE.md#permissions).

### Upgrading to Milestone 4 (customers and properties)

Re-running the script takes the usual backup, then applies migration `0004_customers`. It adds new tables and two empty columns to `leads`, and changes no existing data. Existing sessions stay valid. Nothing in `.env` changes.

Afterwards, check staff roles: sales and project managers can create and edit customers, bookkeepers can view them, and field crew can't see them. See [CUSTOMERS.md](CUSTOMERS.md#permissions).

### Upgrading to Milestone 3 (leads and marketing)

Re-running the script takes the usual backup, then applies migration `0003_leads_and_sources`. The migration converts existing leads in place: notes become timeline entries, estimates move to whole cents, and every lead gets the **Website** source. It locks the `leads` table for a moment while it runs. Then:

- `LEAD_STORAGE` and `ADMIN_API_TOKEN` are no longer used. The app and the script warn about them, and both lines can be deleted from `.env`. The token-protected lead API is gone; staff use the dashboard.
- If the server ever used `LEAD_STORAGE=json`, import those leads once:

  ```bash
  sudo -u velluto node /srv/velluto/app/apps/api/dist/leads.js import-json
  ```

- Optionally add `BUSINESS_TIMEZONE=America/New_York` (the default) to `.env`. It decides when a follow-up counts as "due today".
- Give staff the right roles: sales can work leads, project managers can read them, and bookkeepers can see the marketing report. See [LEADS.md](LEADS.md#permissions).

### Upgrading a server installed before Milestone 1

Servers set up by the earlier version of the script upgrade in place by re-running it. Milestone 1 changes the following:

- The schema is managed by migrations. Migration `0001_baseline_leads` finds the existing `leads` table, leaves it and its data untouched, and is recorded as applied. A pre-deploy backup is taken first.
- The service now starts `apps/api/dist/server.js`. The script rewrites the systemd unit.
- `STATIC_DIR` in `.env` is no longer used. The app and the script warn about it, and the line can be deleted. Old build folders (`/srv/velluto/app/dist`, `server/dist`) are removed.
- The nightly backup timer is installed.
- The dashboard becomes reachable at `/admin/`. From Milestone 2 it requires sign-in. Migration `0002` adds the account tables. Create the first owner as in step 4 above.

## Manual setup (reference)

These are the steps the script automates.

```bash
# 1. Packages and user
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs nginx postgresql
sudo useradd --system --create-home --home-dir /srv/velluto velluto

# 2. Database
sudo -u postgres createuser velluto -P          # choose a strong password
sudo -u postgres createdb velluto -O velluto

# 3. Code, configuration and build (as the app user)
sudo -u velluto -i
git clone https://github.com/WSEU790/VellutoIinteriors.git app && cd app
cp .env.example .env && nano .env               # see "Production .env" below
npm ci
npm run build
node apps/api/dist/migrate.js up                # create or upgrade the schema
exit

# 4. Service, Nginx, HTTPS, backups
sudo cp /srv/velluto/app/deploy/velluto.service /etc/systemd/system/
sudo cp /srv/velluto/app/deploy/velluto-backup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now velluto velluto-backup.timer
sudo cp /srv/velluto/app/deploy/nginx.conf /etc/nginx/sites-available/velluto
sudo sed -i 's/your-domain.com/<actual-domain>/g' /etc/nginx/sites-available/velluto
sudo ln -s /etc/nginx/sites-available/velluto /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt-get install -y certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com -d www.your-domain.com
```

### Production `.env`

```
NODE_ENV=production
PORT=3001
HOST=127.0.0.1
LOG_LEVEL=info
DATABASE_URL=postgres://velluto:<password>@127.0.0.1:5432/velluto
BUSINESS_TIMEZONE=America/New_York
STORAGE_DIR=/srv/velluto/storage
TRUST_PROXY=loopback
CORS_ORIGINS=
SITE_URL=https://www.your-domain.com
VITE_SITE_URL=https://www.your-domain.com
```

`VITE_*` values are baked into the website at build time, so rebuild after changing them. The API validates `.env` at start-up and refuses to start with a clear message if a value is invalid. A production build may print *"NODE_ENV=production is not supported in the .env file"*. That message comes from Vite and is harmless.

## Operating the service

```bash
systemctl status velluto                     # is it running?
journalctl -u velluto -f                     # live logs (JSON lines, one per API request)
journalctl -u velluto -p warning --since today
curl -s localhost:3001/api/health            # 200 "ok", or 503 "degraded" if PostgreSQL is unreachable
curl -s localhost:3001/api/health/live       # 200 while the process runs (for uptime monitors)
sudo -u velluto -i -- bash -c 'cd app && node apps/api/dist/migrate.js status'
sudo -u velluto node /srv/velluto/app/apps/api/dist/users.js list     # staff accounts, roles and status
```

### Account recovery

Anyone with shell access to the server can issue a new one-time link for any account that isn't disabled. This is how a locked-out or forgetful owner gets back in:

```bash
sudo -u velluto node /srv/velluto/app/apps/api/dist/users.js reset-link --email you@your-domain.com
```

The link replaces the password and signs that person out everywhere. The action is recorded in the audit log as `cli.reset_link_created`. Locked accounts (5 wrong passwords) unlock by themselves after 15 minutes, or immediately once a reset link is used.

Every API response carries an `X-Request-Id` header, and the same id is in that request's log line. Ask for it when someone reports an error.

**Uptime monitoring:** point an external monitor at `https://your-domain.com/api/health`. It returns `503` when the database is unreachable.

## Updating

Re-run the installer (above), or by hand:

```bash
sudo -u velluto -i
cd app && git pull && npm ci && npm run build && exit
sudo bash /srv/velluto/app/deploy/backup-db.sh --label predeploy
sudo -u velluto -i -- bash -c 'cd app && node apps/api/dist/migrate.js up'
sudo systemctl restart velluto
```

<a id="backups"></a>

## Backups

| What | When | Where | Kept |
| --- | --- | --- | --- |
| Database (`pg_dump` custom format, compressed and checked to be readable) plus uploaded files (`tar.gz`) | Nightly at about 03:15 US Eastern (`velluto-backup.timer`) | `/var/backups/velluto/nightly` | 14 |
| The same, as Sunday copies | Weekly | `/var/backups/velluto/weekly` | 8 |
| The same, before migrations | Every deploy | `/var/backups/velluto/predeploy` | 10 |

```bash
sudo systemctl start velluto-backup                    # back up now
journalctl -u velluto-backup -n 30 --no-pager          # result of the last run
systemctl list-timers velluto-backup.timer             # next scheduled run
sudo bash /srv/velluto/app/deploy/backup-db.sh --label manual   # ad-hoc copy in /var/backups/velluto/manual
```

Retention is configurable with `KEEP_NIGHTLY`, `KEEP_WEEKLY`, `KEEP_PREDEPLOY` and `KEEP_MANUAL`.

### Off-site copies (required for real protection)

Backups on the same server don't survive the loss of that server. Copy `/var/backups/velluto` off the server every night to storage the business controls: a second VPS, a NAS at the office, or an S3-compatible bucket. For example, with `rsync` over SSH from a root cron job or a systemd timer:

```bash
rsync -a --delete /var/backups/velluto/ backup-user@backup-host:/backups/velluto/
```

Lead and customer data is personal information. Keep off-site copies encrypted (for example, an encrypted disk on the target, or `rclone` with a `crypt` remote) and restrict who can access them. **The off-site target isn't configured yet. It must be chosen before go-live.**

### Encrypted off-site backups (design)

Company policy requires encrypted off-site copies ([DECISIONS.md](DECISIONS.md#security-and-operations)). Setting them up is part of Milestone 13; this is the agreed design.

- **Encrypt before anything leaves the server.** Each nightly and weekly file is encrypted with [`age`](https://age-encryption.org) to a public recipient key. The server holds only the public key; the private key is kept offline by two people (an owner and an administrator, for example in their password managers). A compromised server can therefore send new backups but can't read old ones.
- **Copy to storage the business controls:** a second VPS or a NAS over SSH (`rsync` with a key restricted to one directory), or an S3-compatible bucket with `rclone`. Where the target supports it, use append-only access or object lock, so the web server can't delete or overwrite earlier copies.
- **Schedule and retention.** A systemd timer runs after `velluto-backup` and uploads only encrypted files. The target keeps the same 14 nightly and 8 weekly copies, plus 12 monthly copies.
- **Checks.** The upload verifies each file's checksum after copying and fails loudly in the journal (and with an alert once email exists, Milestone 11). Each quarter, someone restores the latest off-site copy into a scratch database to prove that it decrypts and loads.
- **Configuration** lives in `/etc/velluto/backup.env` on the server (target, public key), never in the repository. No new hosted service is needed beyond the storage itself.

### Restoring the database

```bash
sudo systemctl stop velluto
sudo -u postgres dropdb velluto
sudo -u postgres createdb -O velluto velluto
sudo -u postgres pg_restore --no-owner --role=velluto -d velluto /var/backups/velluto/nightly/velluto-db-YYYYMMDDTHHMMSSZ.dump
sudo systemctl start velluto
curl -s localhost:3001/api/health
```

To restore uploaded files:

```bash
sudo tar -xzf /var/backups/velluto/nightly/velluto-files-<stamp>.tar.gz -C /srv/velluto/storage
sudo chown -R velluto:velluto /srv/velluto/storage
```

To roll back a bad release, check out the previous commit, rebuild, and restore the matching `predeploy` dump. Migrations are forward-only, so the backup is the rollback.

**Test a restore at least once a quarter**: restore into a scratch database (`createdb velluto_restore_check`) and spot-check the data, so you know the backups work before you need them.
