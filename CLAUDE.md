# Working on GHLC Attendance

Attendance and follow-up for a church of ~1,000 people in Ghana. Design and
decisions live in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); the hard-won
gotchas are in [README.md](README.md) under "Things that will bite you". Read
those before changing anything structural.

---

## 1. Never let server code reach the browser

**This is the most important rule in the repo.** It is the one mistake that is
both easy to make and silent when made.

```bash
pnpm check:client     # must pass before you consider any task done
```

Run it whenever you change **what a route imports**, add an export to anything
in `src/lib/server/`, or touch `src/start.ts`, `src/router.tsx` or a route file.

### How the leak happens

TanStack Start replaces a server module with a client stub **only if every one
of its exports is a `createServerFn`**. Add a single plain export — in practice
almost always a `fooQueryOptions` — and a route that imports it drags the
_whole module_ into the browser bundle, along with everything that module
imports at the top level.

So this is enough to leak the entire database schema:

```ts
// src/lib/server/members.ts
import { db } from '@/db'                                   // ← comes along
export const fetchMembers = createServerFn()...              // fine on its own
export const membersQueryOptions = { ... }                   // ← ruins it
```

### Why it matters

Two separate failures, neither of which announces itself:

- **Disclosure.** `@/db/schema` ships to anyone who opens devtools: every table,
  column and foreign key of a database holding ~1,000 people's phone numbers and
  home addresses, about a third of them minors. Authorisation still holds — it
  lives inside the server functions — but you have published the map.
- **Dead hydration.** If the leaked module reaches anything genuinely Node-only
  (`pg`, `node:fs`), the browser throws while evaluating it and React hydration
  dies **app-wide**. Every page goes blank, while the server returns a correct
  HTTP 200 and logs nothing. You will not find this by reading the server logs,
  and `pnpm dev` often hides it.

### What "leaked" does and does not mean

Start does **not** delete a stubbed server module. It rewrites it _in place_,
under its original path, replacing each handler body with
`.handler(createClientRpc(id))`. So seeing `src/lib/server/members.ts` in a
client sourcemap is normal and expected — it means a component imported a
server function, which is the whole point of server functions.

What must never appear is the server _code_: the drizzle schema, the postgres
driver, `requireCapability`, the SMS credentials. `pnpm check:client` tests
both — module paths for `src/db/**` and `src/lib/auth.ts`, and a scan of the
shipped bytes for server-only strings. Trust the checker over a path.

### The rule

- `src/db/**` and `src/lib/auth.ts` must never appear in a client chunk.
- A module in `src/lib/server/` should export **server functions and nothing
  else**.
- Anything a component also needs — query options, labels, formatters, shared
  constants, enum value lists — goes in a client-safe module
  (`src/lib/dates.ts` is the precedent) that imports the server function.
- `export type` is erased at compile time and is always safe. A plain
  `export function` never is.
- `src/start.ts` is part of the client entry by design. Server-only imports
  there must be **dynamic, inside a `.server()` body** — a top-level one leaks
  and `check:client` cannot see it, because the module is legitimately listed.

---

## 2. Authorise inside server functions

Every `createServerFn` is a publicly POST-able endpoint. `beforeLoad` route
guards are UX only — they stop a menu appearing, not a request succeeding.
Capability checks belong in `.middleware([requireCapability(...)])`, never in
the component.

## 3. This is real people's data

~1,000 real members, roughly a third minors, with phone numbers and home
addresses. Ghana's Data Protection Act applies.

- Never commit member data. `*.xlsx` and `docs/merge-candidates.csv` are
  gitignored; keep it that way.
- Never commit secrets. `.env` and `.dev.vars` hold a live SMS key
  (`ss_live_…`) that must never reach the browser or a server function's
  return value.
- Sending SMS spends real money and reaches real phones. `SMS_DRY_RUN=true`
  locally; check it before testing anything that sends.
- Hosting the database outside Ghana is a cross-border transfer decision, not a
  deployment detail. Ask; do not assume.

## 4. Verify in the runtime you ship

`pnpm dev` runs Node. Production runs **workerd** on Cloudflare, where a
module-scope database pool hangs instead of erroring and a browser bundle that
is merely bloated in Node can be fatal.

```bash
pnpm build && pnpm start      # the real Workers runtime, still reaching local Postgres
```

Several traps appear only here. Use it before claiming something works.

## 5. Before saying a task is done

```bash
pnpm typecheck && pnpm lint && pnpm format:check
pnpm check:client                      # server code must not be in the browser
pnpm check:<area>                      # groups | attendance | services | reports | sms
```

The `check:*` suites run against a dev server over real HTTP and assert
behaviour, not implementation. If you changed behaviour in an area, run that
area's suite and say what it reported — including failures. Do not describe
work as verified on the strength of a type-check.

## 6. Reporting

Say what actually happened. If a check failed, show it. If something was
skipped, say so. A silent wrong answer is the failure mode this codebase keeps
producing — a page that says "Never held" next to four gatherings, a blank page
with a 200 — so prefer evidence ("27/27 routes returned 200 across three
isolate reuses") over adjectives.
