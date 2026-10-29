<img src="assets/icon.svg" width="64" height="64" alt="">

# GHLC Attendance

Attendance, absentee tracking and follow-up for Glory Hope Life Centre.

Design and decisions: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Status

**Phase 0 complete** — foundation and data.

|     |                                                                     |
| --- | ------------------------------------------------------------------- |
| ✅  | Schema (22 tables), migrations, seed                                |
| ✅  | Phone-OTP auth with role-based permissions                          |
| ✅  | Member import: 1,003 records with normalisation + provenance        |
| ✅  | Duplicate review queue: 98 candidate pairs, soft merge, audit trail |
| ✅  | Dashboard (roster health), user management                          |
| ✅  | Phase 1 — member directory, cell/ministry CRUD, attendance capture  |
| ✅  | Phase 2 — six reports, charts and PDF export                        |
| ⬜  | Phase 3 — bulk SMS via SimplySend                                   |

## Getting started

Requires Node 22+, pnpm, and PostgreSQL 15+.

```bash
pnpm install

createdb ghlc_attendance
cp .env.example .env            # then set BETTER_AUTH_SECRET:
                                #   openssl rand -base64 32

pnpm db:migrate                 # create the tables
pnpm db:seed                    # service types, "Unassigned" cell, settings

# Import the membership spreadsheet (one-time; --reset re-imports in dev)
pnpm import:members -- --file "/path/to/GHLC Membership sheet.xlsx"

# Create the first administrator — self-signup is disabled by design
pnpm tsx scripts/create-admin.ts --name "Your Name" --phone 0244123456

pnpm dev                        # http://localhost:3000
```

Sign in with the phone number you just registered. With `SMS_DRY_RUN=true`
(the default) the login code is **printed to the dev server console** instead of
being sent, so local development costs no SMS credits.

## Commands

| Command                                         | Purpose                                   |
| ----------------------------------------------- | ----------------------------------------- |
| `pnpm dev`                                      | Dev server on :3000                       |
| `pnpm build` / `pnpm start`                     | Production build and serve                |
| `pnpm typecheck`                                | `tsc --noEmit`                            |
| `pnpm lint` / `pnpm lint:types`                 | oxlint, with type-aware rules             |
| `pnpm format`                                   | oxfmt                                     |
| `pnpm db:generate` / `db:migrate` / `db:studio` | Drizzle schema workflow                   |
| `pnpm db:seed`                                  | Idempotent seed                           |
| `pnpm import:members`                           | Spreadsheet import + duplicate detection  |
| `pnpm tsx scripts/check-merge.ts`               | Asserts merge invariants, then rolls back |
| `pnpm tsx scripts/check-phone.ts`               | Phone parser against real source values   |
| `pnpm check:groups`                             | Group CRUD guard rails over real HTTP     |
| `pnpm check:attendance`                         | Attendance guard rails over real HTTP     |
| `pnpm check:reports`                            | Report correctness + PDF over real HTTP   |

## Things that will bite you

Collected while building this; most cost real debugging time.

1. **Pin `@tanstack/*` exactly.** CVE-2026-102989 (CVSS 9.3) affects
   `react-start` < 1.168.60, and Vercel blocks deploys that resolve to a
   vulnerable version.
2. **Use `.validator()`, not `.inputValidator()`** on server functions. The
   latter was removed in 1.169 and throws on every SSR request. Better Auth's
   own TanStack docs page still shows the wrong one.
3. **`src/start.ts` disables automatic CSRF protection.** It is re-registered
   there manually, scoped to `handlerType === 'serverFn'`. Do not widen that
   filter — validating every request 403s normal navigation, because browsers
   send `Sec-Fetch-Site: none` for address-bar loads.
4. **Authorise inside server functions, not in `beforeLoad`.** Every server
   function is a publicly POST-able endpoint; route guards are UX only.
5. **Never `Promise.all` queries on a transaction.** One connection per
   transaction — concurrent queries are deprecated in `pg` 8 and removed in 9.
6. **Exclude merged tombstones from every roster query** (`mergedIntoId IS
   NULL`), or merged duplicates reappear in counts. Use the `liveMember`
   helper in `src/lib/server/roster.ts`.
7. **TanStack Table is v9** — `useTable`, a required `features` option, and no
   destructuring of rows/cells. Nearly every shadcn data-table recipe online is
   still v8.
8. **TypeScript 7 removed `baseUrl`**; `paths` resolve relative to `tsconfig.json`.
9. **Better Auth's `send-otp` does not check that the account exists.** Left
   alone it texts a code to any number and `verify` then 500s. We gate it in
   `phoneNumberValidator` (`src/lib/auth.ts`), which is also the only hook that
   runs before the code is generated — so it clears stale codes too, because
   each send otherwise leaves the previous one valid until it expires.
10. **You cannot sign in with a number that has no account** — by design. Run
    `scripts/create-admin.ts` first. With `SMS_DRY_RUN=true` the code is in the
    dev server terminal, and the login screen says so.
11. **Absence is derived from `services.roll_closed_at`, not from `group_rolls`.**
    Cell membership is optional here and most of the roster has none, so a
    per-cell close can never account for everybody. Anchor any new report on
    the service close, or everyone without a cell silently drops out of it.
12. **A `createServerFn({ method: 'GET' })` will not accept a POST** — it
    answers `expected GET method. Got POST`. The payload rides in a
    `?payload=<seroval>` query param, not the body. See `callGet` in
    `scripts/check-attendance.ts`.
13. **Server functions speak seroval, not JSON.** Posting plain JSON gets you a
    `SerovalDeserializationError` that reads like an application bug. Use
    `toJSON` from `seroval` when calling one from a script — but decode
    _replies_ with `fromCrossJSON`, not `fromJSON`. Replies use seroval's
    cross-reference format and `fromJSON` fails on them with a bare
    "Seroval Error (step: 3)". Never regex a reply: seroval stores keys and
    values in parallel arrays, so `"present":2` never appears literally.
14. **pdfmake 0.3 is not 0.2, and the compiler will not save you.**
    `import { createPdf } from 'pdfmake'` type-checks and throws at runtime —
    it is CommonJS with a singleton default export. `PdfPrinter` is gone, all
    callbacks are now promises, and **there is no default font**: register one
    and set `defaultStyle.font`, or it throws about Roboto. Access policies are
    process-wide, so they are set once at module load in
    `src/lib/server/pdf.ts`.

## Layout

```
src/
  db/schema/        Drizzle schema, one file per concern
  lib/
    auth.ts         Better Auth (phone OTP, admin plugin)
    permissions.ts  Roles → capabilities. Single source of truth.
    phone.ts        Ghana phone normalisation to E.164
    names.ts        Name parsing + duplicate match keys
    sms/            SimplySend adapter behind a provider interface
    server/         Server functions + authorisation middleware
  routes/           File-based routes (_app is the authenticated shell)
scripts/            Import, seed, admin bootstrap, checks
docs/               Architecture, duplicate review CSV
```
