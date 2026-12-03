# Authentication & Authorisation

## Model

- **Whitelist-first.** No self sign-up. An admin adds an email to
  `allowed_emails` (via `/admin/residents` or CSV import) with a role
  (`resident` / `admin` / `superadmin`) and optionally a flat.
- **OTP over email.** There is _no_ clickable magic link. On login the user
  types their email; if it exists in `allowed_emails` with `revoked_at IS NULL`,
  the API emails a 6-digit OTP valid for 15 minutes.
- **Silent no-op for unknown emails.** Non-whitelisted addresses receive no
  code and the API still returns `200 { ok: true }` — this prevents
  enumeration of registered residents.

## Flow

```
   Browser                  API (Fastify)                       DB
      │  POST /api/auth/request-otp {email}          │           │
      │───────────────────────────────────────────▶  │           │
      │                                              │ SELECT    │
      │                                              │  allowed_ │
      │                                              │  emails   │
      │                                              │─────────▶ │
      │                                              │ ◀─────────│
      │                                              │ INSERT    │
      │                                              │  otp_codes│
      │                                              │─────────▶ │
      │                                              │ send mail │
      │  200 { ok: true }                            │           │
      │◀─────────────────────────────────────────────│           │
      │                                              │           │
      │  POST /api/auth/verify-otp {email, otp}      │           │
      │───────────────────────────────────────────▶  │           │
      │                                              │ verify +  │
      │                                              │ mark      │
      │                                              │ consumed  │
      │                                              │ upsert    │
      │                                              │ users     │
      │  200 { token, user }                         │           │
      │◀─────────────────────────────────────────────│           │
```

- **OTP storage:** `otp_codes(email, otp_hash, expires_at, consumed_at)`.
  Only the SHA-256 hash of the OTP is persisted.
- **Session:** JWT signed with `JWT_SECRET`, `exp = 12h`, claims
  `{ sub, email, roles[], cid }`.
- **Persistence on browser:** `localStorage["apf.token"]`. Rotate by logging
  in again; there is no refresh token.

## RBAC

Roles are stored per-user in `user_roles`. The Fastify decorator
`requireRole([...])` gates each admin route:

```ts
app.addHook("preHandler", app.auth);
app.addHook("preHandler", app.requireRole(["admin","superadmin"]));
```

| Role | Can access |
| --- | --- |
| `resident` | Resident dashboards (subject to `dashboard_settings` toggles) |
| `admin` | Resident dashboards + Admin · Dashboards + Admin · Controls |
| `superadmin` | Everything, plus role changes on other admins |

Resident dashboard visibility is enforced twice:

1. Frontend hides disabled screens from the sidebar/tabs.
2. Backend read endpoints check `dashboard_settings.enabled` before
   returning data — so disabling a dashboard cannot be bypassed by URL.

## Audit

Every login writes `audit_log(action='login', entity='auth', ip, user_agent)`.
Every mutating admin call writes an entry inside the same transaction as the
change, so audit and data are consistent.

## Bulk resident import

The backend utility reads an `.xlsx` workbook, defaults to the `Sheet1` tab,
and accepts `Unit No`, `Owners Name`, and `Email ID 1` (or equivalent
`flat_code`, `name`, and `email`) columns. It normalises emails, reactivates
revoked records, assigns every accepted address the `resident` role, creates
or links flat records, and updates roles for residents who have already signed
in. New resident accounts are still created at their first OTP login.

After production image deployment, a superadmin can use **Residents → Mass
upload workbook** in the application. The `.xlsx` file is sent directly to the
backend and committed to the target community in one transaction; it is not
stored in or baked into the application image.

For an operational CLI, the compiled utility is also included in the backend
production image:

```sh
npm --prefix backend run import:residents -- /path/to/residents.xlsx --dry-run
npm --prefix backend run import:residents -- /path/to/residents.xlsx --community "CG Boulevard"
```

In a container deployment, copy/mount the workbook into the API container and
run the compiled command with the container's `DATABASE_URL`.

The apply operation is transactional and audited. Invalid emails and repeated
emails are reported; repeated emails retain the first workbook occurrence.
Set `--sheet <name>` when the resident list is on a different worksheet.

## One-time user cleanup in production

The backend production image includes `pg_dump`. Run this once before importing
the final resident workbook. The command creates a full custom-format backup,
ensures `admin@cgboulevard.com` exists as the sole login-enabled Super Admin
(copying the password and identity from `admin@example.com` only when the
canonical target is missing), and then transactionally deletes every other
`users`/`allowed_emails` record while
clearing old flat owner emails:

```sh
cd ~/deploy
COMPOSE_PROJECT_NAME=rfp_nxtgen docker compose \
  -f docker-compose.yml -f docker-compose.images.yml \
  -f docker-compose.prod.yml -f docker-compose.https.yml \
  run --rm --no-deps \
  -e KEEP_SUPERADMIN_EMAIL=admin@cgboulevard.com \
  -e SOURCE_SUPERADMIN_EMAIL=admin@example.com \
  -e BACKUP_DIR=/app/ETL/backups/users-cleanup \
  api node dist/scripts/cleanup-users.js
```

Use the existing Compose project name shown by the live database container;
replace `rfp_nxtgen` if necessary. The backup is stored in the host-mounted
`~/deploy/ETL/backups/users-cleanup` directory. The command rolls back all
database changes unless the final retained account passes the Super Admin
safety check. The corresponding deletion inside the transaction is equivalent to:

```sql
BEGIN;
DELETE FROM allowed_emails WHERE lower(email) <> 'admin@cgboulevard.com';
UPDATE flats SET owner_email = NULL
 WHERE lower(COALESCE(owner_email, '')) <> 'admin@cgboulevard.com';
DELETE FROM users WHERE lower(email) <> 'admin@cgboulevard.com';
COMMIT;
```

Restore with `pg_restore --clean --if-exists --dbname "$DATABASE_URL"
/path/to/before-user-cleanup-*.dump` after stopping application writers.
