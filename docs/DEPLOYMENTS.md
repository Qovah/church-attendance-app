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
pnpm check:client && pnpm typecheck && pnpm lint && pnpm format:check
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

The build connection is a Cloudflare GitHub App installation, and it does not
follow a repository between GitHub accounts. After the move to `Qovah` the app
has to be installed on the organisation and each Worker's build re-pointed at
`Qovah/church-attendance-app`, in the dashboard — there is no Wrangler command
for it. Until that is done, pushes build nothing and the deployed Workers
simply stay on their last version.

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
