# Identity and Access (Milestone 2)

How staff sign in to the Growth Engine, what each role may do, and how access is recorded. This document is the design for Milestone 2. The [architecture](ARCHITECTURE.md) gives the wider context.

## Goals

- Only staff with an account can use the dashboard and its API. The public website and its lead form stay public.
- Owners control who has access and at what level. Changes (role, disable, sign-out) take effect on the **next request**, not when a token expires.
- No third-party identity service, and no email server is needed yet. Email arrives in Milestone 11.
- Every security-relevant action is recorded in an append-only audit log.

## How people get access

```
Owner (first one, via server CLI)            Staff member
────────────────────────────────             ────────────
npm run users -- create-owner        ──►    one-time setup link  ──►  sets own password  ──►  signed in
Settings → Users → Invite user       ──►    one-time setup link  (shared by the owner, e.g. by text message)
Settings → Users → Reset password    ──►    one-time reset link
```

- **Nobody chooses another person's password.** Invites and resets produce a single-use link that expires in 72 hours (invites) or 24 hours (resets). The person opening it sets their own password. Creating a new link cancels any earlier unused one.
- The token travels in the URL **fragment** (`/admin/setup#token=…`). Browsers never send fragments to servers or in `Referer` headers, so the token stays out of Nginx logs.
- **Recovery.** Someone with shell access to the server can always run `npm run users -- reset-link --email …`. This is how a locked-out owner gets back in.

## Roles and permissions

Roles are fixed in code (`packages/shared/src/auth.ts`), so the API and the dashboard share one definition. Each later module adds its own permissions to this table.

| Permission | Owner | Administrator | Sales | Project manager | Field crew | Bookkeeper |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| Sign in, manage own password and sessions | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `users:read`: see staff accounts | ✓ | ✓ | | | | |
| `users:manage`: invite, edit, disable, reset, sign out | ✓ | ✓¹ | | | | |
| `audit:read`: read the audit log | ✓ | ✓ | | | | |

¹ Administrators cannot change, disable or reset an **owner**, and cannot make anyone an owner.

Guard rails, enforced by the API:

- There is always at least one active owner. The last one cannot be demoted or disabled.
- Nobody can change their own role or disable themselves.
- Disabling a user or changing their role signs them out everywhere immediately.

## Sessions

| Property | Value |
| --- | --- |
| Token | 32 random bytes in an `HttpOnly`, `SameSite=Lax` cookie. In production the cookie is `Secure` and `__Host-`-prefixed, so **sign-in requires HTTPS**. |
| Storage | Only a SHA-256 hash of the token is stored (`sessions` table), so a copy of the database cannot be used to sign in. |
| Lifetime | Ends after 8 hours without activity, and 24 hours after sign-in regardless (company policy, [DECISIONS.md](DECISIONS.md)). Configurable with `SESSION_IDLE_HOURS` and `SESSION_MAX_DAYS`. |
| Rotation | Every sign-in creates a fresh session and ends the one the browser had before. |
| Revocation | Sign out; "sign out of other devices"; password change (ends the other sessions); an admin's "sign out everywhere"; disable; role change. |
| Activity | `last_seen_at` is updated at most once every 5 minutes, to avoid a database write on every request. Expired sessions are purged hourly. |

## Sign-in protection

- **Password hashing.** scrypt from Node's built-in `crypto` module (N=2¹⁵, r=8, p=3; 32 MiB, about 200 ms per hash), with a random 16-byte salt. This is one of OWASP's recommended scrypt settings. The architecture document originally planned Argon2id; scrypt was chosen because it needs no native add-on, so it adds no build step on Windows and no extra dependency. Parameters are stored with each hash, so they can be raised later and old hashes upgrade on the next sign-in.
- **Password policy** (NIST SP 800-63B style): 12 to 128 characters, not a common password, and not built from the person's email or name. There are no composition rules and no forced periodic changes. The same check runs in the browser and on the server.
- **Lockout.** 5 consecutive failures lock the account for 15 minutes. Separately, each IP address may make 20 sign-in attempts per 15 minutes.
- **No account probing.** Every failure gets the same message ("Email or password is incorrect"), and unknown emails take the same time as known ones (a decoy hash is computed).
- **CSRF.** Besides `SameSite=Lax`, every state-changing request to an authenticated endpoint must carry an `Origin` (or `Referer`) header matching the site, and must send JSON.

## Account policy

Company policy ([DECISIONS.md](DECISIONS.md#security-and-operations)):

- **One person, one account.** Owners and administrators have separate, personal accounts; nobody signs in with someone else's account, and credentials are never shared. Invitations and password resets use one-time setup links, so a password never needs to be passed on.
- **Owner and administrator are distinct.** The owner role is for the business's owners; day-to-day account administration uses administrator accounts. An owner who also administers uses their one owner account; no shared "admin" login exists.
- **Stronger authentication for privileged accounts.** Owners and administrators will sign in with a second step: a six-digit code from an authenticator app (TOTP, RFC 6238), with one-time recovery codes. Planned for Milestone 13, before go-live.
- **Session lifetime:** 8 hours idle, 24 hours at most (see [Sessions](#sessions)).

## Audit log

`audit_events` is **append-only**: database triggers reject `UPDATE`, `DELETE` and `TRUNCATE`. Each row records:

- when it happened
- who did it (user id and email, kept even if the email later changes)
- the action
- what it acted on
- the IP address and user agent
- details as JSON

Recorded actions in this milestone:

| Area | Actions |
| --- | --- |
| Sign-in | `auth.login.succeeded`, `auth.login.failed`, `auth.login.locked`, `auth.logout` |
| Own account | `account.password_changed`, `account.sessions_revoked` |
| Setup links | `auth.setup_completed` (invite accepted or password reset) |
| User management | `user.created`, `user.updated` (with before and after values), `user.setup_link_created`, `user.sessions_revoked` |
| CLI | `cli.owner_created`, `cli.reset_link_created` |

A failed sign-in for an email that matches no account is recorded without the typed email, because people sometimes type a password into the email field.

## Data model (migration `0002_identity_access`)

| Table | Holds |
| --- | --- |
| `users` | id, email (unique, case-insensitive), full name, role, status (`invited` / `active` / `disabled`), password hash, failed-attempt counter, lock expiry, last sign-in, audit timestamps |
| `sessions` | token hash, user, created, last seen, idle and absolute expiry, IP, user agent |
| `user_tokens` | hashed single-use invite and reset tokens, with expiry and used time |
| `audit_events` | the append-only audit trail (above) |

Users are **never deleted**, only disabled, so their history stays intact. The foreign keys enforce this.

## API

| Method and path | Who | Purpose |
| --- | --- | --- |
| `POST /api/auth/login` | public (rate-limited) | Sign in with `{ email, password }` |
| `POST /api/auth/logout` | signed in | End this session |
| `GET /api/auth/session` | signed in | The current user, role and permissions |
| `POST /api/auth/password` | signed in | Change own password (ends the other sessions) |
| `POST /api/auth/sessions/revoke-others` | signed in | Sign out of other devices |
| `POST /api/auth/setup/inspect` | public (rate-limited) | Check a setup or reset token, and show whose it is |
| `POST /api/auth/setup/complete` | public (rate-limited) | Set a password with a token, then sign in |
| `GET /api/users` | `users:read` | List staff accounts |
| `POST /api/users` | `users:manage` | Invite a user (returns a one-time setup token) |
| `PATCH /api/users/:id` | `users:manage` | Change name, email, role or status |
| `POST /api/users/:id/setup-link` | `users:manage` | New invite or reset link |
| `POST /api/users/:id/revoke-sessions` | `users:manage` | Sign the user out everywhere |
| `GET /api/audit-events` | `audit:read` | Audit log, newest first, paged |

The interim bearer-token lead endpoints (`ADMIN_API_TOKEN`) were replaced in Milestone 3 by the signed-in lead API ([LEADS.md](LEADS.md)).

## Dashboard

- **Sign-in page** and **set-password page**, styled to the brand.
- Every other route requires a session. Without one, the dashboard redirects to sign-in and returns to the requested page afterwards.
- A user menu in the top bar holds *My account* and *Sign out*.
- **Settings & Users:**
  - *Users*: list, invite, edit, disable or enable, reset link, sign out everywhere
  - *Audit log*
  - *My account*: profile, change password, sign out of other devices
- The dashboard hides what a role can't use, but the API enforces every check regardless.
