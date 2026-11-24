# GHLC Attendance Platform — Architecture

Status: **draft for review** · Last updated 2026-10-29

---

## 1. What we are building

A church attendance platform for GHLC, replacing a Google Form + spreadsheet workflow.

Core jobs, in priority order:

1. **Take attendance** on Sunday, fast, on a phone, by group leaders.
2. **Flag absentees** for any given service, including "missed N services in a row".
3. **Reports** on attendees and absentees, exportable to PDF.
4. **Bulk SMS** to segments (absentees, married, single, youth, a ministry) — phase 3.
5. **Role-based permissions** separating people who enter data from people who read reports.

Non-negotiable UX constraint: _simple enough for a five-year-old_. In practice this means one-tap marking, no save button, no nested menus, and no jargon.

---

## 2. What the existing data told us

Profiled from `Copy of GHLC Membership Submission sheet(Responses).xlsx`, 1,003 member rows registered 2024-11-26 → 2026-09-27.

| Finding                                                                                                                                                             | Consequence for the build                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The 12 month tabs (January…December) are **birthday lists** filtered by "Month of birth", maintained by hand — not attendance                                       | Replaced by a generated report on day one. Quick, visible win.                                                                                                                                 |
| **No email column exists at all**                                                                                                                                   | SMS/WhatsApp is the only channel. Auth must not assume email.                                                                                                                                  |
| Only **month of birth**, never a date                                                                                                                               | Age is permanently uncomputable from existing data. Capture real DOB going forward; treat age group as a historical snapshot.                                                                  |
| Age buckets **overlap** (`16 to 21` alongside `13 to 19`/`20 to 29`, 15 rows) — an older form version                                                               | Store the reported bucket verbatim as `age_group_reported`; never compute from it.                                                                                                             |
| **302 of 1,003 are `13 to 19`**                                                                                                                                     | Very youth-heavy congregation. Youth segment matters; so does guardian/household linkage.                                                                                                      |
| 960 unique names in 1,003 rows; **44 duplicated name clusters**                                                                                                     | A dedupe review queue is required, with human adjudication.                                                                                                                                    |
| **82 phone numbers shared by multiple rows** — 13 same-name (true dupes), 69 different-name                                                                         | Two causes: real families sharing a handset, _and_ the same person entered twice with name order reversed (`Yeboah Solomon` / `Solomon Yeboah`). Needs a `households` table and a merge queue. |
| Phones: 848 clean, 44 blank, 35 with spaces, 20 with **two numbers in one cell**, 10 as `+233`, 7 missing the leading zero, 1 destroyed by Excel into `2.72651E+18` | Normalise to E.164 at import; keep the raw string for audit. The corrupted one is unrecoverable and needs re-collection.                                                                       |
| Single `Full Name` column, with titles baked in (`Ps Daniel Kwesi Konde Zah`, `Mr. Michael Williams`)                                                               | SimplySend personalisation needs `{firstname}`/`{lastname}`. Split into `given_name`/`family_name`/`display_name` **at import**, not later.                                                    |
| Occupational columns are mostly empty — digital address 7%, skills 3%, field of study 1%                                                                            | Demote to a `profile_extra` JSONB column. Not worth first-class schema.                                                                                                                        |
| Entry arrives in **batches** (187 rows on 2025-05-31, 90 on 2026-03-22)                                                                                             | Someone types stacks of paper forms. A fast bulk data-entry screen is a real requirement, not an afterthought.                                                                                 |
| Marital status 82% filled; 178 unknown                                                                                                                              | "Married" / "single" segments must handle a third state: unknown. Don't silently exclude.                                                                                                      |

---

## 3. Decisions

### 3.1 Database: Postgres on Neon — _not_ Google Sheets, _not_ Convex

**Google Sheets as the system of record was rejected.** Volume is fine (~100k attendance rows/year), but: the Sheets API allows ~60 writes/min/user with **no transactions and no row locking**, so two leaders marking attendance simultaneously silently lose each other's writes; sharing is file-level, so it cannot express "may mark attendance but may not read everyone's phone number and home address"; there is no audit trail; and every report becomes a full-table scan over HTTP.

**Convex was considered and rejected.** Its transactional mutations and live reactivity are a genuinely good fit for concurrent attendance marking. But it has no SQL `GROUP BY`, so every report and every ad-hoc segment ("everyone married who missed the last three Sundays") becomes a precomputed-rollup design problem. Reports and segmentation _are_ this product, so we optimise for them.

**Neon Free tier**, native Vercel Marketplace install. 1 GB storage (raised 2026-10-01), 100 CU-hours/month, scale-to-zero after 5 min. Our workload is tens of MB. Chosen over Supabase Free specifically because **Supabase pauses projects after 7 days of inactivity requiring a manual dashboard click to resume** — hostile to an app that is busy one morning a week. Neon's scale-to-zero wakes in a few hundred ms. If we outgrow Free, Neon Launch has no monthly minimum and lands around $1–3/month here; the cheapest non-pausing Supabase is $25/month.

Because Postgres handles our aggregates natively, **we do not need rollup tables**. Reports are plain SQL over indexed columns. A materialised view for long-range trends is available later if needed, not now.

### 3.2 Google Sheet's ongoing role: import source + read-only mirror

- One-time import of the 1,003 rows, with normalisation and a dedupe review queue.
- The **Google Form keeps working** for new registrations — people already know it. An Apps Script `onFormSubmit` trigger POSTs each response to our webhook, so new members flow in without changing anyone's habits.
- A nightly job exports a **read-only** sheet so leadership can still "look at the spreadsheet". Read-only is the point: it is a view, never an input.

### 3.3 Auth: Better Auth 1.7.x, phone-first

Confirmed choice. The deciding factor is that **your users may not have email addresses**, and Better Auth is the only option that is free, self-hosted, and ships phone/OTP sign-in plus role primitives out of the box. (TanStack's own docs promote Clerk and WorkOS as paid partners and list Better Auth under "other excellent options" — but neither partner's free tier suits phone-primary identity.)

- `phoneNumber` plugin for OTP sign-in. OTP delivery goes through **SimplySend**, the same provider as bulk SMS — one integration, two uses.
- Caveat: the plugin still synthesises an email internally, so `getTempEmail` is mandatory. We use a non-routable domain: `<phone>@ghlc.invalid`.
- `admin` plugin for user management.
- Enable `advanced.database.joins: true` from day one (2–3× latency win; requires schema generation).
- **We are not using the `organization` plugin.** There is one church, and a role enum plus a capability map in code is simpler and more testable. If multi-branch ever arrives, that is when `organization` earns its complexity.

### 3.4 Confirmed stack and pinned versions

| Concern                   | Choice                                    | Pin                                         |
| ------------------------- | ----------------------------------------- | ------------------------------------------- |
| Framework                 | TanStack Start                            | `@tanstack/react-start@1.169.4`             |
| Router                    | TanStack Router                           | `@tanstack/react-router@1.170.46`           |
| SSR + Query bridge        | `@tanstack/react-router-ssr-query`        | `1.167.3`                                   |
| Data fetching             | TanStack Query                            | `@tanstack/react-query@5.105.0`             |
| Tables                    | TanStack Table **v9**                     | `@tanstack/react-table@9.3.1`               |
| UI                        | shadcn/ui + Tailwind v4                   | `npx shadcn@latest init -t start`           |
| Motion / toasts / drawers | Emil Kowalski's `sonner`, `vaul`          | latest                                      |
| ORM                       | Drizzle (stable line, **v1 is still RC**) | `drizzle-orm@0.45.4`, `drizzle-kit@0.31.11` |
| Auth                      | Better Auth                               | `better-auth@1.7.14`                        |
| Lint                      | oxlint + type-aware                       | `oxlint@1.90.0`, `oxlint-tsgolint@7`        |
| Format                    | oxfmt (beta)                              | `oxfmt@0.75.0`, `printWidth` set explicitly |
| PDF                       | pdfmake 0.3                               | `pdfmake@0.3.13`, `@types/pdfmake@0.3.3`    |
| SMS                       | SimplySend                                | REST, behind an adapter                     |
| Build                     | Vite 8 (required by Start)                | `vite@^8`                                   |

### 3.5 Known traps, written down so we don't rediscover them

1. **CVE-2026-102989** (CVSS 9.3, unauthenticated reflected XSS in server-function responses) affects `@tanstack/react-start` 1.143.12 → <1.168.60. Vercel blocks vulnerable deploys. Pin `@tanstack/*` **exactly** — never `latest`.
2. **Use `.validator()`, not `.inputValidator()`.** The latter was removed in 1.169 and throws a 500 on every SSR request. Better Auth's TanStack docs page is currently wrong about this.
3. **CSRF**: `createCsrfMiddleware()` is auto-installed _unless_ `src/start.ts` exists. We need `src/start.ts` for auth middleware, so **we must register CSRF ourselves**.
4. **`routerWithQueryClient` is deprecated and broken.** Use `setupRouterSsrQueryIntegration`.
5. **Loaders use `context.queryClient.query({...})`** — `ensureQueryData`/`prefetchQuery` are deprecated. Plain `useQuery` does not run on the server; `useSuspenseQuery` does.
6. **Every `createServerFn` is a publicly POST-able RPC endpoint.** `beforeLoad` guards are UX only. Authorisation is enforced in function middleware, server-side, always.
7. **Table v9**: `useTable`, required `features`, named row-model slots, no destructuring of row/cell/column. Don't copy v8 blog posts.
8. **Neon pooling on Vercel Fluid Compute**: create the pool at module scope, register with `attachDatabasePool` from `@vercel/functions`, keep max 3–5. Do **not** set max to 1 (contradicts older serverless advice).
9. **pdfmake 0.3 is a breaking rewrite** of 0.2: no `PdfPrinter` class, all output methods return Promises, fonts registered by absolute file path server-side (ship the TTFs via `includeFiles`). Mark pdfmake external to the bundler.
10. **Vercel response bodies cap at 4.5 MB.** Large PDFs go to Blob storage and are served by redirect.
11. **Never export a plain function from a server module a component imports.** `createServerFn` exports are replaced with client stubs, so importing one from a route is safe. A _plain_ exported function is not replaced: the browser then evaluates the whole module, including its `import { db } from '@/db'`, pulls `pg` into the client bundle and throws `ReferenceError: Buffer is not defined` during init. Hydration dies **app-wide** — forms fall back to native submits, buttons stop responding — and nothing on screen says why. Shared plain helpers live in a module no component imports (`segment-engine.ts`, `absence.ts`); client-safe display helpers live outside `lib/server` entirely (`lib/sms/display.ts`). `export type` is erased and always safe.
12. **Drizzle only qualifies column names when the query has a join.** A correlated subquery written as ``sql`(select count(*) from ${services} where ${services.serviceTypeId} = ${serviceTypes.id})` `` renders as `where "service_type_id" = "id"` with no table prefixes, so inside the subquery _both_ sides resolve to the inner table. The comparison becomes `services.service_type_id = services.id`, which is never true: every count comes back 0, no error is raised, and the screen confidently reports "never held" for a service held every week. The identical pattern in `groups.ts` is correct only because that query happens to have a `leftJoin` forcing qualification. Prefer `leftJoin` + `groupBy` with `count(<non-null column>)` — and note `count(*)` there would report 1 for a parent with no children, because the left join hands it one all-null row.
13. **A drizzle `alias()` interpolated into a `sql` template emits only the alias name.** Not `"groups" "region_cell"` — just `"region_cell"`. Used in a `select` list or a `where` it is correct, because the alias is already in the statement's `from`; used inside a **correlated subquery's own `from`** it names a relation that does not exist, and the query throws `relation "region_cell" does not exist`, which in a loader means the whole page 500s. This is the louder sibling of item 12: there the unaliased self-reference silently resolved both sides to the same table and returned 0 with no error. Prefer a second grouped query and a `Map` over a self-referencing subquery; `fetchGroups` counts a region's cells and members that way for exactly this reason.

14. **A custom column on `user` must be declared in `user.additionalFields`** or Better Auth silently strips it from the session. The column keeps its value in the database and `getSession` reports the default, so a flag like `mustChangePassword` reads as `false` and whatever it guards never fires. It fails open, and nothing logs it.

---

## 4. Domain model

### 4.1 The central insight: store presence, derive absence

Attendance rows exist **only for people who showed up**. An absentee is computed, not stored:

> A member is absent from a service if they were active on that date, **the service's** roll was closed, and no attendance row exists for them.

This keeps writes proportional to people present (~500/service, not 1,000), makes "absent" always consistent with the roster, and means correcting a roster retroactively fixes history for free.

The critical consequence: **we must know whether the roll was actually taken.** Without it, "no attendance row" is ambiguous between _didn't come_ and _nobody marked anyone_. That flag is `services.roll_closed_at`.

**Why the service and not the cell.** An earlier draft tracked completion per group per service, on the assumption that every member sits in a cell and their leader marks them. That assumption is false here: cell membership is optional and most of this roster has none. Anchoring absence to a cell roll would have left everyone without a cell permanently uncounted — not flagged, not chased, simply invisible to every report — which is the exact failure the old spreadsheet had. The service is the only unit every member is in scope for, so the service is what closes.

`group_rolls` survives as optional per-cell bookkeeping: it answers "was Grace cell actually walked through?", which is what tells a pastor whether a cell's zero is real or merely unmarked. It is a progress marker, not the source of truth.

**It is now written to** (`src/lib/server/cell-rolls.ts`). A leader working their own cell on the attendance screen gets a "Done — cell reported" action, and that claim is what makes a cell's zero legible: _nobody came_ and _nobody looked_ need opposite responses — visit the members, or ring the leader — and every report downstream showed the same blank for both. Three properties are deliberate:

- **Reporting with nobody present is allowed.** A cell where genuinely nobody came is a real report. Requiring a mark first would push leaders into marking somebody present to make the button work, which corrupts the attendance data to satisfy the progress marker.
- **Reporting twice is accepted, and the first report wins.** It is a phone, and a double tap must not rewrite who reported it or when.
- **Nothing here changes absence.** `services.roll_closed_at` is still the only thing that turns blanks into absences. Completing is `attendance.create`, the same permission as marking and not cell-scoped, because on a Sunday the bottleneck must never be a permission; withdrawing a completion is `attendance.update`, because by then a region leader has been told that cell is done.

The **accountability grid** (`/reports/regions`) reads these rows as cells × recent gatherings, rolled up per region, and counts **only services whose roll has closed** — before closing, "has not reported" is not a finding, it is a Sunday in progress, and a grid that was red every Sunday morning would train everyone to ignore it.

### 4.2 Schema

```
members
  id                  uuid pk
  display_name        text not null
  given_name          text          -- parsed at import, human-reviewed
  family_name         text
  photo_url           text null     -- nullable from day one; UI falls back to coloured initials
  gender              enum(male, female)
  birth_month         smallint      -- 1..12, all we have for existing members
  birth_date          date          -- captured going forward only
  marital_status      enum(single, married, divorced, separated, widowed) null
  age_group_reported  text null     -- verbatim snapshot, e.g. '13 to 19'
  age_group_reported_at date null
  phone_e164          text          -- normalised, nullable (44 blanks exist)
  phone_raw           text          -- original string, kept for audit
  whatsapp_e164       text
  residential_address text
  digital_address     text          -- GhanaPost, 7% filled
  household_id        uuid fk null
  primary_cell_id     uuid fk null  -- the cell whose leader marks them (§4.3)
  membership_stage    enum(first_timer, visitor, regular, member) not null
  status              enum(active, inactive, relocated, deceased) not null
  invited_by_text     text          -- free text as collected
  profile_extra       jsonb         -- employment, education, industry, skills
  joined_at           date
  source              enum(google_form, spreadsheet_import, app) not null
  created_at, updated_at timestamptz

households                     -- solves the 69 shared-phone rows
  id, name, primary_phone_e164, address, created_at
  -- prevents SMS hitting one handset four times

groups
  id, name, type enum(region, cell, ministry)  -- three types, three behaviours
  parent_id uuid fk null        -- a CELL's region. Null on a region and a ministry.
  leader_member_id uuid fk -> members null   -- a MEMBER, not a user: see §4.3
  is_unassigned_bucket bool     -- a built-in catch-all: one region, one cell per region
  is_active bool
  unique nulls not distinct (parent_id, name, type)
      -- per region, not per type: two regions may each have a "Grace" cell, and
      -- every region has an "Unassigned" one. NULLS NOT DISTINCT is what keeps
      -- the parentless rows (ministries, regions) unique at all.

group_members
  group_id, member_id, role enum(member, leader, assistant), joined_at
  primary key (group_id, member_id)

service_types                  -- seeded: First Service, Second Service, Midweek, Prayer Meeting
  id, name, day_of_week, default_start_time, is_active
  counts_toward_absence_streak bool not null default true   -- see §4.4

app_settings                   -- absence threshold etc., editable by admins
  key text pk, value jsonb, updated_by, updated_at

services
  id, service_type_id fk, service_date date, starts_at timestamptz
  title, notes
  door_headcount int null      -- counted total, independent of named marking
  roll_closed_at timestamptz null   -- THE flag that makes absence derivable (§4.1)
  roll_closed_by uuid fk null
  roster_size_at_close int null     -- so historical rates stay honest as the roll grows
  created_at
  unique (service_type_id, service_date)

group_rolls                    -- optional: was this cell actually walked through?
  service_id, group_id              -- per-cell completeness, NOT the source of truth
  completed_at timestamptz null, completed_by uuid fk null
  primary key (service_id, group_id)

attendance                     -- presence only; absence is derived
  id, service_id fk, member_id fk
  status enum(present, excused) not null default 'present'
      -- v1 only ever writes 'present'; 'excused' reserved so adding it later needs no migration
  via_group_id uuid fk null    -- provenance: whose roll recorded it; null is normal
  method enum(group_leader, usher, self, import, retro) not null
  recorded_by uuid fk, recorded_at timestamptz
  unique (service_id, member_id)   -- ** prevents double-counting **

saved_segments                 -- 'married', 'youth', 'absent 3 weeks'
  id, name, definition jsonb, created_by, created_at

sms_campaigns                  -- one logical send
  id, name, message_template, sender_id, segment_id null
  status enum(draft, queued, sending, completed, partial, failed)
  requested_by, created_at, sent_at, completed_at
  units_used int, recipients_count int

sms_batches                    -- one provider API call (max 1,000 recipients)
  id, campaign_id fk, batch_index int
  provider_campaign_id text    -- SimplySend campaign_id
  recipients_count, units_used, pages_per_message
  status, summary_total, summary_delivered, summary_failed, summary_pending
  last_polled_at timestamptz

sms_recipients                 -- our own roster; provider gives no per-message ids
  campaign_id, batch_id, member_id, phone_e164, rendered_message
  primary key (campaign_id, member_id)

webhook_events                 -- accept-and-enqueue, always return 200
  id, provider, event, provider_campaign_id, payload jsonb
  received_at, processed_at

merge_candidates               -- the dedupe review queue
  id, member_a_id, member_b_id, score numeric, reasons jsonb
  status enum(pending, merged, distinct), decided_by, decided_at

audit_log
  id, actor_user_id, action, entity_type, entity_id
  before jsonb, after jsonb, at timestamptz, ip
```

Better Auth owns `user`, `session`, `account`, `verification`. We extend `user` with `role`, `is_active`, and a nullable `member_id` linking a staff login to their own member record.

### 4.3 Group membership rule — **confirmed**

GHLC runs **regions, cells and ministries**, so the three serve different purposes and must not be conflated:

- **Regions own cells, never members.** A cell's `parent_id` is its region. No member ever points at a region — a member's region is derived through their cell — and a region never marks a roll. Its leader's job is accountability: whether the cells under them reported at all.
- **Cells own attendance.** `members.primary_cell_id` points at exactly one group of `type = cell`, and that cell's leader is the person responsible for marking them. This is pastoral ownership.
- **Ministries are for segmentation.** `group_members` allows unlimited overlapping membership of choir, ushers, media, protocol. A ministry leader never marks a roll — otherwise the same person gets marked twice by two leaders. Ministries are **church-wide and have no region**, because a choir spans regions and filing it under one would hide the other regions' singers from it.
- **The hierarchy is exactly two deep.** `parent_id` could nest further and nothing does; a Zone between region and cell is a later decision, not a shape to half-support now.
- A seeded **"Unassigned"** cell catches every member without one, owned explicitly by an admin. This makes the gap _visible_ on the roster-health report instead of silently rendering someone absent every week forever. There is now **one per region**, so a region leader can chase the people in their region who are in no cell, plus a seeded **"Unassigned" region** holding cells nobody has filed yet. Both are found by `is_unassigned_bucket`, never by name, and the app refuses to rename, archive or delete either. Code wanting the church-wide fallback — the import, a walk-up registration — wants the bucket of the Unassigned region specifically (`unassignedFallbackCellId`); `findFirst` on the flag alone would scatter members across regions at random.
- **Region attribution is read off the hierarchy as it is today.** Move a cell to another region and last month's region figures change with it. Deliberate: one source of truth, no snapshot join on every report. The move is audited with both regions, and the UI says so where a cell is moved.
- `unique (service_id, member_id)` is the backstop: even if two people mark someone, they count once.
- **A cell's leader is a member, not a user.** `groups.leader_member_id` references `members.id`. It pointed at `user.id` originally, which meant the leader picker could only offer the two people who happened to have logins while the other ~908 cell leaders were unnameable. Leading a cell is a fact about the church; having an account is a fact about the app. Being named here grants **no** app access — that is a separate explicit action, see §5.

**How the hierarchy is shown and chosen.** Two consequences of the above fall
out in the UI, and both are the shape of the data rather than taste:

- **Picking a cell is two controls, region then cell** (`RegionCellPicker`).
  Only the cell id is ever saved — the region narrows the list and is read
  back through the cell — so the two can never contradict each other. It is a
  searchable combobox rather than a `<select>` for the reason in DECISIONS.md
  §2, matching on the cell's name, its region **and its leader's name**,
  because "which cell is Esi's?" is the question people actually have.
- **Both list-and-detail screens are full bleed.** `src/routes/_app.tsx` hands
  `/groups` and `/users` the content region unpadded (`isFullBleed`, the same
  mechanism the workflow editor already used), so the route owns its layout:
  heading across the top, panes filling everything below it to the bottom
  edge, and scrolling **inside each pane** rather than on the page. Inside the
  shell's ordinary padded column they could only be a bordered card with a
  capped list height floating in a mostly empty page — two scrollbars, and a
  list that stopped half way up the window.
- **`/groups` is list-and-detail, not a stack of cards.** One search across
  regions, cells, ministries and leader names; regions collapse; and the two
  figures that used to be permanent red banners — members with no cell, cells
  in no region — are filter chips, so they take you to the rows instead of
  only stating a number. `/users` follows the same pattern for the same
  reason, with roles as filters rather than a truncated box per card.

**Youth are mixed into the regular cells** — there is no separate youth structure, so no special-casing in the model. Youth-specific reporting still works off `birth_date` / `age_group_reported`, and segments can target the 13–19 band without a dedicated group.

### 4.3a Cell meetings — a cell's own gathering

A cell meets midweek, usually in a home. That is **not** a `service`, and the
distinction is load-bearing rather than tidy-minded.

A service is church-wide: every member is in scope for it, which is exactly
what makes absence derivable from "the roll closed and no attendance row
exists" (§4.1). A cell meeting is one cell's event, and only that cell's
members are in scope. Reusing `services` would mean either every member counts
as absent from every cell's midweek meeting — nine hundred false absences a
week — or the absence rule needs a special case per row, which is how a
derivation stops being trustworthy.

So cell meetings have their own tables (`cell_meetings`,
`cell_meeting_attendance`, `cell_meeting_visitors`) and sit **outside the
absence machinery entirely**. Missing them feeds their own reports and
cell-to-cell comparisons; it never feeds the 3-consecutive-misses follow-up
alarm, for the same reason midweek service does not (§4.4). The Sunday
watchlist is what drives pastoral follow-up and SMS, and diluting it with
midweek attendance would flood it with people who are in church every week.

What each table is for:

- **`cell_meetings`** — one row per cell per day, enforced by a unique
  constraint, because a double-tapped "record" otherwise leaves two
  half-marked rolls that both look real. Carries the host (a **member**, like
  a cell's leader and for the same reason), the venue, when it actually
  started, a free-text note, a visitor count, and `completed_at` — which
  separates "nobody came" from "nobody has typed it in" exactly as
  `group_rolls.completed_at` does for a Sunday, and like it makes nobody
  absent. Finishing a roll is allowed with nobody marked: a meeting where only
  the leader turned up is a real thing to record.
- **`cell_meeting_attendance`** — presence only, no status column. There is no
  `excused` because this feature never feeds a streak, so the value would
  describe nothing.
- **`cell_meeting_visitors`** — a holding pen, deliberately not `members`. A
  cell meeting is where new people most often appear first, and the leader
  entering one does not hold `members.create`; putting unreviewed names
  straight onto the roll is what the duplicate queue exists to prevent.
  `converted_member_id` is filled in when somebody with the right permission
  turns a visitor into a member, so the history ("first showed up at Grace
  cell in March") survives rather than being replaced.

**Money is a separate permission.** `offering_minor` holds integer pesewas —
never a float, because a year of offerings gets summed and somebody is then
asked to account for the total. Reading it needs
`cell_meetings.read.offering`, split off from `cell_meetings.read` the way
`members.read.address` is split from `members.read` and for a sharper reason:
this is cash counted in somebody's living room, attributed to a named host,
that will eventually be disputed. Three consequences, each enforced
server-side and tested:

- a role without it never **receives** the figure — it is absent from the
  payload and from exports, not hidden by the UI;
- it cannot **write** one either, because a value you cannot read back is one
  you cannot check, and a wrong offering nobody can see is worse than none;
- such a role editing a meeting does not **wipe** the figure it never saw.

The amount is also kept out of the audit log, which has no notion of the
permission and is readable by roles that lack it. That a figure was set, and
by whom, is recorded; the amount lives in one place.

### 4.4 Absence streak rule

The follow-up flag fires at **3 consecutive misses**, stored in `app_settings` so admins can change it without a deploy.

One subtlety worth being deliberate about: with **four** service types tracked, a naive streak across all of them would flag anyone who simply doesn't attend prayer meetings — flooding the follow-up list with people who are in church every Sunday. So `service_types.counts_toward_absence_streak` controls which gatherings count. Recommended starting configuration:

| Service type                  | Counts toward streak                                      |
| ----------------------------- | --------------------------------------------------------- |
| First Sunday service          | ✓ (either Sunday service counts as attending that Sunday) |
| Second Sunday service         | ✓                                                         |
| Midweek service / Bible study | ✗ — tracked and reported, but not a pastoral alarm        |
| Prayer meeting                | ✗ — same                                                  |

Attending _either_ Sunday service breaks the streak, so someone who switches between services is never falsely flagged. Midweek and prayer attendance still get their own reports and trends; they just don't trigger follow-up. Flip the flags in settings if you'd rather they did.

### 4.5 Segments are queries, not lists

"Married", "single", "youth", "absent three weeks" are **saved filter definitions evaluated at send time**, so they never go stale. Hand-maintained lists are only for real ministries, which is what `groups` is for. This is what kills the twelve hand-maintained month tabs: "birthdays in March" becomes `birth_month = 3`.

---

## 5. Permissions

**Roles are data, not code** (docs/DECISIONS.md §5). An administrator creates
roles and attaches permissions to them; a login may hold several and gets the
union. The four roles this started with — Administrator, Pastor, Cell Leader,
Secretary — were seeded by migration 0012 and are now ordinary editable rows,
so the table that used to live here would be a snapshot of one afternoon's
configuration rather than documentation. Read the current grants off the Roles
screen, or:

```sql
select r.slug, r.scope, rp.permission
from roles r join role_permissions rp on rp.role_id = r.id order by 1, 3;
```

Three tables: `roles`, `role_permissions`, `user_roles`. The _vocabulary_ of
grantable permissions is `src/lib/permission-catalog.ts` — 59 of them, named
`feature.action` across 17 features — and it is the one thing that is still
code, because a permission only means something if something enforces it.

Scope (`all` or `own_cell`) is a property of the **role**, so `members.read` is
one checkbox that means different things for a cell leader and a pastor.
Attendance is deliberately never scoped: most of this roster belongs to no
cell, and a cell-scoped marking permission would make those people
permanently unmarkable.

Resolution happens once per request in `src/lib/server/role-resolution.ts` and
is enforced in TanStack Start **function middleware** — never in route guards
alone. A handler asks `can(context.permissions, 'members.update')`; it cannot
ask whether somebody is a pastor, which is deliberate, because that stopped
being a question with a stable answer the moment roles became editable.

The deliberate choices below were carried into the seeded roles, and are worth
preserving in any role somebody builds by hand:

- **Everyone can take attendance.** `attendance.create` is held by every seeded role and is not cell-scoped. On a Sunday morning the bottleneck must never be "the person holding the phone lacks a permission", and a missing tick is worse than a stray one: a stray tick is visible and reversible, a missing one silently reports a member absent. Every write is stamped with `attendance.recorded_by`, so this is accountable rather than anonymous.
- **The real guard is `attendance.update`, not marking.** Anyone may mark and close; only leadership may reopen a closed roll or edit it afterwards, because that rewrites history rather than recording it.
- **Everyone can read a phone number; not everyone can read a home address.** A leader who can see that someone has missed three Sundays but cannot ring them has been handed a problem and no way to act on it, so `members.read.phone` is on every seeded role. Home and digital addresses stay behind `members.read.address`: a number is what you need to follow someone up, an address is what you need to turn up at their door, and roughly a third of the roster are minors. Redaction is server-side in both cases, so a narrower role never receives the data at all — it is not merely hidden by the UI.
- **The secretary holds `service:manage`** so the role is self-sufficient: create today's gathering, mark the roll, close it, without needing an admin to unlock the morning.
- `sms:send` is split from `sms:draft` because sending spends real credits.
- **A login is never a side effect.** Naming someone a cell leader (§4.3) does not create an account. A distinct "Give access" action on the member record, behind `user:manage`, provisions one: role `group_leader`, a generated password, `must_change_password` set. The rejected alternative was auto-creating an account per leader — app access reaches member data including roughly 302 minors, so it is granted one person at a time rather than by a dropdown. The generated password is texted only when the SMS provider is actually configured, and otherwise shown on screen once; it is never logged, stored in readable form, or written to the audit log, because the dry-run provider writes message bodies to the Worker log.

---

## 6. Attendance UX

The screen that must work for a five-year-old. One route: _pick service → find the person → tap_.

- Whoever is marking opens the app on Sunday; it **already knows** today's service. No setup.
- Type-to-find over the whole roster, because the person in front of you may be in no cell at all. An optional cell filter narrows it to 10–30 rows for a leader working their own group.
- Large rows, big tap targets, coloured initials.
- **One tap = present.** Tap again = undo. No save button; each tap is an optimistic mutation.
- Live count pinned to the top: `18 of 24 present`.
- **No excused-absence flow in v1** — present or absent only. One less concept to explain, and it keeps the screen down to a single gesture. The schema reserves `excused` so adding it later is a settings change, not a migration.
- A `sonner` toast with **Undo** on every mark, so mistakes are cheap and nobody fears tapping.
- `vaul` drawer for member detail, so you never navigate away and lose your place.
- **"Done — close attendance"** writes `services.roll_closed_at` and snapshots the active roster size. Until that is pressed, absentees are _not_ computed for that service. This is the single most important interaction in the app and it is explicit, never inferred. Reopening it afterwards needs `attendance:amend`, because by then it has already turned a thousand blanks into a thousand absences.
- Connectivity is "mobile data, usually fine", so: **online-first with optimistic updates and a retry queue**. Marks persist locally and flush on reconnect, with a visible "3 marks pending" chip. Not full offline-first — that complexity isn't justified by your conditions, and the retry queue covers brief dropouts.
- Adding a first-timer mid-service: one field (name), everything else later. Never block the roll on a form.

---

## 7. Reports

All reports are SQL over indexed columns, viewable as TanStack Table v9 and exportable to PDF.

1. **Service summary** — present, absent, first-timers, door headcount vs named count, % of active roster, split by gender / age band / group.
2. **Absentee list** for a service — with the group and leader responsible for follow-up.
3. **Consecutive-absence watchlist** — "missed N services in a row", N configurable. A window function over services where the member's roll was closed. _This is the flagging feature_, and it drives the SMS follow-up.
4. **Attendance trend** — by service type over time, with a chart.
5. **Member history** — one person's attendance, with a rate.
6. **Group comparison** — attendance rate per group, surfacing which groups need pastoral help.
7. **Birthdays by month** — replaces the twelve hand-maintained tabs.
8. **Roster health** — missing phone numbers, unassigned members, pending merge candidates. Keeps data quality visible rather than rotting.

**PDF**: pdfmake 0.3 server-side. `table.headerRows: 1` repeats column headers on every page — which is why `@react-pdf/renderer` was rejected. Church logo and "Page X of Y" in the header/footer callbacks. Generated in a server function; anything over ~4 MB is written to Blob storage and served by redirect.

---

## 8. SMS (phase 3)

Provider **SimplySend** (Ghana-only, which matches the congregation), behind an internal `SmsProvider` interface so a future swap to mNotify or Arkesel is one adapter.

**API shape**: `POST /api-send` with `{recipient, message, sender}`; `GET /api-balance`; `GET /api-report?campaign_id=`. Two required headers — a secret `X-API-Key` (`ss_live_…`) and a published `apikey` JWT. The secret **never reaches the browser**; all sends go through server functions, which the permission model wants anyway.

Design decisions forced by the provider:

- **Delivery tracking is campaign-level only — there are no per-message IDs.** `/api-report` returns `{total, delivered, pending, failed}` and nothing else. If 200 absentees are texted and 12 fail, _the API cannot say which 12_. Mitigation: send in **small batches scoped to one group** and store our own `sms_recipients` roster per batch, so a failure narrows to ~20 known people instead of 200 unknown ones. Raise per-recipient status with SimplySend as a feature request.
- **Webhooks are never retried** and must always receive `HTTP 200`, even on internal error. So the endpoint writes to `webhook_events` and returns immediately — no inline work. Because a dropped webhook is lost forever, a **reconciliation cron polls `/api-report`** for any batch still pending after an hour. Webhook is the fast path; polling is the safety net.
- **Billing is in units, not money**: 160 chars per part, each part one unit. The compose screen shows a live unit estimate (`214 units for 198 recipients`) and **pre-flights `/api-balance`**, so you never discover a `402` halfway through a campaign.
- **1,000 recipients max per request**, so 1,003 members already require chunking.
- **Personalisation** uses `{firstname}`/`{lastname}` — which is why name splitting is an import-phase requirement (§2).
- Respect `households` so a family sharing one handset receives one message, not four.
- Every campaign is logged with requester, segment, recipient roster, and units spent. Spending money is audited.

**Lead-time risk**: the Sender ID must be **manually pre-approved by SimplySend over WhatsApp**, and the API key and webhook URL are provisioned by hand. Turnaround is unknown and outside our control. **Start that conversation now**, or phase 3 code will sit finished and idle.

**Built in phase 3** (`segment-engine.ts`, `segments.ts`, `campaigns.ts`, `/sms`):

- **Segments are an AND of clauses, each an OR of values** — flat, not a nested
  boolean tree. Every segment asked for (absentees, married, a ministry, a
  birthday month) fits, and a flat filter can be read back aloud before
  somebody spends money on it.
- **Nothing is netted off silently.** 69 members have no phone and 27 handsets
  are shared by 57 people, so the compose screen reports reach, no-phone and
  shared-handset counts separately. De-duplication keys on the **phone number**,
  not `households`, which is still empty.
- **Age filters use the reported bracket verbatim**, never a computed age: the
  roster holds both `13 to 19` and `16 to 21` from different form versions, so
  a 17-year-old may sit in either. The screen says so.
- **Sending is claimed with a conditional UPDATE**, so a double-tap cannot bill
  twice, and **resumable** via a unique `(campaign_id, batch_index)`, so a
  retry after exhausted credit never re-texts anyone.
- **A 402 or 401 stops the run** rather than failing the same way thirty more
  times, leaving the campaign `partial` — exactly what a resume expects.
- **Dry runs are recorded as dry runs** (`sms_campaigns.dry_run`), so history
  cannot claim a rehearsal was a send. Drafting is allowed without an approved
  Sender ID precisely so the feature is usable while SimplySend replies.

---

### 8.1 User-built workflows

`/automations` is a visual graph editor, using React Flow. Users combine triggers,
conditions, branches, waits, repeats, and actions. The engine interprets typed
nodes; it does not dispatch fixed first-timer, birthday, or ministry workflow
types. Developers expose supported events, fields, and actions through
`src/lib/automations/`; users choose their combinations.

Triggers can follow an app event, an audience transition, or an interval anchored
to a date/time. Conditions support nested all/any groups and current or captured
facts. Waits support durations, dates, conditions, or events, with configured
timeout paths. Repeats have an interval and iteration bound. Workflow policies
control active dates, overnight-capable Accra sending windows, existing matches,
retained enrollment, re-entry, stop conditions, and `stopEvents`.

Definitions start as drafts. Publishing validates the graph and records an
immutable version plus audience snapshots. Editing requires pausing; existing
runs remain pinned to their published version. Enrollment facts survive changes
to current member fields when the configured policy retains them. The runner
checks the publishing account's current permissions and pauses workflows whose
authorizing account is inactive or no longer holds the required grants.

Postgres stores definitions, versions, events, enrollment, runs, node executions,
and effect outcomes. Database triggers capture member, ministry, service,
attendance, and task changes in the same transaction as the source mutation.
Imported member inserts suppress registration events. A causal ancestry chain permits
workflows to trigger other workflows while preventing a workflow from recurring
within its own chain; chains are capped at 16 workflows. Event receipts, occurrence keys,
node paths, and recipient effect keys deduplicate repeated processing.

`workers/automation-cron` calls authenticated `POST /api/automations/run` every
minute. The runner processes bounded work, persists wait deadlines, and locks
workflow/run state before advancing effects. Internal actions and their effect
records commit together. SMS records dispatch intent before provider I/O; a
timeout or crash with uncertain delivery becomes `unknown`, without automatic
resend. Provider acceptance and confirmed delivery are distinct states, and
accepted single-recipient sends are reconciled through provider reports.

Actions also create first-class `follow_up_tasks` and `staff_notifications`.
Tasks have an assignee, due date, open/completed state, and originating effect
key. `/tasks` scopes normal readers to assigned or self-created work; settings
managers can see all tasks. `/notifications` always scopes the inbox to its
recipient. Both features enforce permissions in server functions.

The workflow scheduler is separate from the hourly birthday scheduler. Existing
birthday settings, claim-before-send behavior, and yearly deduplication remain
intact. Workflow simulation performs no real actions; SMS verification uses a fake
provider against an isolated local database.

---

## 9. Import and dedupe pipeline

The highest-risk work, so it goes first.

1. **Extract** the 1,003 rows; keep every original value in `import_rows` for provenance.
2. **Normalise**: phones → E.164 (handling the two-numbers-in-one-cell, spaced, `+233`, and missing-leading-zero cases); the Excel-corrupted `2.72651E+18` is flagged unrecoverable for re-collection. Names → strip titles (`Ps`, `Bishop`, `Mr.`), split into given/family, keep `display_name` verbatim. Months → `1..12`. Age buckets → stored verbatim, never computed.
3. **Score merge candidates**: same normalised phone, name similarity, **reversed name tokens**, plus matching gender and birth month. Write to `merge_candidates`.
4. **Human adjudication.** A simple side-by-side review screen: Merge / Keep separate. **Nothing is auto-merged** — the 69 shared-phone rows are a genuine mix of families and duplicates, and guessing wrong either erases a real person or fuses two. Expect ~45–60 pairs to review; it's an hour's work for someone who knows the congregation.
5. **Households**: group remaining shared phones into `households` after adjudication.
6. **Groups**: seed `Unassigned`, then assign members as leadership defines the groups.
7. **Ongoing**: Apps Script `onFormSubmit` → webhook → same normalisation path, with new records landing as `membership_stage = first_timer` for review.

---

## 10. Build order

**Phase 0 — Foundation & data** (riskiest first)
Scaffold Start + Tailwind v4 + shadcn; oxlint/oxfmt; Neon + Drizzle schema; Better Auth with phone OTP; `src/start.ts` with auth **and CSRF** middleware; the capability map; **user management screens** (admins, office staff and the secretary all administer this, so it can't be hand-seeded); import + normalisation + merge review screen. Ends with: real members in a real database, and office staff able to create a group leader's login unaided.

**Phase 1 — The core loop**
Member directory (Table v9); member detail + edit; service/service-type setup; **the attendance screen**; close-roll; retry queue; fast bulk data-entry for paper forms. Ends with: a Sunday taken on phones.

**Phase 2 — Reports & PDF**
All eight reports; pdfmake export; the consecutive-absence watchlist. Ends with: leadership reading PDFs instead of asking for them.

**Phase 3 — SMS** (your "sometime next week")
SimplySend adapter; segment builder; compose with unit estimate + balance pre-flight; batched sends; webhook + reconciliation cron; campaign history. Gated on Sender ID approval, which is why §8 says start it now.

**Phase 4 — Sheet bridge & polish**
Apps Script form sync; nightly read-only mirror export; roster-health dashboard; audit log viewer.

---

## 11. Decisions settled

All seven original open questions are resolved (2026-10-29):

| Question            | Decision                                                                   | Effect                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Group structure     | **Regions, cells and ministries**                                          | Regions hold cells; cells own attendance via `primary_cell_id`; ministries are overlapping, church-wide segmentation only (§4.3) |
| Who marks under-18s | **Mixed into regular cells**                                               | No youth structure to model; youth reporting via age fields and segments                                                         |
| Excused absences    | **Present/absent only in v1**                                              | Single-gesture attendance screen; `excused` reserved in the enum for later                                                       |
| Photos              | **Design for them, collect later**                                         | `members.photo_url` nullable, initials fallback, no upfront collection effort                                                    |
| Service types       | **Four**: First Sunday, Second Sunday, Midweek/Bible study, Prayer meeting | Seeded in phase 0; each gets its own roll and reports                                                                            |
| Absence threshold   | **3 consecutive misses**                                                   | In `app_settings`; Sunday services only count toward the streak (§4.4)                                                           |
| Administration      | **Multiple technical admins + office staff/secretary**                     | Self-service user management moves **into phase 0** — it cannot be deferred or seeded by hand                                    |

### Still to confirm (non-blocking)

1. **Exact service names and start times** — needed only as seed data; I'll use "First Service" / "Second Service" / "Midweek Service" / "Prayer Meeting" as placeholders and you can rename them in the UI.
2. **Cell and ministry names, and who leads each** — needed before phase 1 go-live, not before phase 0 starts. The import can land everyone in "Unassigned" and assignment can happen in the app.
3. **Data protection** — roughly a third of the roster are minors, and we're storing phone numbers and home addresses. Ghana's Data Protection Act applies. Worth deciding who the data controller is and whether the registration form needs a consent line. Not a blocker for building, but it should not be discovered late.

---

## 12. Risks

| Risk                                                                  | Severity | Mitigation                                                                                |
| --------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------- |
| SimplySend Sender ID approval delays phase 3                          | High     | Start the WhatsApp conversation now, before writing SMS code                              |
| No per-recipient SMS delivery status                                  | Medium   | Group-scoped batches + our own roster; feature request to provider                        |
| Dedupe merges two real people, or splits one                          | Medium   | Nothing auto-merges; human review; `audit_log` makes merges reversible                    |
| Leaders forget to close the roll → false absentees                    | Medium   | Absence only computed for closed rolls; unclosed rolls surfaced on a dashboard + reminder |
| TanStack Start churn (two renames and a CVE in one year)              | Medium   | Exact version pins; §3.5 trap list; upgrade deliberately, never with `latest`             |
| Stale third-party docs (Better Auth's own page, shadcn table recipes) | Low      | §3.5; verify against the pinned version, not blog posts                                   |
| Youth-heavy roster means many members without their own phone         | Medium   | `households` + guardian contact for SMS reach                                             |
| Neon Free CU-hours exhausted                                          | Low      | 100 CU-hours vs a once-weekly workload; scale-to-zero; Launch is ~$1–3/mo if needed       |

---

## Appendix: rejected options

| Option                            | Why rejected                                                                                                                                                                 |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google Sheets as live database    | No transactions/locking → lost writes with concurrent leaders; file-level permissions can't separate data-entry from PII access; no audit trail; reports are HTTP full scans |
| Convex                            | Excellent for concurrent writes and live counts, but no SQL `GROUP BY` — reports and ad-hoc segments are the product here                                                    |
| Supabase Free                     | Pauses projects after 7 days idle, needing a manual resume — wrong for a once-a-week app. IPv4 is Pro-only                                                                   |
| `@react-pdf/renderer`             | No table primitives; repeating page headers unsolved. Disqualifying for paginated registers                                                                                  |
| `pdf-lib`                         | Unmaintained since 2022; no layout engine                                                                                                                                    |
| Headless Chromium for PDF         | ~100 MB cold-start penalty and a ~1.6 GB RAM floor for tables pdfmake does natively                                                                                          |
| Clerk / WorkOS                    | Paid partners; free tiers don't suit phone-primary identity for members without email                                                                                        |
| Better Auth `organization` plugin | Multi-tenant machinery for a single church; a role enum is simpler and testable                                                                                              |
| Full offline-first sync engine    | Not justified by "mobile data, usually fine"; an optimistic retry queue covers real dropouts                                                                                 |
| Twilio for SMS                    | Poor Ghana deliverability and sender-ID support versus a local provider                                                                                                      |

---

## 13. Build log — where reality differed from this plan

Recorded during phase 0 so the reasoning isn't lost.

### 13.1 Better Auth `advanced.database.joins` is OFF

§3.3 recommended enabling it from day one. In practice it throws
`Cannot read properties of undefined (reading 'referencedTable')` on **every
session read** against our hand-written Drizzle schema — the adapter's join
builder cannot resolve inline `.references()` foreign keys and appears to want
generated `relations()` declarations.

Sessions work correctly without it. Revisit by declaring Drizzle relations for
`user`/`session`/`account`, and only then measure whether the latency win
matters for a few dozen staff users. Documented inline in `src/lib/auth.ts`.

### 13.2 CSRF middleware must be scoped to server functions

§3.5 item 3 said to register `createCsrfMiddleware()` manually. Registering it
_unfiltered_ 403s the entire app: browsers send `Sec-Fetch-Site: none` for an
address-bar navigation, which fails the default `same-origin` check. The
homepage returned 403 on first boot.

The correct form, matching the framework's own warning text, is
`filter: (ctx) => ctx.handlerType === 'serverFn'`. This also makes §8's webhook
exemption unnecessary — webhooks are server _routes_, not server functions, so
they were never in scope. They still need their own authentication.

### 13.3 Phone prefix validation needed real data

The first pass flagged 169 of 1,003 numbers as suspicious because `053`
(128 records) and `025` (34) were wrongly excluded from the known-good MTN
ranges. Corrected against the measured distribution; now 5 are flagged — four
retired Glo `023` numbers and one `030` **landline, which cannot receive SMS at
all**. Landline detection was added as a result: a member on a landline is
unreachable by campaign and needs another contact route.

### 13.4 Soft merge, added during implementation

§9 said "nothing is auto-merged" but didn't specify the mechanism. Implemented
as a tombstone: `members.mergedIntoId` points at the survivor, the losing row is
retained, and the full prior state of both records goes to `audit_log`.

Two consequences worth knowing:

- **Every roster query must filter `mergedIntoId IS NULL`.** Use the
  `liveMember` helper rather than writing it by hand.
- Three-way duplicates (the source data has `Michael Edor` ×3) resolve over two
  decisions, because merging A into B leaves the (B, C) pair reviewable while
  retiring any pair that referenced the tombstone.

Verified by `scripts/check-merge.ts`, which asserts 15 invariants against the
real imported data inside a transaction and then rolls back.

### 13.5 Dashboard month came from the client

Caught by `oxlint`'s `react(purity)` rule: `new Date()` during render meant the
_client's_ month labelled a birthday count the _server_ computed for its own
month. Now returned from the server as `birthdayMonth` alongside the figure, so
the label and the number cannot disagree.

### 13.6 `send-otp` would issue a login code for any number

Reported as a bare `400 BAD_REQUEST` on `POST /api/auth/phone-number/verify`
during the first real sign-in attempt. Reproducing it by hand against the
endpoints found three separate faults stacked behind that one status code.

Better Auth's `send-otp` does **not** check that an account exists before
generating and sending a code. So:

1. A number with no account got `200 {"message":"code sent"}`, and the UI
   dutifully reported "We texted 020 123 4567".
2. `verify` then failed with `500 FAILED_TO_UPDATE_USER` — an internal error
   standing in for "there is no such user", thrown because there is nobody to
   mark verified and `signUpOnVerification` is deliberately off (§3.3).
3. Anyone who could reach the endpoint could make us spend SMS credits on
   arbitrary numbers.

And the 400 the user actually saw was none of those: it was `OTP_EXPIRED` /
`OTP_NOT_FOUND`. With `SMS_DRY_RUN=true` the code is printed to the server
console and no SMS is sent, so there was nothing to type within the 5-minute
window — a state the UI presented as a successful send.

Three fixes:

- **`phoneNumberValidator` gates OTP requests** on an existing, non-banned
  account. It is the only hook that runs before the code is generated, which is
  why it also clears stale codes (see below). It does reveal which numbers have
  accounts; accepted deliberately for a few dozen staff users, against a dead
  end that reads as a bug to the leader who mistyped a digit.
- **Stale codes are deleted per request.** Better Auth inserts a new
  `verification` row per send without clearing the previous one, so every tap of
  "Resend code" left a still-valid login code behind until it expired.
- **Dry-run mode is now stated on screen**, and Better Auth's error codes are
  mapped to sentences that say what to do next (`AUTH_MESSAGES` in
  `src/routes/login.tsx`) instead of "OTP not found".

### 13.7 A plain export broke hydration across the whole app

Building phase 3, the SMS screens imported `CAMPAIGN_STATUS_LABELS` and
`describeBlockedSend` from `src/lib/server/campaigns.ts`, and the segment
filter reused the watchlist rule by exporting `watchlistData` from
`reports.ts`. All three are ordinary functions and constants, and all three
type-checked, linted and passed every server-side test — the 61-assertion SMS
harness went green while the app was broken in a browser.

The symptom was invisible to every check we had: the login form submitted
natively, putting `?phone=…` in the URL and never sending a code. The cause
was `ReferenceError: Buffer is not defined`, thrown while the client evaluated
`pg` — which it only loaded because a plain export forced it to evaluate a
module that imports the database. React then never hydrated, anywhere.

Three things worth keeping from this:

- **Server-side tests cannot see it.** Every harness here talks HTTP to server
  functions, which is exactly the half that still worked. Only loading a page
  in a real browser surfaced it.
- **It is silent and total.** Not a visible error, not one broken screen — the
  whole app degrades to un-hydrated HTML, which still renders and still
  navigates, so it reads as "slow" rather than "broken".
- **The fix is structural, not a lazy import.** `await import('@/db')` papers
  over it; moving the shared logic to a module no component can reach makes the
  mistake impossible to repeat. See trap 11 and `src/lib/server/absence.ts`.

### 13.8 Phone OTP replaced by passwords

Sign-in was originally a one-time code texted to the user's phone — no
passwords at all. That was replaced with a password per user, set and reset by
administrators, with phone number _or_ email as the identifier.

Why the change holds up:

- **A login should not cost money or depend on a third party.** Every OTP
  sign-in spent an SMS credit and required SimplySend's Sender ID approval,
  which had not arrived. Staff could not have logged in at all on launch day.
- **Recovery is now a person, not a text.** An administrator resets the
  password. That is slower than a self-service code and it is the correct
  trade for a few dozen staff who see each other weekly.

What the design has to get right, and does:

- **An admin-set password is a credential two people know.** Every path that
  sets one — creation, admin reset, the CLI — raises `mustChangePassword`,
  and `/_app`'s `beforeLoad` pins the user to the change-password screen until
  they replace it. Cleared only by the user themselves.
- **Resets revoke sessions.** The usual reason to reset is that somebody else
  may have had access, so leaving their session alive would defeat the point.
- **Changing your own password re-checks the current one** even though you are
  already signed in. An unattended phone on a Sunday morning is the normal
  case, and without that check anyone could lock the owner out.
- **The first admin has no in-app way in.** `pnpm auth:set-password` exists for
  exactly that chicken-and-egg, and as the recovery path if every admin is
  locked out at once. It requires shell and database access, which is the only
  authorisation it can meaningfully check.
- **`requireVerification` must stay `false`.** With it on, signing in with an
  unverified number does not merely fail — Better Auth generates an OTP and
  calls `sendOTP` _before_ rejecting, spending a credit on every attempt.
  Numbers are vouched for by the admin who types them in.

The migration flags every pre-existing account, because all of them were
OTP-only and have no password at all. They cannot sign in until an admin (or
the CLI) sets one — stated plainly in the migration rather than discovered.

### 13.9 Service types became admin-editable, and gained a cadence

`service_types` was always a table rather than an enum, so the data model
needed nothing. What was missing was any way to edit it outside `pnpm db:seed`
— the attendance screen literally said _"an administrator needs to add them
first"_ with no screen on which to do it. `/services` is that screen.

Three things there are sharper than ordinary CRUD:

- **`countsTowardAbsenceStreak` edits the past.** Absence is derived on read
  (§4.1), so there is no "from today on" version of this switch: flipping it
  recomputes the whole follow-up list, backwards, over every closed gathering
  of that kind. Turn it on for Prayer Meeting and everyone who simply does not
  attend prayer meetings becomes a pastoral emergency. It therefore has its own
  server function, its own confirmation naming the number of services about to
  be reinterpreted, and an audit row recording that number — which is what
  makes the change explicable six months later when somebody asks why the
  watchlist changed shape overnight.
- **Deleting is refused once anything has been held.** The FK is `ON DELETE
  RESTRICT`, so Postgres would refuse anyway; this refuses first, in a sentence
  a secretary can act on, and points at archiving. Renaming, by contrast, is
  retroactive _on purpose_ — services point at the type by id, so fixing a typo
  fixes every report that ever mentioned it.
- **Reordering renumbers every row** rather than swapping a pair. Rows created
  before this screen sit at the column default of `0` and the check harnesses
  insert at 90–99, so duplicate and sparse orders are both normal; writing the
  list back as `1..n` on every nudge makes the order you see the order that is
  stored, whatever state it started in. The harness snapshots and restores the
  real display order for that reason.

**A day of the week silently meant "every week".** A church can hold a
thanksgiving service on the first Sunday of the month, and describing that as
"Sundays" is both false and the kind of false nobody reports — it just makes
the screen untrustworthy. `cadence` (`weekly` / `monthly` / `occasional`) plus
`week_of_month` fixes it. `week_of_month` uses **-1 for "last"** rather than 5,
because "last Sunday" and "fifth Sunday" are different promises and most months
have no fifth. There is deliberately no `fortnightly`: it needs an anchor date
to count from, which nothing here is worth. The schedule is a hint for the date
the picker offers first and is **never** a filter — a Sunday service moved for
a funeral still has to be markable without ceremony.

### 13.10 PWA: installable, deliberately not offline

The app is installable — manifest, maskable icons, iOS meta, standalone
display — and a service worker caches static assets so a phone is not
re-downloading the bundle over 3G every Sunday.

It does **not** work offline, and that is the decision, not a gap. Every write
here is a server function call. A precached app shell would let a cell leader
open the app in a basement, tap fifty names, watch each one light up, press
"Done" and lose all of it — and the app could not say otherwise, because the
code that would say so is the code that needs the network. A blank page is a
worse experience and a far better outcome.

So: `/_serverFn` and `/api/` are never cached or served from cache (a stale
answer there is a wrong attendance figure or a session that looks valid after
sign-out), navigations are network-only with an explicit offline page as the
fallback, and only fingerprinted assets are cached. A persistent bar says _"No
connection. Nothing you tap now will be saved."_ rather than one failed toast
per tap.

Real offline support means an outbox — queued mutations in IndexedDB, replayed
on reconnect, reconciled against `attendance_service_member_unique`, with the
UI honest about what is pending. Worth building; not something to acquire by
accident from a caching layer.

### 13.11 Search: one ranker, Postgres for recall only

Search had grown four separate implementations, three of them plain substring
matching:

| Surface                                 | Matched by                                      |
| --------------------------------------- | ----------------------------------------------- |
| `routes/_app/attendance/$serviceId.tsx` | one substring on `displayName`                  |
| `routes/_app/members/index.tsx`         | TanStack `globalFilter`, default substring      |
| `lib/server/segments.ts`                | `ILIKE '%q%'`, ordered alphabetically, limit 20 |
| `components/member-combobox.tsx`        | token-wise AND over name + cell + stage + phone |

The combobox was the only good one, and the other three failed in ways this
roster guarantees. `%ama mensah%` does not match `Ama Kwesi Mensah`, and §4.2
already records that the source data has titles baked into names
(`Ps Daniel Kwesi Konde Zah`) and reversed name order (`Yeboah Solomon` vs
`Solomon Yeboah`). So first-name-plus-surname — the way everyone types — missed
constantly.

The worst of it was the segment picker. Sorting alphabetically and cutting at
20 means "ama" returns the first twenty Amas in the alphabet, not the twenty
best matches, with nothing in the UI saying the list was truncated. On a roster
full of Akan day-names that is routine, and the screen quietly says the person
does not exist. That is the silent-wrong-answer failure mode, not a ranking
nicety.

**The decision: Postgres does recall, JavaScript does ranking.** Never both.

The obvious shape — fuzzy matching on the client and fuzzy matching on the
server — means writing ranking twice and watching the two drift, which
reproduces the exact inconsistency being fixed. Instead `searchSegmentMembers`
uses a trigram + `ILIKE` union to pull ~100 candidates off a GIN index, then
hands them to the same scorer the three client surfaces use, which ranks and
cuts to 20. One scoring implementation, four call sites, identical ordering
everywhere.

`src/lib/search.ts` is client-safe in the sense of §1 — it imports nothing from
`src/db` or `src/lib/server`, and `segments.ts` imports _it_, never the
reverse.

Scoring normalises (lowercase, NFD with combining marks stripped, punctuation
dropped, tokenised), then takes the best tier per query token: exact token 100,
prefix 80, phone digits 60, infix 50, fuzzy 30. Every query token must match
something — that AND is what fixes `ama mensah`. Field weight favours the name
over the cell, a token matching the first name token gets a small boost, and
ties break on shorter name then alphabetically so the order is stable.

Fuzzy matching only applies to tokens of **four characters or more**. Without
that floor, "ama" fuzzy-matches Abba, Amma and Anna, and the result set turns
to noise on precisely the short queries that are already most ambiguous.

Client-side similarity is trigram Jaccard using `pg_trgm`'s own padding
convention — two leading spaces, one trailing — so `similarity()` in SQL and in
JS return the same number and one threshold constant means the same thing in
both halves. Any other metric (Levenshtein was the alternative) would have the
two sides disagreeing about what "close" means.

Rows are tokenised and trigrammed **once** per roster, not per keystroke, and
the fuzzy pass runs only when the exact/prefix/infix pass found _nothing_. That
keeps the cost where it belongs — a correctly spelled query never computes a
trigram, so the common keystroke on a cheap Android is unaffected — and it
keeps the answers honest: if a query matched five people exactly, those five
are the answer, and padding them with approximate matches would mean a correct
search returning near-misses it had no need to guess at.

Two notes on the migration:

- `unaccent` was dropped. It is `STABLE`, not `IMMUTABLE`, so it cannot appear
  in an index expression without a custom immutable wrapper — real complexity
  for a roster whose names are effectively all unaccented ASCII. Accent folding
  happens in JS, where it is free. Revisit if accented names ever land.
- The recall query needs **both** branches. A two- or three-character query
  shares almost no trigrams with a long name, so `%` alone returns nothing for
  short queries; `ILIKE` covers those and trigram covers typos. The union is
  the recall.

Still not done, deliberately: there is no "showing 20 of 47" indicator, and no
`nickname`/`knownAs` column. Ranking makes the cap far less harmful, since the
best 20 now come back, but a truncated list still reads as absence — the
indicator is the cheap half of that and worth adding. The nickname column is
the other half: no algorithm recovers a name the database does not store, and
the office knows people by names that never reached the registration form.

### 13.12 A third way in: a rough list, read by a model

§9 describes two routes onto the roll: the bulk spreadsheet, and the
registration form one person at a time. In practice a third one kept
happening outside the app entirely — a cell leader sends a list of names down
a WhatsApp group, or photographs a sign-up sheet, and somebody with
`members.create` retypes it. Only a few people hold that permission, so the
retyping is a bottleneck, and what does not get retyped does not exist.

`members.import_ai` adds that route. A model reads the paste, the photo or the
PDF; the result is a **draft**, reviewed by a person, and only then members.

**The division of labour is the design.** The model reads and nothing else.
Every judgement with a consequence is made by the same code the other two
routes use:

| Question                            | Decided by                       |
| ----------------------------------- | -------------------------------- |
| Is this a valid phone number?       | `parsePhone`                     |
| Which part is the surname?          | `parseFullName`                  |
| Is this person already on the roll? | `scoreRegistrationMatch`         |
| What membership stage?              | the reviewer, once for the batch |
| Does this record get written?       | the reviewer, per row            |
| Which region/cell is this heading?  | `resolveStructure`, server-side  |
| Who is the "Kwame" who leads it?    | the reviewer, from candidates    |

The reason is §4's reason, applied to a less reliable source. The duplicate
scorers in `src/lib/duplicate-match.ts` were calibrated against _this_ roster
— against "Yeboah Solomon / Solomon Yeboah" being one person and two
unrelated people sharing an Akan day-name. A model asked the same question
answers confidently either way, and a second uncalibrated opinion that
disagrees with the Duplicates queue is worse than no opinion.

`scoreRegistrationMatch` is used rather than the importer's `scoreMemberPair`
deliberately: this is the registration-desk situation — a thin record, in
front of somebody who can still walk away — and the importer's scorer, tuned
for two complete records, stays quiet about exactly the near-miss spellings a
model reading handwriting produces.

**Nothing is auto-merged**, exactly as in §9.4. A close match is shown in the
review dialog with a one-click "Keep both", and after import the pair goes to
`merge_candidates` like any other.

**Drafts persist** (`ai_import_drafts`). A reading costs money and seconds, a
review may need somebody to go and ask, and `import_rows` already establishes
that lossy input keeps its provenance forever. The uploaded **bytes are not
kept** — filename, media type and size only. A photo of a sign-up sheet is a
page of other people's details, and an un-surfaced, un-pruned second store of
those is not something to create by accident.

**The list's headings become structure, proposed and never assumed.** A real
list is "MPOASE AREA", then "Community Nine Cell (Cell leader: Esi)", then
forty names. The model copies those two strings verbatim onto each person
(`regionName`, `cellName`) and reports a stated leader separately in
`cellLeaders`; it matches nothing, because it has never seen the group tree.
`resolveStructure` in `member-ai-import.ts` does the matching, against the
real tree, and produces a `StructurePlan` held on the draft:

- An **exact** region+cell match (after normalising case, punctuation and the
  decorative words "cell", "area", "zone") files the person straight into that
  cell, with no plan row. It is not a judgement call.
- A **near** cell match becomes a plan row offering the existing cell —
  "Comm. 1" next to "Community One" — because two cells a letter apart is the
  failure this exists to prevent, and it is not undoable by the person who
  caused it.
- **No match** becomes a plan row proposing the cell, switched on by default.
- Cells match **only within their resolved region**. Two regions may each have
  a "Grace" and the unique index permits exactly that, so a church-wide name
  lookup would file somebody under the wrong region's group.
- A region is reused on a near match, which is laxer than the cell rule on
  purpose: a region owns no attendance, so mis-filing a cell is draggable,
  while a second "Tema" quietly halves every regional report.

A **named leader is never resolved to a person by the model or the server.**
`Kwame` matches four people on this roster, so the plan row offers the
candidates with their phone numbers — the one field that tells two people of
the same name apart — and the reviewer picks. The server pre-picks only when
exactly one person on the roll bears that name exactly. A leader is never
written onto a cell that already has one: a WhatsApp message is not authority
to replace somebody chosen in the app.

Committing a plan that creates anything requires **`groups.create` as well as
`members.import_ai`**, checked inside `commitMemberDraft`. Reshaping the
church is a different authority from adding people to it, and without the
second permission the importer would be a side door around the former.
Switching a plan row off is not a loss: those people land in their region's
own `Unassigned` bucket, visible to that region's leader. Nobody ever lands
nowhere — which is the reason every region has a bucket at all.

**Stage and attendance belong to the row, not the batch.** The first build put
one membership stage in the footer and applied it to everyone; it silently
relabelled established members as first timers, which drives follow-up at
people who do not need it. Both now live on the draft row — a template
spreadsheet supplies the stage per person from its own "first time" column,
and the review toolbar changes either in bulk for the ticked rows. The only
genuinely batch-wide settings left are the cell and the gathering.

**Marking people present.** The dialog can register the imported people at
a gathering and mark them present in the same action. Two separate fields,
because they are two separate claims and attendance figures get disputed:
somebody entered from a sign-up sheet on Thursday registered at Sunday's
service without necessarily being marked present at it by this import. The
guards are `createMember`'s, unchanged — `attendance.create` is re-checked
server-side, and the service is locked `FOR UPDATE` and re-read inside the
transaction so a roll closing mid-import cannot be written into after it was
signed off (§4.1: closing the roll is the moment unmarked members become
absences, so a late write silently changes a published figure).

**One door, two readers.** §9's spreadsheet importer and this one are now the
same button. A sheet whose columns we recognise is parsed on our own server
and never reaches a model; anything else goes to the AI, a spreadsheet among
them being handed over as text rather than as a file that no provider accepts.
Both produce the same draft, so there is one review screen, one set of flags
and one commit path. The old `importMembers` endpoint — which wrote ~1,000
members straight to the roll with no review — was deleted along with the
`imports.read`/`imports.create` permissions; `pnpm import:members` still
exists for a terminal, and is now the only way to bypass review.

**Review is scaled to the file.** Under 150 people it is row-by-row; above it,
a summary. A dialog listing 1,000 rows claims an inspection nobody performs,
and per-row roster matching at that size is a million comparisons inside one
request. Large imports get their duplicates the way §9.3 always did.

**Unfinished reviews are not allowed to vanish.** The number of people sitting
in a saved draft is the first entry under "Needs your attention" on the
dashboard. These are people somebody wrote down and started adding who are on
no roll at all; every other item on that list is a record that exists and is
merely incomplete.

**Cross-border transfer.** This is the only part of the app that sends member
details to a third party, and it sends them outside Ghana — a Data Protection
Act decision, not a deployment detail. Three things narrow it: the roster is
never sent (matching happens locally, after the model answers, against data
the model never sees); the permission is separate from `members.create`, so
granting it is deliberate and visible on the Roles screen; and the dialog says
so in plain words on the screen where the person presses the button.
