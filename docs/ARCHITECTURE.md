# Velluto Growth Engine — Architecture

The Growth Engine is Velluto Interiors' self-hosted business platform. It has two user interfaces, the **public website** and the **private CRM dashboard**, both served by **one Express API** backed by **one PostgreSQL database**, on a Linux VPS the business owns. It does not depend on a hosted CRM, auth provider or database service.

This document describes the target architecture and the decisions behind it. [ROADMAP.md](ROADMAP.md) lists the milestones, [IDENTITY_ACCESS.md](IDENTITY_ACCESS.md) details sign-in and permissions, and [../db/SCHEMA_CHANGELOG.md](../db/SCHEMA_CHANGELOG.md) records every schema change.

## 1. Starting point

Before Milestone 1 the repository held a single-package, production-ready marketing site:

- a React 18 + Vite 7 + Tailwind 3 website with 20+ SEO-optimised pages and a consultation form with photo uploads
- an Express 4 API with a validated lead intake endpoint (honeypot, rate limit, magic-byte image checks), token-protected admin endpoints, a JSON-file or PostgreSQL lead repository and a webhook notifier
- a one-command Ubuntu VPS installer (`deploy/setup-vps.sh`) that deploys `main` and applies `db/schema.sql`

Milestone 1 keeps all of this working and moves it into a monorepo without changing it. The built website is byte-for-byte identical before and after the move. The existing `leads` table becomes the first migration, written so that a database where `db/schema.sql` was already applied upgrades in place.

## 2. Runtime topology

```
                    ┌──────────────────────── Linux VPS ─────────────────────────┐
 Browser ── HTTPS ──► Nginx (TLS, gzip, body limits)                             │
                    │   │                                                        │
                    │   ▼                                                        │
                    │  Node.js · Express API (one process, port 3001)            │
                    │   ├── /api/*      REST API (JSON)                          │
                    │   ├── /admin/*    CRM dashboard SPA  (apps/admin/dist)     │
                    │   └── /*          public website SPA (apps/web/dist)       │
                    │        │                                                   │
                    │        ├──► PostgreSQL 16 (localhost only)                 │
                    │        └──► STORAGE_DIR (uploads, outside the web root)    │
                    │                                                            │
                    │  systemd: velluto.service · velluto-backup.timer (nightly) │
                    └────────────────────────────────────────────────────────────┘
```

One process serves everything, on one origin:

- **Same-origin session cookies.** The dashboard at `/admin` and the API at `/api` share an origin. Session cookies can be `HttpOnly; Secure; SameSite=Lax` and the API needs no CORS.
- **Simple operations.** One systemd unit, one port, one Nginx site and one log stream.
- **Independent bundles.** The website and the dashboard are separate Vite apps, so no CRM code or API shape reaches public visitors and each app has its own HTML, CSP and caching rules.

Static assets come from Express with immutable caching for hashed files. If traffic grows, Nginx can serve `apps/*/dist` directly without changing the code.

## 3. Repository layout (npm workspaces)

```
.
├── apps/
│   ├── api/                 @velluto/api    Express REST API, the only backend
│   │   ├── src/
│   │   │   ├── server.ts        process entry: config → pool → listen → graceful shutdown
│   │   │   ├── app.ts           createApp(deps): middleware, routes, static hosting, errors
│   │   │   ├── config/          zod-validated environment (fails fast on bad config)
│   │   │   ├── db/              pg pool, health probe, migration engine and CLI
│   │   │   ├── lib/             logger (pino), project paths
│   │   │   ├── middleware/      request logging, 404, central error handler
│   │   │   ├── routes/          health, leads (one router per module)
│   │   │   ├── domain/          models and validation schemas
│   │   │   ├── repositories/    data access (SQL lives here, not in routes)
│   │   │   └── notifications/   outbound notifiers (log, webhook, …)
│   │   ├── test/                Vitest + Supertest
│   │   └── build.mjs            esbuild bundle → dist/server.js, dist/migrate.js
│   ├── web/                 @velluto/web    public website (React + Vite), served at /
│   └── admin/               @velluto/admin  CRM dashboard (React + Vite), served at /admin
├── packages/
│   ├── shared/              @velluto/shared isomorphic TypeScript: form options, API contracts
│   └── brand/               @velluto/brand  design tokens + Tailwind preset (black · gold · teal)
├── db/
│   ├── migrations/          NNNN_description.sql, forward-only, applied in order
│   └── SCHEMA_CHANGELOG.md  plain-English record of every schema change
├── deploy/                  VPS installer, systemd units, Nginx config, backup script
├── docs/                    architecture, roadmap, deployment, database, content guide
├── docker-compose.yml       optional local PostgreSQL for development
└── .env.example             every environment variable, documented
```

### Module boundaries

| Package | May import | Must not import |
| --- | --- | --- |
| `apps/web`, `apps/admin` | `@velluto/shared`, `@velluto/brand`, browser libraries | `apps/api`, Node built-ins |
| `apps/api` | `@velluto/shared`, Node libraries | `apps/web`, `apps/admin` |
| `packages/shared` | `zod` only | Node or DOM APIs, any app |
| `packages/brand` | nothing | everything |

`@velluto/shared` holds what the browser and the server must agree on: form option lists, field limits, and the request and response types of the REST API. The website's consultation form and the API validator already share their option lists this way, so they cannot drift apart.

Workspace packages publish TypeScript source (`exports → ./src/index.ts`). Vite compiles them for the browser, `tsx` runs them in development, and esbuild inlines them into the API's production bundle, so they need no separate build step.

## 4. Backend design

### Request pipeline

```
request → helmet (CSP, HSTS…) → pino-http (request id, timing) → body parser (size-limited)
        → router → [auth → RBAC → zod validation → repository → response]
        → 404 handler → central error handler (logs with request id; generic message to client)
```

- **Validation.** Every request body, query and parameter is parsed with zod at the edge of the route. Handlers only see typed, validated data.
- **Errors.** Routes throw or call `next(err)`. The central handler logs the full error with the request id and returns `{ error, requestId }`. Stack traces, SQL and file paths never reach clients. An `HttpError` class carries deliberate 4xx responses.
- **Logging.** pino writes structured JSON in production (journald collects it) and readable output in development. Every line carries the request id, which is also returned in the `X-Request-Id` header. Authorization headers, cookies and passwords are redacted.
- **Configuration.** `config/env.ts` validates `process.env` once at start-up with zod. A missing or malformed value stops the process with a clear message. All environment-specific values and all secrets come from `.env`, never from source.

### Health checks

| Endpoint | Purpose | Healthy | Unhealthy |
| --- | --- | --- | --- |
| `GET /api/health/live` | The process is up (systemd, uptime monitors) | `200` | n/a |
| `GET /api/health` | Readiness, including a timed `SELECT 1` against PostgreSQL | `200 {"status":"ok"}` | `503 {"status":"degraded"}` |

Responses include the service name, version, uptime and per-check latency. They never include hostnames, connection strings or error text.

### Data access

- **Driver.** `pg` with one shared connection pool. SQL is written by hand, parameterised, and lives only in repositories. This keeps queries reviewable and avoids an ORM's hidden behaviour. If the module count makes it worthwhile, a typed query builder (Kysely) can be added later behind the same repositories.
- **Conventions for new tables.** `uuid` primary keys (`gen_random_uuid()`), `timestamptz` audit columns (`created_at`, `updated_at`), money as `bigint` **cents** (no floating point), status columns guarded by `CHECK` constraints, and foreign keys with explicit `ON DELETE` behaviour.
- **Transactions.** Multi-table writes, for example converting a lead into a customer and a project, must run in one transaction. A `withTransaction(fn)` helper arrives with the first module that needs one.

### Migrations

- Plain SQL files in `db/migrations/`, named `NNNN_description.sql`, applied in order by a small built-in runner (`apps/api/src/db/migrator.ts`). The runner has no third-party dependency and works on Windows and Linux.
- The `schema_migrations` table records each version, its SHA-256 checksum, when it was applied and how long it took.
- Each migration runs in its own transaction. A failure rolls back that migration and stops the run. A file can opt out with `-- migrate:no-transaction`, for example for `CREATE INDEX CONCURRENTLY`.
- A PostgreSQL advisory lock stops two deployments from migrating at the same time.
- **Forward-only.** An applied migration is never edited: the runner refuses to start if a checksum changes. Corrections ship as a new migration. Rollback means restoring the pre-deploy backup, which the deploy script takes automatically.
- Each migration gets an entry in `db/SCHEMA_CHANGELOG.md` in the same commit.

Commands: `npm run db:migrate`, `npm run db:status` and `npm run db:new -- <name>`.

### Authentication and authorisation

Milestone 2 implements the design below; [IDENTITY_ACCESS.md](IDENTITY_ACCESS.md) has the details.

- **Sessions, not JWTs.** An opaque random session id goes in a `__Host-` prefixed `HttpOnly; Secure; SameSite=Lax` cookie. Only a SHA-256 hash of the id is stored in a `sessions` table, so a leaked database cannot be used to hijack sessions. Sessions expire when idle and after an absolute lifetime, and can be revoked, so "sign out everywhere" and account disable take effect immediately.
- **Passwords.** scrypt hashing from Node's built-in crypto module (chosen over Argon2id to avoid a native add-on; see IDENTITY_ACCESS.md), a login rate limit per IP, account lockout, and generic login errors that don't reveal whether an account exists.
- **CSRF.** SameSite cookies plus an `Origin` check on every state-changing request.
- **RBAC.** Users have a role (`owner`, `admin`, `sales`, `project_manager`, `field`, `bookkeeper`), and roles map to permissions such as `leads:read` and `payments:write`. Routes declare `requirePermission('payments:write')`. The API enforces every check; the dashboard only hides what a user cannot use.
- **Audit log.** Sign-ins, permission changes and changes to money or customer records are written to an append-only `audit_events` table.
- The interim `ADMIN_API_TOKEN` bearer endpoints were removed in Milestone 3, when the session-based lead module replaced them.

## 5. Front-end design

| | Public website (`apps/web`) | CRM dashboard (`apps/admin`) |
| --- | --- | --- |
| Base path | `/` | `/admin/` |
| Audience | Prospective clients, search engines | Staff only |
| Rendering | SPA with per-page SEO tags and JSON-LD | SPA, `noindex`, never cached by proxies |
| Style | Editorial luxury: Cormorant Garamond + Jost | Dense, legible UI: Inter (tabular numbers) + Cormorant accents |
| Data | `POST /api/leads` only | The whole REST API, with session cookies |

**Brand system (`@velluto/brand`).** One Tailwind preset defines the palette for both apps:

| Token | Role |
| --- | --- |
| `onyx` (black) | Surfaces, sidebar, page background |
| `gold` | Brand mark, primary actions, active navigation, key figures |
| `teal` (marine → aqua) | Secondary accent: status, informational states, data visualisation |
| `ivory` | Text on dark surfaces |
| `champagne` | Soft highlights |

The colour pairs used for text meet WCAG AA contrast on onyx: gold is about 7:1 and aqua teal about 5.8:1. The dashboard self-hosts its fonts through `@fontsource`, so it makes no third-party requests.

**Dashboard shell.** A collapsible sidebar groups the 13 modules (Overview, Sales, Operations, Engagement, Insights, Administration). It has a top bar and a content area. On phones the sidebar becomes a drawer. Each module gets its own route. Built modules will be lazy-loaded so the initial bundle stays small. Until a module is built, its route shows a branded placeholder naming its milestone.

## 6. Security baseline

- Helmet sets a strict CSP (`default-src 'self'`), `frame-ancestors 'none'`, `nosniff`, a referrer policy and HSTS (browsers apply HSTS only over HTTPS).
- Request bodies are size-limited, uploads are capped by count and size and checked by magic bytes, and uploads live outside any served directory.
- Secrets live only in `.env`, which git ignores and the installer sets to mode `600`. The repository holds only `.env.example`.
- PostgreSQL listens on localhost only. The application role owns only its own database.
- The firewall allows SSH, HTTP and HTTPS only. Unattended security upgrades are enabled.
- Dashboard responses send `X-Robots-Tag: noindex` and `Cache-Control: no-store`.

## 7. Testing strategy

| Layer | Tool | Runs |
| --- | --- | --- |
| API routes and middleware | Vitest + Supertest against `createApp()` with injected dependencies | `npm test` |
| Migration runner | Vitest against a **real** PostgreSQL in throwaway schemas | `npm test` when `TEST_DATABASE_URL` is set, otherwise skipped with a notice |
| Configuration | Vitest (valid and invalid environments) | `npm test` |
| Dashboard components | Vitest + Testing Library + jsdom | `npm test` |
| Types | `tsc --noEmit` per workspace | `npm run typecheck` |

`createApp()` takes its dependencies (database probe, repositories, notifiers) as arguments, so tests never need to patch modules.

## 8. Backups and recovery

- **Nightly** `pg_dump --format=custom` from a systemd timer (`deploy/backup-db.sh`), compressed, checked to be readable, and written to `/var/backups/velluto` (root only, mode `600`). Fourteen daily and eight weekly copies are kept.
- **Before every deploy**, the installer takes an extra dump before running migrations.
- **Uploads** (`STORAGE_DIR`) are archived alongside the dump.
- **Off-site copy**: on-server backups don't survive the loss of the server. Copy them nightly to storage the business controls (a second VPS, a NAS, or an object store) with `rsync` or `rclone`. Each Velluto install must choose and configure its own destination. See [DEPLOYMENT.md](DEPLOYMENT.md#backups).
- **Restores** use `pg_restore` and are documented step by step. Do a test restore at least once a quarter.

## 9. Dependencies

Runtime dependencies are limited to well-established open-source libraries: Express, `pg`, zod, helmet, express-rate-limit, multer, pino, React, React Router and lucide-react. No hosted SaaS is needed to run, develop or test the platform. Optional integrations (lead webhook, and later SMTP email) are off unless configured.

## 10. Extending the platform

To add a module (for example Customers):

1. `npm run db:new -- create_customers`, write the SQL, and add an entry to `db/SCHEMA_CHANGELOG.md`.
2. Put the domain types and zod schemas in `apps/api/src/domain/`, and the request and response types the dashboard uses in `@velluto/shared`.
3. Write a repository in `apps/api/src/repositories/` and a router in `apps/api/src/routes/` with permission checks, then mount it in `app.ts`.
4. Add tests in `apps/api/test/`.
5. Add the dashboard pages in `apps/admin/src/modules/<module>/` and set the module's status in `apps/admin/src/modules.ts`.
