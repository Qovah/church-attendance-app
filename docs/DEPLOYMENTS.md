# Branches and deployment

Feature branches are reviewed into `staging`. After staging verification, promote
the changes into `main`.

| Branch           | Destination                                         | Database                       |
| ---------------- | --------------------------------------------------- | ------------------------------ |
| `main`           | `https://ghlc-attendance.qovah.workers.dev`         | Production Neon database       |
| `staging`        | `https://ghlc-attendance-staging.qovah.workers.dev` | Existing preview Neon database |
| Feature branches | CI checks on pull requests; no deployment           | Local or disposable database   |

## Checks and protection

`.github/workflows/quality.yml` checks pull requests into both branches and pushes
to them. It builds and scans the client, generates the route tree, typechecks,
lints, and checks formatting. It receives no database or deployment credentials.

The protections are in `.github/branch-protection.json`: require an up-to-date
pull request, the `Quality checks` job, and resolved discussions; require zero
approving reviewers; block force pushes and deletion; apply the rules to
administrators too. Re-apply after any change with:

```bash
bash scripts/protect-branches.sh
```

Applied to `main` and `staging` on 2026-10-31, when the repository moved to the
`Qovah` organisation. Protection on a private repository needs a paid plan,
which is why it could not be applied while the repository sat in a personal
account; the organisation is on the Team plan.

`enforce_admins` is on, so nobody pushes to `main` or `staging` directly any
more, including whoever owns the organisation. Both branches move by pull
request.

**`Quality checks` is a required check, so it has to be able to run.** It is
billed to the organisation's Actions minutes, and a run that is refused for
budget reasons fails in about three seconds with "The job was not started
because an Actions budget is preventing further use" — which looks like a
broken test suite and blocks every merge until the spending limit is raised.

## Cloudflare build settings

Only `main` and `staging` may run deployments. Each environment's build runs:

```bash
pnpm check:client && pnpm typecheck && pnpm lint && pnpm format:check && pnpm build
```

The deploy command is `pnpm deploy:ci`. Each environment pins `DEPLOY_BRANCH`
to its tracked branch and stores its own direct Neon `DATABASE_URL` as a secret
build variable. Cloudflare supplies `WORKERS_CI` and `WORKERS_CI_BRANCH`.
`scripts/deploy-ci.ts` rejects mismatches before connecting to Postgres.

The deployment script applies committed Drizzle migrations, then publishes
production for `main` or the `staging` Wrangler environment for `staging`. A Postgres
session advisory lock covers migration and upload, serializing concurrent runs
against the same database. Use the direct endpoint, not Neon's `-pooler` endpoint.
Database credentials are removed from the uploader's environment.

All three Workers are connected to `Qovah/church-attendance-app` through Workers
Builds. The app Workers track `main` and `staging`, respectively. Both build from
the repository root, use Node 24, and run the checks above before `pnpm deploy:ci`.
Automatic builds are enabled and preview builds are disabled on every Worker.
Build configuration can be managed through the Cloudflare Workers Builds API;
it requires a user-scoped token with Workers Builds Configuration edit access.

`ghlc-birthday-cron` tracks `main` and watches `workers/birthday-cron/*`,
`package.json`, and `pnpm-lock.yaml`. Its build command is:

```bash
pnpm exec wrangler deploy --dry-run --config workers/birthday-cron/wrangler.jsonc
```

Its deploy command checks the branch before publishing the scheduler:

```bash
test "$WORKERS_CI_BRANCH" = main && pnpm exec wrangler deploy --config workers/birthday-cron/wrangler.jsonc
```

The scheduler retains its existing runtime secret and hourly cron. It has no
database migration credential and no staging deployment.

Do not put a migration URL in the shared Preview build base configuration or
enable automatic feature previews. Feature migrations must first be tested in a
local or disposable database, then reach the shared database through `staging`.
Manually deploying feature code against the staging Hyperdrive would still share
its data and schema; a branch name does not isolate a database.

Runtime database access uses the Hyperdrive bindings in `wrangler.jsonc`:
production and staging have separate Hyperdrives and Neon databases. Staging
keeps SMS and email in dry-run mode, and has its own `BETTER_AUTH_SECRET`.

## Migrations and rollback

A migration runs before the new Worker is published. Keep it compatible with
the previous deployed version: add columns or tables first, ship code using them,
and remove obsolete structures in a later release. This also matters when an
upload fails after a migration succeeds. Reverting a Worker deployment does not
revert its database schema. Never use `db:push`, reset, or seed on a shared
environment as part of deployment.
