# Visual automation builder implementation plan

**Goal:** Let users create their own workflows on a visual canvas by connecting triggers, conditions, branches, waits, repeats, and actions.

**Architecture:** Persist versioned workflow graphs and durable executions in Postgres. A generic interpreter advances executions through registered node behaviors. Domain adapters expose app events, fields, relationships, and actions; the engine has no first-timer, birthday, or ministry-specific workflow types.

**Tech stack:** TanStack Start, React, Drizzle, Postgres, Cloudflare Workers, existing SMS provider. Select a React canvas library after checking official documentation, licensing, accessibility, and compatibility.

Status: approved and implemented locally. Replaces the earlier fixed automation-type design. Production deployment and scheduler provisioning remain separate operational work.

## Confirmed scope

- Start from a blank visual canvas with connected steps and branches. Optional templates are editable graphs, not the only automations available.
- Configure conditions, yes/no branches, waits, repeating steps, and stop/restart rules.
- Configure audiences, recipients, intervals, active dates, and sending hours.
- Support SMS, follow-up tasks, and staff notifications. Include member-field changes and ministry membership changes as action blocks, subject to their existing permissions.
- The original examples are acceptance scenarios, not built-in workflow types.
- The example first-timer workflow retains enrollment after promotion to Regular, stops on attendance, restarts for a later absence, and enrolls existing matches at their next applicable step. These are settings users choose, not global rules.

## User-configurable blocks

**Trigger:** Choose an app event and filters, a calendar/interval schedule, or entry into a condition-defined audience. Event properties let users express first-timer registration or special-service creation without new engine logic.

**Condition and branch:** Nested all/any groups over typed fields and operators, with labeled yes/no paths. Expose member fields, ministry membership, service properties, attendance facts, elapsed time, task state, and trigger context. Explicitly distinguish captured event values from current values.

**Wait:** Wait for a duration, date/time, condition, or event related to the workflow subject. Condition/event waits can have a timeout path. Wait targets define behavior if already past: skip, run once, or choose the next future target.

**Repeat:** Repeat a connected section at a chosen interval until a condition or count is met. Require a positive interval, an exit, and bounded work per execution. Refuse cycles outside explicit repeat blocks.

**Action:** Send a personalized SMS; create and assign a follow-up task; notify selected staff; update an allowed member field; add/remove ministry membership. Resolve recipients independently of the triggering person: the person, related leaders, selected staff/members, or a saved audience.

**End and lifecycle rules:** Complete an execution, or stop it through configured conditions. Choose whether another qualifying event is ignored, starts a parallel execution, or restarts the existing one.

Developers supply supported app facts and operations. Users combine them into workflows without developers adding a new automation type. Arbitrary scripts, SQL, and outbound webhooks are outside this first release.

## Configuration policies

- Preserve trigger subject, context, and enrollment facts independently of current membership stage. Users choose whether leaving the original audience cancels enrollment.
- Scheduled workflows can operate once for an audience or once per matching person. The editor explains resulting message/task counts.
- Capture the approved saved-audience predicate in the published version. Matching people remain dynamic, while editing the saved segment does not silently alter a published workflow.
- Draft, active, paused, and archived states. Publishing creates an immutable revision. Existing runs stay pinned to their revision until explicitly canceled or migrated after preview.
- Let users select new activity only or include existing condition matches on activation. Do not replay historical events by default.
- The example absence workflow skips past milestones at activation. Someone already at four misses skips the one- and three-miss messages and waits for the next future target. Returning cancels pending steps; a new absence episode permits re-entry.
- Historical first-timer status cannot reliably be recovered for already-promoted members. Enrollment is preserved from activation onward; do not pretend the database contains missing history.
- Configure overlapping execution, re-entry, stop conditions, pause/resume, and missed-occurrence behavior explicitly. Provide readable defaults and show them before publishing.
- Proposed timezone is Accra, with minute-level schedules, inclusive date bounds, and ordinary or overnight sending windows. Expire unsent work after the end date. Sending hours constrain message actions separately from internal actions.
- Proposed staff notifications initially use an in-app inbox with read/unread state. SMS to staff uses the SMS block. Tasks have assignee, subject, due date, status, and source workflow links.
- Keep existing birthday behavior and yearly deduplication intact while introducing the builder.

## Reuse and integration

Reuse `src/lib/server/segment-engine.ts` and `src/components/segment-builder.tsx` for audience predicates, extending shared typed field/operator metadata rather than creating a second filter language.

Extract reusable attendance facts from `src/lib/server/absence.ts` without changing watchlist behavior. Respect closed counting services, membership eligibility, and interchangeable Sunday occasions. Before an absence message, recheck recorded presence even if that service roll is still open. Corrections/reopened rolls suppress invalid unsent work without rewriting sent history.

Reuse SMS provider/rendering/unit estimation/reconciliation from `src/lib/sms/` and `src/lib/server/campaigns.ts`. Extract shared internals only where necessary. Preserve manual campaign behavior and authorization.

Reuse the role matrix in `src/lib/permission-catalog.ts` and authenticated HTTP scheduler pattern in `workers/birthday-cron/`. No existing task/notification model was found in searched schemas/server/routes, so build minimal visible task and inbox features alongside their action adapters.

## Persistence and execution

Create `src/db/schema/automations.ts`, exported through `src/db/schema/index.ts`:

- `automations` / `automation_versions`: metadata, status, immutable validated graph, authorizing grant, policies, date bounds, and caps.
- `automation_events`: unique source identity, subject references, occurrence time, minimal before/after context, causal origin, and processing state.
- `automation_enrollments`: workflow/subject identity, captured enrollment facts, audience transition state, re-entry generation.
- `automation_runs`: pinned revision, subject/context, lifecycle status, stop reason, cancellation generation.
- `automation_node_runs`: node/run/iteration identity, input/output, due time, event cursor, claim/attempt state, errors. Model active branches explicitly.
- `automation_effects`: unique effect identity per node execution and recipient, dispatch state, provider reference, reconciliation outcome.
- Separate task and notification schemas for assignment, due dates, completion, inbox read state, and unique originating effect keys.

Persist because waits, history, enrollment, and crash recovery span requests. Index due work, source event processing, subject enrollment, task assignment, and notification readers. Page history and processing; no unlimited event/run scans on every tick.

Runtime flow:

1. Domain mutations commit their event in the same transaction. Initially expose member creation/update, ministry join/leave, service creation/update, attendance recording/roll closure, and task state changes. Filters express user-specific triggers.
2. Match triggers and create uniquely identified runs. Register event waits atomically with an event cursor so events arriving during wait setup cannot be lost.
3. A minute scheduler calls an authenticated runner. Claim ready nodes atomically and advance a bounded number of transitions. Persist long waits; never hold a Worker request open.
4. Evaluate branches, wait deadlines, timeout paths, and repeat iterations deterministically. Stamp action-generated events with causal run chains and prevent cross-workflow feedback loops.
5. Before an effect, recheck workflow status, revision policy, run cancellation generation, active dates, applicable window, recipient eligibility, action permissions, and caps. Serialize cancellation/pause against dispatch authorization. Already dispatched SMS cannot be recalled.
6. Commit internal effects and their mutations together. Deduplicate SMS by logical effect and normalized handset within that effect; independent workflow actions remain independent.
7. Persist SMS `dispatching` before external I/O. Provider timeout or crash after dispatch begins becomes `unknown`, with no blind automatic resend. Pre-dispatch work may be reclaimed. Distinguish provider acceptance from delivery.
8. Show run/node traces, pending and completed work, skipped/canceled steps, deferred work, failed actions, and unknown sends. Structured logs use IDs/counts/errors without phone numbers or message bodies.

Simulation uses explicit sample context and never modifies members, creates real tasks, or sends messages.

## Implementation sequence

### 1. Graph contracts and pure rules

Create client-safe `src/lib/automations/types.ts`, `catalog.ts`, and `validation.ts`, plus server-only `src/lib/server/automation-engine.ts`. Use registered node behaviors, not workflow variants. Validate graph connections, references, typed operands, required branches, repeat exits, template variables, and recipient relationships.

First write failing assertions in `scripts/check-automation-rules.ts` using existing assertion-script conventions. Cover nested conditions, both branches, event waits/timeouts, repeats, past targets, overnight windows, stop/restart, invalid graphs, and feedback loops. Run with `pnpm exec tsx scripts/check-automation-rules.ts`, implement rules, rerun to pass.

### 2. Storage and transactional events

Add schemas and generate an additive migration with `pnpm db:generate`. Review SQL/indexes before applying to a verified local test database with `pnpm db:migrate`.

Create `src/lib/server/automation-events.ts`. Inventory every writer in `members.ts`, `member-import.ts`, `attendance.ts`, `groups.ts`, and task handlers. Capture real changes only. Define import suppression/opt-in; bulk imports must not unexpectedly trigger messaging. Test rollback, request retries, unchanged edits, and event ordering.

### 3. Durable runner and actions

Create `src/lib/server/automation-job.ts`, adapters under `src/lib/server/automation-actions/`, and `src/routes/api/automations/run.ts`. Add `workers/automation-cron/` with its own shared secret and minute schedule.

Test concurrent claims, event-versus-timeout races, stop-versus-send, action-generated events, crash boundaries, repeat limits, caps, source replay, provider timeouts, and dry-run without consuming live eligibility. Define assignment and inbox authorization before exposing their actions.

### 4. Management API, tasks, notifications, permissions

Create server-function-only `src/lib/server/automations.ts`, `tasks.ts`, and `notifications.ts`, with query helpers under `src/lib/queries/`. Add workflow CRUD, graph validation, simulation, publish, pause/resume, archive, duplicate, run trace, and cancellation APIs. Add task assignment/completion and inbox read controls.

Extend permission catalog, role editor, prerequisites, and fixtures. Publishing requires permission for every action and referenced data source. Establish execution authority and suspend runs when its authorizing grant is revoked. Restrict writable member fields; never expose auth/permission changes through a generic member action. History and previews honor contact visibility permissions.

### 5. Visual editor and operational UI

Create routes under `src/routes/_app/automations/`, builder components under `src/components/automations/`, and navigation in `src/lib/navigation.ts`. Provide block palette, canvas, node configuration panel, labeled connections, validation errors, simulation trace, and publish preview.

Inspect sibling forms/dialogs for focus, keyboard shortcuts, pending/error states, and cancellation. Support keyboard node creation/editing/connecting/deletion and a readable step outline for accessibility and small screens. Persist layout positions separately from execution semantics. Creation/editing share validation and configuration controls.

Add task-list/detail controls and staff inbox with unread counts. Include empty/error/loading states. Preview existing enrollment, affected runs, recipients, and SMS unit estimates where computable. Label future-dependent branches as unknown rather than inventing exact counts.

### 6. Verify, review, and document

Add `scripts/check-automations.ts`, task/notification integration checks, and package commands. Exercise two novel workflows assembled from blocks plus the original examples, proving no workflow-specific engine changes are required.

Run `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, new checks, and affected attendance/service/SMS/birthday/import/access suites. Build and run under `pnpm build && pnpm start`; run `pnpm check:client`. Verify scheduler-to-engine-to-action using a fake provider, including ambiguous failure. Verify canvas keyboard/mobile use and actual task/inbox outcomes.

Review duplication, authorization, bounded queries, contracts, concurrency, data integrity, and failure evidence. Update README, architecture/decisions/deployment docs, `.env.example`, and scheduler instructions. Report actual verification results.

## Approval and rollout

Plan approval authorizes implementation and local verification. Production operations and live SMS are separate operational steps. Roll out additive tables, inactive workflow support, then scheduler configuration. Definitions stay inactive until users explicitly publish them.

Complete means users can build new workflows from a blank canvas, combine available blocks without developers adding an automation type, simulate/publish/pause them, and inspect durable execution history and resulting messages/tasks/notifications.

## Local verification

- Graph rules, canvas measurement preservation, workflow integration, task/inbox ownership, and a built Workers runtime smoke are covered by `check:automation-rules`, `check:automation-canvas`, `check:automations`, `check:work`, and `check:automation-runtime`.
- Browser QA covers palette drag/drop, multi-node dragging without hidden frames, full-workspace overlays, sidebar collapse/persistence, separator containment, and mobile navigation.
- Attendance, service, SMS, birthday, import, and access harnesses passed against the isolated local test database. SMS sends in workflow tests use a fake provider.
- Typecheck, lint, formatting, build, and browser bundle boundary checks passed. Existing repository lint warnings remain. No production deployment, production migration, or live SMS test was performed.
