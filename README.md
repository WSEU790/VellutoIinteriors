# Velluto Growth Engine

The business platform for **Velluto Interiors LLC**, a luxury kitchen remodeling, custom cabinetry and interior renovation studio serving South Florida.

The repository holds three applications that share **one API and one PostgreSQL database**:

| App | What it is | Local URL | Production URL |
| --- | --- | --- | --- |
| `apps/web` | Public website: services, portfolio, service areas and the consultation form | http://localhost:5173 | `https://your-domain/` |
| `apps/admin` | Private CRM dashboard for staff | http://localhost:5174/admin/ | `https://your-domain/admin/` |
| `apps/api` | REST API and the only backend (Node.js, Express, PostgreSQL) | http://localhost:3001/api/health | `https://your-domain/api/…` |

**Status: Milestones 1–8 are complete.**

- **Foundation:** the API, migrations, health checks, logging, backups and tests.
- **Identity and access:** staff sign-in, roles, invitations and the audit log.
- **Leads and marketing:**
  - a lead inbox fed straight from the website form, with photos and campaign attribution
  - timelines, owners and follow-ups
  - lead sources and campaigns, with a cost-per-lead and return report
- **Customers and properties:**
  - one record per client (C-1001…), with their properties, maintenance plans and every linked lead
  - one-step lead conversion that finds repeat clients by email or phone
  - a combined history of the customer's and their leads' activity
- **Sales pipeline:**
  - a board of every job being sold, by configurable stage, with value and weighted forecast
  - win and loss tracking with reasons, and a results view
  - leads in the pipeline follow their opportunity's outcome, so the marketing report stays right
- **Estimates and proposals:**
  - estimates built from a catalogue of services, labor and materials, with optional upgrades and alternatives
  - exact totals with discounts and tax, and deposit, progress and final payment schedules
  - numbered revisions that can never be overwritten once issued (enforced by the database)
  - branded PDF proposals, and acceptance that wins the opportunity
- **Projects and operations:**
  - accepted estimates become projects that copy the accepted scope, upgrades and payment schedule; the estimate is never changed
  - milestones, tasks, installation visits with crew (double bookings flagged), materials and vendors
  - change orders documented and approved separately, reconciled with the original contract
  - payments, job costs, budgets and profitability; punch list and completion sign-off
  - field crew see only their own projects, without prices, and can report punch list items for approval
- **Invoices and statements:**
  - deposit, progress, final and change-order invoices drawn from the project's billing schedule, with gapless numbers (INV-1001…)
  - payments applied to invoices, with numbered receipts (RCT-1001…); nothing is entered twice
  - balances, overdue tracking and receivables aging
  - customer statements, and branded PDF invoices, receipts and statements

The remaining CRM modules follow milestone by milestone; see [docs/ROADMAP.md](docs/ROADMAP.md).

---

## Windows development setup

The steps below use **PowerShell**. Everything also works on macOS and Linux; use `cp` instead of `Copy-Item`.

### 1. Install the tools (once)

| Tool | Install | Check |
| --- | --- | --- |
| Node.js 22 LTS (20.19+ also works) | `winget install OpenJS.NodeJS.LTS` or the installer from [nodejs.org](https://nodejs.org) | `node -v` |
| Git | `winget install --id Git.Git -e` | `git --version` |
| PostgreSQL 16 | **Option A:** the Windows installer from [postgresql.org/download/windows](https://www.postgresql.org/download/windows/). Keep port 5432, include *Command Line Tools*, and note the `postgres` password you choose.<br>**Option B:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (`winget install Docker.DockerDesktop`) and the bundled `docker-compose.yml`. | `psql --version` or `docker --version` |

Close and reopen PowerShell after installing so the new commands are on your `PATH`.

> **"running scripts is disabled on this system"** when you run `npm`? Allow locally created scripts for your user once:
> `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`

### 2. Get the code and install dependencies

```powershell
git clone https://github.com/WSEU790/VellutoIinteriors.git
cd VellutoIinteriors
npm install
Copy-Item .env.example .env
```

`.env` (at the repository root) configures every app. Git ignores it, so never commit it.

### 3. Set up PostgreSQL

You need two databases: `velluto` for the app and `velluto_test`, a disposable database for the automated tests.

**Option A: native PostgreSQL.** Choose a development password, then run the following (psql asks for the `postgres` password you set during installation):

```powershell
& "C:\Program Files\PostgreSQL\16\bin\psql.exe" -U postgres -c "CREATE ROLE velluto LOGIN PASSWORD 'choose-a-dev-password';" -c "CREATE DATABASE velluto OWNER velluto;" -c "CREATE DATABASE velluto_test OWNER velluto;"
```

In `.env`, replace `CHANGE_ME` in `DATABASE_URL` and `TEST_DATABASE_URL` with that password.

**Option B: Docker.** Start Docker Desktop, then:

```powershell
docker compose up -d db
```

This creates both databases. In `.env`, replace `CHANGE_ME` in `DATABASE_URL` and `TEST_DATABASE_URL` with `velluto_dev_only` (or set your own `POSTGRES_DEV_PASSWORD` before the first start).

### 4. Create the tables

```powershell
npm run db:migrate
```

### 5. Start everything

```powershell
npm run dev
```

This starts the API, the website and the dashboard together, with hot reload. Open:

- Website: http://localhost:5173
- Dashboard: http://localhost:5174/admin/ (shows the sign-in page; create your account in step 6. Once you're signed in, the *System status* panel should show **All systems operational**)
- API health: http://localhost:3001/api/health

Press `Ctrl+C` to stop all three.

### 6. Create your owner account

The dashboard requires sign-in. While `npm run dev` is running, open a **second** PowerShell window in the same folder:

```powershell
npm run users -- create-owner --email you@example.com --name "Your Name"
```

This prints a one-time link (`http://localhost:5174/admin/setup#token=…`). Open it, choose a password, and you're signed in as the owner. From then on, invite colleagues in **Settings & Users**. Each invite gives you a link to send them, and they choose their own password. Roles and permissions are explained in [docs/IDENTITY_ACCESS.md](docs/IDENTITY_ACCESS.md).

### 7. Check your work

```powershell
npm run typecheck   # strict TypeScript across all workspaces
npm test            # API, migration and dashboard tests
npm run build       # production build of all three apps
npm start           # serves the built website, dashboard and API on http://localhost:3001
```

`npm test` runs the PostgreSQL migration tests when `TEST_DATABASE_URL` is set. Otherwise it skips them and says so.

---

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | API (:3001), website (:5173) and dashboard (:5174) with hot reload |
| `npm run dev:api` / `dev:web` / `dev:admin` | Start one app on its own |
| `npm test` | All automated tests |
| `npm run typecheck` | TypeScript checks for every workspace |
| `npm run build` | Typecheck, then build `apps/web/dist`, `apps/admin/dist` and `apps/api/dist` |
| `npm start` | Run the production build (the API also serves both front ends) |
| `npm run db:migrate` | Apply pending database migrations |
| `npm run db:status` | List applied and pending migrations and any integrity problems |
| `npm run db:new -- <name>` | Create the next migration file, e.g. `npm run db:new -- create_customers` |
| `npm run users -- create-owner --email … --name "…"` | Create an owner account and print its one-time setup link |
| `npm run users -- reset-link --email …` | Print a new setup or password-reset link for an account (recovery) |
| `npm run users -- list` | List staff accounts, roles and status |
| `npm run leads -- import-json` | One-time import of leads saved by the retired JSON-file store (safe to re-run) |
| `npm run images` / `npm run sitemap` | Regenerate the website's sample illustrations or its sitemap and robots.txt |

## Repository layout

```
apps/
  api/        Express REST API: config, db (pool, migrations), middleware, routes, domain, repositories
  web/        public website (React + Vite + Tailwind)
  admin/      CRM dashboard (React + Vite + Tailwind), served at /admin
packages/
  shared/     TypeScript shared by browser and server: form options, API contracts
  brand/      brand tokens and Tailwind preset: black · gold · marine teal
db/
  migrations/ numbered SQL migrations (the schema's source of truth)
  SCHEMA_CHANGELOG.md  why each schema change was made
deploy/       VPS installer, systemd units, Nginx config, backup script
docs/         architecture, roadmap, deployment, CRM integration, content guide
```

## Database changes

Every schema change is a numbered SQL file in `db/migrations/` plus an entry in [db/SCHEMA_CHANGELOG.md](db/SCHEMA_CHANGELOG.md), committed together. Migrations are forward-only, and an applied file must never be edited. The full workflow and rules are at the top of the changelog.

## Troubleshooting (Windows)

| Problem | Fix |
| --- | --- |
| `psql` is not recognised | Use the full path shown above, or add `C:\Program Files\PostgreSQL\16\bin` to your `PATH`. |
| `password authentication failed` | Check the password in `DATABASE_URL`. URL-encode special characters in it, for example `@` as `%40` and `#` as `%23`. |
| `ECONNREFUSED 127.0.0.1:5432` | PostgreSQL isn't running. Start the *postgresql-x64-16* service (Services app) or `docker compose up -d db`. |
| `Port 5173 is already in use` (or 5174, 3001) | Find the process with `Get-NetTCPConnection -LocalPort 5173 \| Select-Object OwningProcess`, then `Stop-Process -Id <id>`. |
| Docker reports port 5432 is taken | A native PostgreSQL is using it. Set `POSTGRES_DEV_PORT=5433` in `.env` and use port 5433 in both database URLs. |
| Build stops with `NODE_ENV=development is set` | Remove that line from `.env`. It would make Vite produce slow development bundles. |
| `Invalid environment configuration` | The message names each bad variable in `.env`. Fix them and restart. |
| Dashboard shows *Degraded* | The API is running but cannot reach PostgreSQL. Check that the database is running and that `DATABASE_URL` is correct. |
| A setup link says it is invalid or expired | Links work once and expire (72 hours for invites, 24 for resets), and creating a new link cancels the old one. Make a new one with `npm run users -- reset-link --email …`. |
| `Too many attempts` when signing in | Each IP address gets 20 sign-in attempts per 15 minutes, and an account locks for 15 minutes after 5 wrong passwords. Wait, or restart `npm run dev` to reset the per-IP counter locally. |

Line endings are handled automatically: `.gitattributes` keeps files LF-terminated on Windows too, which the server scripts and migration checksums rely on.

## Website content

- **Sample imagery.** Images in `apps/web/public/images/samples/` are generated illustrations, labelled as samples. Replace them with real photography before launch. See [docs/CONTENT_GUIDE.md](docs/CONTENT_GUIDE.md).
- **No invented business facts.** The phone number, email and Instagram link come from `VITE_PUBLIC_*` values in `.env` and are hidden when blank. Rebuild after changing them.
- Set `SITE_URL` and `VITE_SITE_URL` to the real domain before a production build. Canonical URLs, Open Graph tags and the sitemap use them.

## Production

The platform runs on a Linux VPS the business owns: Nginx in front of one Node.js process, with PostgreSQL on the same server, and nightly backups. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). **Nothing is deployed to production without explicit approval.**

## Documentation

- [Architecture](docs/ARCHITECTURE.md): design, module boundaries, security and testing
- [Roadmap](docs/ROADMAP.md): milestones and the order modules are built in
- [Identity and access](docs/IDENTITY_ACCESS.md): sign-in, roles, permissions, sessions and the audit log
- [Leads and lead sources](docs/LEADS.md): the lead lifecycle, attribution, campaigns and the marketing report
- [Customers and properties](docs/CUSTOMERS.md): customer records, properties, lead conversion and the combined history
- [Sales pipeline](docs/PIPELINE.md): opportunities, stages, the forecast, and how leads follow their opportunity
- [Estimates and proposals](docs/ESTIMATES.md): the catalogue, versions, calculations, PDF proposals and acceptance
- [Projects and operations](docs/PROJECTS.md): projects from accepted estimates, change orders, payments, costs and completion
- [Invoices and statements](docs/INVOICES.md): invoices, payment allocation, receipts, overdue tracking and statements, and how they reconcile
- [Decisions](docs/DECISIONS.md): approved business decisions and policies, and where each is applied
- [Schema changelog](db/SCHEMA_CHANGELOG.md): every database change and how to make one
- [Deployment](docs/DEPLOYMENT.md): VPS setup, updates, backups and restores
- [CRM integration](docs/CRM_INTEGRATION.md): the lead webhook, campaign tracking links and importing older leads
- [Content guide](docs/CONTENT_GUIDE.md): replacing imagery and editing website content
