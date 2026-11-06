# Decisions taken, not yet all built

Design calls made by Nana on 2026-10-30, recorded so they are not re-litigated
or forgotten. Each says what was chosen and, where it matters, what was
rejected — the rejected option is usually the one someone will suggest again.

Status: **pending** means agreed but not built.

---

## 1. Approval before closing a roll — built

Closing a roll used to need only `attendance:record`. It now needs approval.

| Question                       | Decision                                                                                                   |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| The roll while it waits        | **Locks as "submitted"**, but the submitter can **withdraw** it to keep editing, which cancels the request |
| Who may approve                | **admin, pastor, secretary**                                                                               |
| How an approver hears about it | **In-app queue on the dashboard**, like the existing "gatherings are still open" banner. No SMS            |
| Admin standing next to you     | **Re-enters their own password** in a dialog on the marker's phone, approving on the spot                  |

Notes that follow from this:

- Locking is what makes approval mean anything: the approver must be approving
  the numbers they were shown. Withdrawal is the escape hatch for "someone
  arrived late", and it cancels rather than silently mutating a pending request.
- In-person approval must be attributed to the **approver** in the audit log,
  not to whoever is holding the phone. Re-entering the password is what proves
  it was really them — this is the only reason to ask for a password again.
- No SMS, deliberately: the Sender ID is still unapproved and the queue costs
  nothing.

As built, with two things decided during implementation rather than before it:

- **Approving your own submission is refused.** One person pressing two buttons
  is not a second pair of eyes. An approver who marked the roll themselves uses
  the direct close instead, which is honest about being one person's decision.
- **The in-person dialog is rate-limited, per service, through the audit log.**
  Five wrong passwords in fifteen minutes and that route shuts until it
  expires. Better Auth limits its own sign-in endpoints, but this is our own
  server function, so nothing otherwise stood between a borrowed phone and an
  offline-speed guess at a pastor's password. The counter lives in the audit
  log because Workers isolates are discarded between requests, so an
  in-process counter would reset constantly and protect nothing.
- Every refusal — no such account, wrong password, deactivated, not an
  approver, self-approval — returns **one** message. The dialog is typed on a
  phone that by assumption is not the approver's, so it must not become an
  oracle for who can approve.

## 2. Cell leaders are members, not logins — built

Today `groups.leader_user_id` points at `user.id`, so the leader dropdown can
only offer the two people who have logins.

- The leader becomes a **member** reference. Any of the ~910 can lead a cell,
  including the 70 with no phone number.
- Being a leader does **not** create a login. A separate, explicit **"Give
  access"** action creates one when you actually want that person in the app.
  Rejected: auto-creating a login per leader — it would hand app access to
  every cell leader, and app access means member data including minors.
- A granted account gets `group_leader`, a generated password and
  `mustChangePassword`.
- Password delivery: **by SMS**, once SimplySend is live. Until then the app
  must **show it once on screen** and must NOT fall back to the dry-run
  provider, which writes the message body to the Worker log — that would put a
  credential in the logs.
- The existing Dansoman leader is a user with no linked member record, so the
  migration clears it and Nana re-picks the member. One cell.
- The picker must be **searchable**. A 910-row `<Select>` is unusable on a
  phone. As built it is a type-to-filter listbox drawing at most 40 matches
  with a count of the rest.

## 3. Birthday messages — built

Nobody on the roll has an exact date: 0 of 910 have `birth_date`, 905 have only
`birth_month`. The column already exists; the old Google Form never asked.

- Collect dates **two ways**: a date field on the **member edit form**, and a
  **"missing birthdays" worklist** filterable by cell so a leader can be handed
  their own list.
- Sending is **automatic, with a kill switch** — a daily job sends them, a
  setting pauses it, and a daily cap limits the blast radius.
  Rejected: a draft queue for approval. Also rejected: unbounded automatic
  sending.
- Consequences to build for, not discover: a cron that retries must not text
  anybody twice, so sends need an idempotency record per member per year. The
  kill switch has to be reachable by someone who is not a developer. The cap
  needs a defined behaviour when it is hit — it should report, not fail quietly.

As built, with the decisions taken during implementation:

- **Idempotency is the `birthday_greetings` primary key**, `(member_id, year)`,
  claimed by an insert _before_ the provider is called. A crash mid-send
  therefore leaves a row claiming more than happened — accepted deliberately: a
  greeting nobody received can be re-sent by hand, two greetings cannot be
  un-sent. Keyed on year, not date, so a 29 February birthday greeted on the
  28th still counts as greeted.
- **A failed send keeps its row.** Clearing it to allow a retry would turn a
  provider timeout — where the text may well have arrived — into a second text.
- **The switch defaults to off**, and lives on `/sms/birthdays` as the first
  control on the screen. The daily cap defaults to 25: a normal day here is one
  or two birthdays, so anything near it means the dates are wrong rather than
  the day being remarkable. Anybody over the cap is reported, never dropped.
- **A dry-run provider reports "sent nothing" and writes no rows.** It does not
  log a pretend success — the job's whole output is a count somebody will
  trust, and an unreachable person must still be reachable by the next real run.
- **The trigger is an HTTP endpoint**, `POST /api/birthdays/run` with a shared
  secret, not a Workers Cron Trigger: a cron trigger needs a `scheduled`
  export and Nitro owns the Worker entry. A missing secret returns 503 rather
  than running unauthenticated — the opposite trade from the SMS webhook, which
  must answer 200 because SimplySend never retries.
- **The scheduler is its own Worker**, `workers/birthday-cron`, deployed
  separately with an hourly trigger. It holds no database binding, no SMS
  credentials and no member data: compromised, the worst it can do is ask the
  app to run a job the app was going to run anyway.
- **The send time is an admin setting** (`birthdays.sendHour`, default 08:00
  Accra), which is why the cron fires hourly rather than daily — the Worker
  offers an opportunity each hour and the app decides whether this is the hour.
  The person who wants the time moved is the church secretary, not whoever can
  edit a `wrangler.jsonc`. Firing 24 times a day cannot double-text anybody:
  the `(member_id, year)` row is claimed before the provider is called.
- Exact dates are collected two ways as agreed: a date field on the member form
  (which fills in the birth month and locks the picker, so the two columns
  cannot disagree) and the `/reports/missing-birthdays` worklist, filterable by
  cell and ordered month-known-first, because somebody with a month needs one
  question and somebody with nothing needs a conversation.

## 4. Password delivery: SMS or email — built

Decided 2026-10-30, after §2 shipped with SMS-or-screen only.

| Question                      | Decision                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Email provider                | **Cloudflare Email Sending**, on a `qovah.com` sender, via its REST API                                           |
| Where an address comes from   | **A new optional field on the member form**. Not a worklist — unlike birthdays, nobody needs chasing for an email |
| Default when both are present | **Prefer SMS, fall back to email**, saved in `app_settings` and overridable per grant                             |
| Email as a sign-in identifier | **Yes** — phone or email both work                                                                                |

Notes that follow:

- The REST API, not the `env.EMAIL` binding. The binding is neater and needs no
  token, but it exists only inside workerd, so the one thing that matters —
  does a new leader actually receive their password — would be untestable under
  `pnpm dev` until it reached production. CLAUDE.md §4 exists for that.
- `EMAIL_DRY_RUN` stays `true` until `qovah.com` is onboarded under Email
  Service with SPF/DKIM live. An unverified sender does not fail loudly, it
  just never arrives — and this password cannot be looked up afterwards.
- The email dry-run provider **never prints the message body**, unlike the SMS
  one. Same rule as §2: a credential in a log is a credential leak. It still
  delivers nothing, so password delivery falls back to the screen either way.
- A real address becomes the login's `user.email` instead of the synthetic
  `@ghlc.invalid` placeholder, which is what makes email sign-in work. The
  login page already accepted either identifier; until now no account had a
  real address for it to match.
- Consequence accepted: an account can now exist with **no phone number**, for
  a member who has only an email. Previously impossible, and it is why
  `provisionUser` takes both as optional and refuses only when both are absent.
- `members.email` is deliberately **not unique** — families share addresses.
  Uniqueness lives on `user.email`, where it belongs.

## 5. Roles are data, not code — built

Decided 2026-10-30. Replaces ARCHITECTURE.md §5's four hardcoded roles.

| Question                 | Decision                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------- |
| Granularity              | **Full CRUD matrix per feature** — 47 permissions as `feature.action` across 14 features |
| Own cell vs whole church | **A scope setting on the role**, not paired permission names                             |
| The four existing roles  | **Seeded, fully editable, nothing protected** — including Administrator                  |
| Roles per login          | **Several, and permissions combine** as a union; scope takes the widest                  |

Notes that follow:

- `roles.update` is effectively full control of the app: anybody holding it
  can grant themselves anything, including on a role they already hold. That
  is inherent to letting administrators define roles, so the roles screen says
  so next to the checkbox rather than pretending otherwise.
- **Reversed the same day: there is now one protected role.** Nothing being
  protected was the original choice, and seeing a screen full of deletable
  roles changed Nana's mind. A _separate_ role — `superuser`, "System
  Administrator" — rather than a lock on Administrator, so day-to-day admin
  stays tunable without touching the safety net. It:
  - **always carries every permission**, resolved at request time rather than
    read from `role_permissions`, so a permission added in a later release is
    included the moment it exists;
  - **cannot be edited or deleted** through the app;
  - **cannot be left with nobody holding it** — enforced per role, and
    deactivating the last holder is refused too, since a banned account
    resolves to no access and would leave the door shut just as firmly.
    Granted by migration 0016 to everyone who held Administrator, because a
    protected role nobody holds protects nothing.
- `pnpm tsx scripts/grant-role.ts --phone … --restore-admin` still exists and
  now restores the protected role. It should never be needed, which is the
  point of keeping it.
- A permission is a **plain string**, not a foreign key. The set is defined by
  the code that enforces it, not by rows an administrator can add, so a grant
  naming a permission the code no longer has is ignored rather than dangling.
- There is **no granted/denied tri-state**. Roles combine as a union, so a
  deny on one role would have no coherent meaning against a grant on another.
- **The scope setting was removed the same day it was built.** It was resolved
  per request and shown on the roles screen, but it narrowed nothing: every
  query returned the whole church regardless. A switch that does nothing is
  worse than no switch, because the screen promises what the server will not
  keep. Note the old `member:read:group` capability it was modelled on never
  filtered either — cell leaders have always seen the whole roster — so this
  removed a promise, not a protection. If per-cell limiting is wanted, it
  belongs in a permission that each query enforces (`members.read.own_cell`
  beside `members.read`), not a flag every future query must remember to
  consult. Dropped in migration 0015.
- Role assignment and role editing both send the **complete set**, not a
  delta, so two administrators editing at once cannot interleave into a
  combination neither of them chose.
- Deleting a role that people hold is **refused**, with a count. Cascading the
  assignments away would silently reduce what its holders can do, which on a
  Sunday morning reads as the app breaking rather than as a setting change.
- `user.role` survives as a denormalised label because Better Auth declares it
  and years of audit rows name it. It authorises nothing.

### What the translation got wrong, and how it was caught

Translating four hardcoded roles into 47 permissions was the risky part, and
two mistakes made it past review into migration 0012. Both were caught by the
check suites, which is the argument for having them:

- The Cell Leader role lost the ability to **open a gathering**. `openService`
  used to be gated on `attendance:record`, which every role held, so a leader
  arriving first on a Sunday could start the morning. Fixed in 0013.
- `service:manage` covered **all** service and service-type operations, but
  only the read/create/update half was carried onto Pastor and Secretary, and
  the Cell Leader wrongly gained the ability to list kinds of gathering. Fixed
  in 0014.

Migrations are append-only here, which is why there are three rather than one
tidy file: 0012 had already run, and editing a migration that has run makes
the local, preview and production databases drift apart.

## 6. Duplicate review: fix the fields, or delete outright — built

Decided 2026-10-31. "Keep this one" was the only decision available, and it
always did the same thing: tombstone the other record and copy its values into
the survivor's **gaps** only.

| Question                       | Decision                                                |
| ------------------------------ | ------------------------------------------------------- |
| When neither record is right   | **Edit the fields, free text, before merging**          |
| When a record should not exist | **Delete it outright** — a real DELETE, not a tombstone |

Notes:

- A reviewed field beats **both** records, including a value the survivor
  already has. Gap-filling alone can never fix the common case: one row in
  shouting capitals, the other misspelled.
- Only **text** fields are editable. Gender, birth month, marital status and
  the dates are typed columns, so a free-text box for them could only fail at
  save time. Where those differ, choosing which record to keep is the honest
  answer, and the dialog says so instead of offering a box that cannot work.
- **Deletion is the one destructive action in the app**, and it was asked for
  knowing that. Three things make it survivable rather than safe:
  - it needs `members.delete`, which no seeded role but Administrator has;
  - the complete row and the cascade counts go into the audit log **first**,
    so the person can be re-entered by hand;
  - `fetchDeletionImpact` puts the consequence on screen beforehand.
- The consequence worth stating plainly: member rows cascade. Deleting
  somebody removes their attendance, and an attendance row inside a **closed**
  roll is a published figure — reports that said "412 present" start saying 411. The dialog names how many closed rolls are affected, and requires the
  word `delete` to be typed. The attendance history is **not** recoverable from
  the audit log; only the member's own details are.
- A record that has been **merged away cannot be deleted**: it is a tombstone
  carrying history for the survivor, and deleting it would take that history
  while leaving the survivor pointing at nothing.

---

## 7. Configurable workflows — implemented locally

Approved 2026-11-06. The requirement is a visual workflow builder where users
combine steps, not a selector of hardcoded automation types. The original
first-timer, ministry, and special-service examples are acceptance scenarios.

- Users connect triggers, conditions, yes/no branches, waits, repeats, and
  actions. Stop events/conditions and restart policies are configurable.
- Actions include SMS, assigned follow-up tasks, private staff notifications,
  allowed member-field changes, and ministry membership changes.
- Active dates and sending hours are both configurable. Recipients can differ
  from the person who triggered the workflow.
- For the example first-timer sequence, enrollment survives promotion to
  Regular. Attendance stops pending follow-ups; a later absence starts fresh.
  Activation includes existing matches at the next applicable step. These are
  policies in the builder, not rules forced on every workflow.
- Drafts perform no work. Publishing pins a version; editing requires a pause,
  and existing runs retain their published version. Revoking the publishing
  account's required permission pauses its workflows.
- Staff notifications use an in-app inbox. Sending a phone notification is an
  SMS action. Follow-up tasks are visible, assignable work with completion state.
- Transactional database triggers record source events, including changes made
  outside the interactive forms. Imported member inserts suppress registration
  events, and causal origin prevents workflow-generated feedback.
- An SMS provider timeout can mean delivery happened. Record an unknown outcome
  and do not blindly resend. Internal actions use transactional effect records.

This implementation adds migrations and local verification. Production migration,
deployment, scheduler provisioning, and live-message acceptance have not been
performed as part of this work. Birthday decisions in §3 remain unchanged.

## Still unanswered

- Whether any role other than admin/pastor may draft an SMS campaign.
- What happens to people whose birth date is never collected. They currently
  appear on the month report and never receive a greeting.
- What should schedule `POST /api/birthdays/run`, and at what hour in Accra.
- Whether any custom role beyond the seeded four is actually wanted yet, and
  what it should be allowed to do.
- Whether a member's email should also be used for anything other than
  delivering a first password. Nothing else sends email today.
