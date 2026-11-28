<img src="public/ghlc-logo-on-dark.png" width="120" height="120" alt="">

# GHLC Attendance

Attendance, absentee tracking and follow-up for Glory Hope Life Centre.

Design and decisions: **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)**.

## Status

**Phase 0 complete** — foundation and data.

|     |                                                                     |
| --- | ------------------------------------------------------------------- |
| ✅  | Schema, migrations, seed                                            |
| ✅  | Password auth (phone or email) with role-based permissions          |
| ✅  | Member import: 1,003 records with normalisation + provenance        |
| ✅  | Duplicate review queue: 98 candidate pairs, soft merge, audit trail |
| ✅  | Dashboard (roster health), user management                          |
| ✅  | Phase 1 — member directory, cell/ministry CRUD, attendance capture  |
| ✅  | Phase 2 — six reports, charts and PDF export                        |
| ✅  | Phase 3 — segments, bulk SMS, delivery reconciliation               |
| ✅  | Admin-editable services (names, cadence, order, follow-up rule)     |
| ✅  | Installable on phones (PWA) — online only, by design                |
| ✅  | Visual workflow builder, follow-up tasks and private staff inbox    |

## Church management reports

`/reports` is the overview. Dedicated report views cover people and membership,
services and attendance, visitors and integration, cells, pastoral follow-up,
events and programmes, and data quality. Ministry staffing and finance are outside
this reporting scope. Existing watchlists and birthday reports remain available.

Reports offer Day, Service, and Date range views, with Day as the default.
Day reports use one calendar date; Service reports isolate a selected gathering,
including registrations explicitly linked to it even if entered later. Date ranges
retain multi-service reporting. Day/service attendance includes marks already
recorded in open rolls; open rolls never imply absences. Older services without
linked registration records show an unavailable registration total rather than a
confirmed zero.

The screen uses neutral totals, a registration-stage breakdown, and switchable
lists. Computation explanations, oversized metric cards, and previous-period
captions are omitted. PDF/CSV/XLSX downloads retain report filters and permissions;
each detail list can be downloaded separately. Exported registration rows include
membership stage and date provenance. Profiles without registration records use
profile creation dates, without guessing their service or first church visit.

Newcomer return windows are configurable from 1 to 52 weeks. Outcomes still within
the window are pending and excluded from the rate denominator.

Migration `0025_church_reporting.sql` is additive. Apply it before deploying this
code. It adds event/registration records and reporting history. Database triggers
capture member changes and service roster snapshots across application and import
writes. Older services have no fabricated snapshots; the UI labels limited history.
Authorised attendance amendments update presence while preserving captured profile
and eligibility details. Cell renames start a new observed member state. Follow-up
status at period end uses existing audited task changes, with saved completion dates
as the fallback for older unaudited tasks. Historical event figures remain editable
through explicit event corrections.

Exports use the same report model as the screen, include period/filter context,
and write an audit entry without contact values. Care reports enforce the existing
assigned/created-task scope. No phone values are included in the new report model.
Interactive reports accept ranges up to three years and reject oversized datasets
rather than returning silently truncated totals. The Workers spreadsheet export
uses ExcelJS's browser bundle to avoid Node stream dependencies.

Local verification scripts:

- `pnpm exec tsx scripts/check-reporting-model.ts` checks date and calculation rules.
- `REPORT_CAPTURE_TEST_DATABASE_URL=<disposable *_test URL> pnpm exec tsx scripts/check-reporting-capture.ts` checks database capture in a rolled-back fixture transaction.
- `scripts/check-church-reports.ts` exercises all new reports and both export formats over HTTP against the synthetic reporting preview.
- `scripts/check-reporting-access.ts` requires a disposable `DATABASE_URL` and exercises read/export permissions, scoped care, contact redaction, and event registration transitions over HTTP.

`scripts/demo-reporting.ts` only accepts the task-owned
`church_reporting_capture_test` database and creates synthetic preview records.
No production migration or deployment is performed by these scripts.

## Getting started

Requires Node 22+, pnpm, and PostgreSQL 15+.

```bash
pnpm install

createdb ghlc_attendance
cp .env.example .env            # then set BETTER_AUTH_SECRET:
                                #   openssl rand -base64 32

pnpm db:migrate                 # create the tables
pnpm db:seed                    # service types, "Unassigned" cell, settings

# Import the membership spreadsheet (--reset re-imports in dev)
# Also available in the app: Members → Import, for anyone with "Run an import".
pnpm import:members -- --file "/path/to/GHLC Membership sheet.xlsx"

# Create the first administrator — self-signup is disabled by design
pnpm tsx scripts/create-admin.ts \
  --name "Your Name" --phone 0244123456 --password "a long passphrase"

pnpm dev                        # http://localhost:3000
```

Sign in with that phone number (or email) and the password you set.

### Passwords

There is no self-service reset — recovery is an administrator, not a text
message. Administrators set a first password and read it out; the holder is
forced to choose their own before they can use anything, so an admin never
walks away knowing a working credential.

If every administrator is locked out, or you need to set a password outside the
app:

```bash
pnpm auth:set-password +233244123456        # prompts, so it stays out of shell history
```

That requires shell and database access, which is the only authorisation it can
meaningfully check. It flags the account so the holder must still choose their
own password, and signs out any existing sessions.

For an empty database whose migrations are already applied (including after a
full data reset), scaffold the first System Administrator instead:

```bash
DATABASE_URL="$PRODUCTION_DATABASE_URL" pnpm tsx scripts/scaffold.ts \
  --name "Your Name" --phone 0244123456
```

Set `PRODUCTION_DATABASE_URL` securely to the intended database first; without
an explicit override scripts use the local `.env`. `BETTER_AUTH_SECRET` must
also be set (the local `.env` supplies it when running locally). The script
restores the built-in roles and Unassigned cell, prints a generated password
once, and requires a password change on first sign-in. It refuses a database
that already has logins. After a full reset, create the gathering types under
Services before opening the first gathering.

### Services

The kinds of gathering you take attendance for are **data, not code** — set
them up under **Services**. Rename them, reorder the buttons your team sees on
a Sunday, add a monthly thanksgiving service, archive what you no longer hold.
`pnpm db:seed` only puts four placeholders there to start with.

Two things on that screen behave differently from the rest of the app:

- **"Counts toward follow-up" changes history.** Absence is worked out when you
  look at it, never stored, so switching this on counts every past gathering of
  that kind immediately — the follow-up list changes the moment you save. The
  confirmation tells you how many services that is. Keep it on for the services
  everybody is expected at and off for the optional ones, otherwise the people
  who have genuinely gone quiet get buried under everyone who just doesn't come
  to prayer meetings.
- **Archiving is the safe option; deleting usually isn't.** Archiving stops a
  service being offered and leaves every figure intact. Deleting is refused
  outright once anything has been held under it. Renaming is safe and applies
  to past reports too, which is how you fix a typo everywhere at once.

### Configurable automations

Open **Automations** to build a workflow from a blank canvas. Connect app-event,
audience-entry, interval, or manual triggers to conditions, yes/no branches, waits,
bounded repeats, and actions. Actions can send SMS, create assigned follow-up
tasks, notify staff, update allowed member fields, or change ministry membership.
Drag blocks from the floating left palette onto the full-workspace canvas, or
click them to add. Select a step to open its settings on the right. Name, preview,
and publish controls float at the top. The app navigation collapses to an icon
rail with the sidebar toggle. Navigation is grouped into Overview, People,
Gatherings, Care & messaging, and Administration. Sections expand in the sidebar;
category icons open flyout menus when the sidebar is collapsed. Only permitted
pages and non-empty categories are shown. On phones, the original bottom tabs
and More menu provide navigation, with account controls in the top bar.

These are reusable blocks: first-timer follow-up and ministry alerts are examples
you can build, not the only automation types available.

Choose active dates, Accra sending hours, existing-match enrollment, past-target
behavior, stop events/conditions, and restart rules. Keeping enrollment after a
membership-stage change is a policy you choose. A draft sends nothing. Validate
and simulate it before publishing; pause it before editing. Published runs retain
their version, so changing a draft does not silently rewrite work already waiting.

For an on-demand workflow, choose **I run it manually** under its start condition,
then choose one execution per matching person or one for the matching audience.
Publish and use **Run now** to queue the saved revision. Manual workflows never
auto-enroll on scheduler ticks. Running requires publish permission plus every
permission needed by the workflow's conditions and actions. Re-entry rules and
allowed dates apply; repeated delivery of the same start request is deduplicated.
Queued work advances through the existing processor and respects sending hours.

**Tasks** shows assigned or self-created follow-ups with due dates and completion
controls. Staff with settings management can also see the wider task list.
**Staff inbox** shows only notifications addressed to the signed-in account,
with unread counts and read/unread controls. A staff notification is in-app;
phone notifications use an SMS block.

Checks: `pnpm check:automation-rules`, `pnpm check:automation-canvas`,
`pnpm check:automations`, and `pnpm check:work`. The integration checks use the
isolated local `ghlc_automation_test` database. `pnpm check:automation-runtime`
also checks manual starts and retries through a local Workers runtime on port 3010.

`pnpm check:manual-automations` checks enrollment, permissions, and re-entry against
the isolated `church_reporting_regression_test` database with `SMS_DRY_RUN=true`.

The runner needs its separate minute scheduler and shared secret before workflows
advance unattended. See [scheduler setup](workers/automation-cron/README.md).
The birthday scheduler and its existing settings remain separate. No automation
scheduler deployment is implied by applying the database migrations or building
the application.

For local verification, use an isolated database and `SMS_DRY_RUN=true`. The
workflow runner defers SMS when the real provider is unavailable rather than
recording a pretend send. An ambiguous provider timeout is recorded as unknown
and is not blindly retried.

### Installing on a phone

Open the site in Chrome or Safari and use **Add to Home Screen**. It then opens
full-screen with its own icon, and the app's files are cached so it starts
quickly on a slow connection.

**It does not work offline.** That is deliberate. Marking someone present
writes to the server, so if the app opened without a connection you could tap
fifty names and lose every one of them without being told. Instead you get a
clear "No connection" screen, and a red bar across the bottom if the signal
drops while you are working — anything already saved is safe, and nothing new
will be. Find signal and carry on.

## Commands

| Command                                         | Purpose                                           |
| ----------------------------------------------- | ------------------------------------------------- |
| `pnpm dev`                                      | Dev server on :3000                               |
| `pnpm build` / `pnpm start`                     | Production build, then serve it in workerd        |
| `pnpm deploy`                                   | Build and push to Cloudflare Workers              |
| `pnpm cf:tail`                                  | Live logs from the deployed Worker                |
| `pnpm typecheck`                                | `tsc --noEmit`                                    |
| `pnpm lint` / `pnpm lint:types`                 | oxlint, with type-aware rules                     |
| `pnpm format`                                   | oxfmt                                             |
| `pnpm db:generate` / `db:migrate` / `db:studio` | Drizzle schema workflow                           |
| `pnpm db:seed`                                  | Idempotent seed                                   |
| `pnpm import:members`                           | Spreadsheet import from the CLI (bypasses review) |
| `pnpm tsx scripts/check-merge.ts`               | Asserts merge invariants, then rolls back         |
| `pnpm tsx scripts/check-phone.ts`               | Phone parser against real source values           |
| `pnpm check:groups`                             | Group CRUD guard rails over real HTTP             |
| `pnpm check:attendance`                         | Attendance guard rails over real HTTP             |
| `pnpm check:services`                           | Service-type guard rails over real HTTP           |
| `pnpm check:reports`                            | Report correctness + PDF over real HTTP           |
| `pnpm check:sms`                                | Segments, sending and resume over real HTTP       |
| `pnpm check:ai-import`                          | AI bulk import guard rails (no model call)        |
| `CHECK_AI_LIVE=true pnpm check:ai-import`       | …and one real model call. Costs money.            |
| `pnpm auth:set-password <phone-or-email>`       | Set a password from the CLI (bootstrap/recovery)  |

## Deploying

See [branches, checks, and migration rules](docs/DEPLOYMENTS.md) for the staging
and production deployment workflow.

Hosting is **Cloudflare Workers**, via Nitro. Nitro is the framework-agnostic
layer: the host is one `preset` string in `vite.config.ts`, so moving to
`node-server`, Netlify or Bun is a one-line change rather than a dependency
swap.

```bash
pnpm build                      # emits .output/ (Worker + static assets)
pnpm start                      # run that build locally in the real runtime
pnpm deploy                     # build, then wrangler deploy
```

`pnpm start` runs **workerd**, the same engine Cloudflare runs in production,
and it can still reach `localhost:5432` — so you can exercise the whole app
against your local database before anything is published. Use it. Several of
the traps below are invisible in `pnpm dev` and appear only here.

Two pieces of wiring make `pnpm start` work, and both are easy to lose:

- `--env-file "$PWD/.dev.vars"` in the `start` script. Wrangler resolves a
  relative `--env-file` against the **config** file, which lives in
  `.output/server/`, not against the working directory — so a plain
  `--env-file .dev.vars` silently loads nothing and every page 500s with
  `BETTER_AUTH_SECRET is not set`.
- `localConnectionString` on the Hyperdrive binding in `wrangler.jsonc`.
  Without it wrangler refuses to boot at all. It points at local Postgres, so
  `pnpm start` still exercises workerd against a database you can safely break.

Secrets live in `.dev.vars` locally (same keys as `.env`; both are gitignored)
and as Worker secrets in production:

```bash
wrangler secret put DATABASE_URL        # and BETTER_AUTH_SECRET, SIMPLYSEND_*
```

Deploys go to the **Qovah Technologies** Cloudflare account, pinned as
`account_id` in `wrangler.jsonc` — the signed-in login can see three accounts,
and letting Wrangler choose is how the church's app ends up somewhere else.

The database must be reachable from the internet, which `localhost` is not.
Point `DATABASE_URL` at a hosted Postgres, and prefer putting **Hyperdrive** in
front of it — a Worker opens a fresh connection per request, so without
Hyperdrive's pooling every request pays a full TCP + TLS handshake.

> **Before you move the real roster**, note that it is ~1,000 people's names,
> phone numbers and home addresses, about a third of them minors. Hosting it
> outside Ghana is a cross-border transfer under the Data Protection Act, not
> just a deployment choice.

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
15. **TanStack Start has no `target` option.** Its config is parsed by a zod
    schema that _silently strips_ unknown keys, so `tanstackStart({ target:
    'node-server' })` type-checks, runs, and does nothing. Deployment is a
    separate plugin — here `nitroV2Plugin`. Nitro also needs an explicit
    `compatibilityDate`, or it quietly resolves the **legacy** Cloudflare preset
    and then cannot resolve `cloudflare:sockets`.
16. **Never let Wrangler re-bundle Nitro's output** (`no_bundle: true`).
    Wrangler's esbuild pass applies `keepNames`, rewriting functions as
    `__name(fn, "x")`. Seroval serialises the SSR stream by _stringifying_
    functions, so that wrapper lands in the HTML where `__name` is undefined.
    You get correct HTML, HTTP 200, a silent server, and a **blank white page**.
    Check with `curl -s localhost:3000/login | grep -c __name` — expect 0.
17. **A module-scope database pool hangs on Workers.** Isolates are reused but a
    socket belongs to the request that opened it; reusing one does not throw, it
    _hangs_, and the runtime kills the request with "your Worker's code had hung
    and would never generate a response". First requests on a cold isolate
    succeed, then every route 500s. `src/db/index.ts` scopes a connection per
    request via `AsyncLocalStorage`; Node still uses one shared pool.
18. **pdfmake needs two things on Workers**: `__dirname` (declared via a Rollup
    banner — nitro's `replace` only half-substitutes it) and an explicit
    `registerStdFonts(...)`, because pdfkit otherwise loads base-14 metrics off
    a filesystem that does not exist. Both failures return **HTTP 200** with an
    error payload, so traces read "ok" and only the browser sees it.
19. **Restart `pnpm dev` after a schema change.** Vite reloads route and server
    modules, but the drizzle schema the running server built its queries from
    is cached in the SSR module graph. After `pnpm db:generate` +
    `pnpm db:migrate`, a server started before the change keeps reading the old
    column set: a new column comes back `undefined`, writes to it may land, and
    reads of it do not. This cost two false diagnoses in one afternoon — both
    times it looked exactly like an application bug, with a check suite failing
    on assertions about the new column while the database itself was correct.
    If a freshly added column reads as null through HTTP but has a value in
    `psql`, restart the server before debugging anything else.
20. **Every key under `pnpm.overrides` is a package selector.** There is no
    way to comment inside it — a `"_comment_x": "..."` entry fails the whole
    install with `ERR_PNPM_INVALID_SELECTOR`, and `pnpm install` only
    validates it when the file changes, so an already-installed tree keeps
    working while CI dies on `--frozen-lockfile`. This broke a production
    deploy: the push was green locally and the Cloudflare build failed with no
    log visible from the API. Reproduce a CI install with
    `git clone /path/to/repo /tmp/x && cd /tmp/x && pnpm install --frozen-lockfile`.

21. **`Date.now()` is the Unix epoch at module scope on Workers.** workerd
    advances its clock only on I/O, and module evaluation happens before any,
    so a file-level `new Date()` reads 1970 — while `pnpm dev` on Node reads
    the real time and looks fine. A Zod bound built this way,
    `.max(new Date().getUTCFullYear())`, shipped to production as "must be
    <= 1970" and rejected every modern birth year; the same constant in a
    component server-rendered `max="1970"` into the HTML. Read the clock
    inside the request: a `.refine()` rather than `.max()`, a value computed
    in the component body rather than beside it. Reproduce with
    `pnpm build && pnpm start`, never with `pnpm dev`.

22. **`ANTHROPIC_BASE_URL` in your shell silently redirects the AI importer.**
    The AI SDK's Anthropic provider reads it, so if an AI coding tool has
    exported it to a local proxy, every call 404s with "Not Found" while the
    key is valid and the model exists — and the fallback quietly answers
    instead, so the feature appears to work on the wrong model. The error
    message names the endpoint for exactly this reason. Check with
    `env | grep ANTHROPIC_BASE_URL` before debugging a key.

23. **A drizzle `alias()` dropped into a `sql` template renders as the bare
    alias name.** `${regionCell}` emits `"region_cell"`, not
    `"groups" "region_cell"`. In a `select` list or a `where` that is right,
    because the alias is already in the statement's `from`. Inside a
    correlated subquery's own `from` it names a relation that does not exist:
    `relation "region_cell" does not exist`, thrown from a loader, so the
    whole page 500s. Counting a region's cells this way took out `/groups`
    entirely, and the suite caught it — the matching silent version, where an
    _unaliased_ self-reference makes both sides the same table and every count
    comes back 0, is ARCHITECTURE.md §3.5 item 12. Use a second grouped query
    and a `Map` instead; `fetchGroups` does.

### Adding members in bulk

One button on the Members screen — **Add members** — covers every bulk route:
a pasted WhatsApp list, a photo of a sign-up sheet, a PDF, an `.xlsx` or a
`.csv`. There is deliberately no second "Import" button: from where the user
stands it is one job ("here are some people, put them on the roll"), and which
reader we use is ours to work out, not theirs to declare up front.

**A recognised spreadsheet never reaches a model.** `looksLikeMemberTable`
asks only for a column of names; if it matches, `parseMemberTable` reads it on
our own server and nothing leaves Ghana. Only a shape we cannot make sense of
falls through to the AI — and it goes as **text**, not as the file, because
neither provider accepts a raw `.xlsx` and forwarding the bytes fails the
whole request. The review screen says when that happened.

Everything lands in the same place: a **draft** in `ai_import_drafts`, which a
person reviews before anything is written.

#### The division of labour is the design

The model reads and nothing else. Every judgement with a consequence is made
by the same code the other routes use:

| Question                            | Decided by                                  |
| ----------------------------------- | ------------------------------------------- |
| Is this a valid phone number?       | `parsePhone`                                |
| Which part is the surname?          | `parseFullName`                             |
| Is this person already on the roll? | `scoreRegistrationMatch`                    |
| What membership stage?              | the row itself — the sheet, or the reviewer |
| Present at a gathering?             | the row itself, via the review toolbar      |
| Does this record get written?       | the reviewer                                |

The duplicate scorers in `src/lib/duplicate-match.ts` were calibrated against
_this_ roster. A model asked the same question answers confidently either way,
and a second uncalibrated opinion that disagrees with the Duplicates queue is
worse than no opinion.

#### Stage and attendance are per person, never per batch

The first version put one membership stage in the footer and wrote it over
every row. That was wrong twice over: a real list is mixed ("the new converts
and a few regulars who came back"), and one value silently relabelled
established members as first timers, which then drives follow-up at people who
do not need it. A template spreadsheet sets the stage **per row** from its own
"is this your first time" column, so a sheet arrives already correct.

The same applies to attendance. "Registered at Sunday's service" and "was
present at it" are different claims, and entering a sign-up sheet on Thursday
is the first without being the second.

#### Two review modes

Under `ROW_BY_ROW_LIMIT` (150) people it is a table: tick rows, set stage,
toggle attendance, drop. Above it — the ~1,000-row membership spreadsheet — it
is a summary of counts and problems. That is not a cop-out: nobody reads row
700 of a dialog, so a row-by-row screen for a file that size would claim an
inspection that did not happen. Large drafts also skip per-row roster matching
(a million comparisons in one request) and get their duplicates the way they
always have, queued after the insert by `findDuplicatePairs`.

**Nothing is ever auto-merged**, and a blocked row (a value the database
cannot hold) refuses the whole import rather than being silently skipped.

Drafts persist so a review survives a refresh, and the count of people waiting
appears first under **Needs your attention** on the dashboard — otherwise a
list half-checked on a Sunday is simply forgotten. The uploaded **bytes are
not kept**: filename, media type and size only, because a photo of a sign-up
sheet is a page of other people's details.

Two models, tried in order: `claude-haiku-5-5`, then `gpt-6-luna`. Either key
alone works. Which one read a list is recorded on the draft and in the audit
log, and deliberately **not** shown in the UI — it is provenance, not news.
Gated on `members.import_ai`, because this is the only feature that can send
member data to a third party outside Ghana.

### The birthday scheduler

`workers/birthday-cron` is a second Worker with an hourly cron trigger that
calls `POST /api/birthdays/run` on the app. Deploy it from its own directory
(`npx wrangler deploy --config ./wrangler.jsonc` — the explicit `--config` is
needed because the repo root has a generated `.wrangler/deploy/config.json`
from the Nitro build, which otherwise confuses wrangler).

It fires hourly on purpose: the hour greetings go out is an admin setting on
the app's SMS screen, so the church can change it without a deploy. The app
skips any hour that is not the configured one, and the per-member-per-year
claim means extra invocations cannot double-text anybody.

`BIRTHDAY_CRON_SECRET` must be set, and identical, on **both** Workers. A
missing secret makes the endpoint answer 503 — it fails closed, because that
route spends SMS credits.

### If nobody can manage roles any more

No role is protected: an administrator can remove their own ability to edit
roles, and the app will then correctly refuse to let them put it back. That is
deliberate (docs/DECISIONS.md §5). The way out needs database credentials:

```bash
pnpm tsx scripts/grant-role.ts --list                      # what exists
pnpm tsx scripts/grant-role.ts --phone +233… --role admin   # grant one
pnpm tsx scripts/grant-role.ts --phone +233… --restore-admin
```

`--restore-admin` recreates an Administrator role with every permission in the
catalogue if it has been deleted, tops it back up if it has merely been edited,
and grants it. It writes an audit row with **no actor**, because nobody did it
through the app.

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
    email/          Cloudflare Email Sending, for one-off credential delivery
    delivery.ts     Which channel a new password goes out on (client-safe)
    server/         Server functions + authorisation middleware
  routes/           File-based routes (_app is the authenticated shell)
scripts/            Import, seed, admin bootstrap, checks
docs/               Architecture, duplicate review CSV
```

### Phone numbers and membership stages

Local phone numbers default to Ghana. For other countries, enter the full number
with `+` or `00` and the country code. Imports, member records, staff accounts,
and sign-in share this normalisation. SMS campaigns include international
numbers and list them separately in the preview; the send confirmation repeats
the international count. Delivery and international charges depend on the SMS provider.

Marking a first timer present at a second distinct service changes their stage
to Regular and records the change in the audit log. Repeated marks at one service
count once. Later stages are preserved, and unmarking attendance does not reverse
a stage change. No database migration is required.

### Mobile navigation troubleshooting

The app shell owns viewport height and page padding. On phones, the shell follows
`visualViewport.height` and `offsetTop`; pinch zoom retains the existing layout.
The inner page area scrolls within an isolated layer below the opaque bottom tabs.
Portalled menus and dialogs remain above the shell. CSS and JavaScript share the
same `64rem` navigation breakpoint.

`pnpm exec tsx scripts/check-mobile-viewport.ts` checks keyboard sizing, viewport
restoration, offsets, pinch zoom, and invalid readings. Real Android Chrome and
Safari keyboard testing is still required before treating the intermittent
on-device disappearance as resolved.

### Attendance list navigation

The attendance roster virtualizes against the shared app content scroller, not
`window`. Header and viewport resizing remeasure the list offset; stable member
keys keep names in place while presence changes. Its opaque sticky header covers
the shell's top padding when scrolling, preventing rows from appearing above it.

Use **Present only** to review or correct marked people. It combines with the
name search and cell filter and includes pending taps immediately. **All people**
keeps names in their existing order when marking; unmarking in Present only removes
the person from that filtered view. Changing a filter returns to the top of the
list. Empty results offer **Show everyone** to clear the filters.

`pnpm exec tsx scripts/check-attendance-roster.ts` checks presence filtering,
pending marks/unmarks, rollback, and stable row ordering.

## AI attendance review

Open a service and choose **Take attendance with AI**. This requires both
`attendance.create` and the existing `members.import_ai` permission. Paste a list
or attach photos, PDFs, CSV or XLSX files, up to eight files totalling 4.5 MB.
The AI reads the supplied material; the church roster stays on the server.
Explicit absent entries are excluded, and uncertain or unreadable marks are
reported in review notes. Photos must contain written names.

The dialog preselects unique full-name matches. Similar names, competing roster
matches and repeated entries need a human decision. Each row retains the source
fragment and matching reasons. Confirm selected members to save presence; selecting
one member twice is blocked. Existing attendance is preserved.

For an unmatched person, **Create member and mark present** opens the existing
member form, defaulting to First Timer. Submitting that form explicitly saves the
member and attendance together for the current service. This additionally requires
member creation and directory access. A closed or submitted service refuses new
AI ingestion and new-member attendance. Unfinished review survives closing the
dialog, but is discarded when leaving or refreshing the page; uploads are not
stored as drafts.

`pnpm check:attendance-intake` checks matching decisions. `pnpm check:attendance`
also checks the AI endpoint's permission, input and service-state guards.
`CHECK_ATTENDANCE_AI_LIVE=true` adds an ingestion check using the configured
provider; use an isolated database with synthetic members for these checks.
