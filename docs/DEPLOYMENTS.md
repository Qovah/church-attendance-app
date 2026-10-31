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

The desired protections are in `.github/branch-protection.json`: require an
up-to-date pull request, the `Quality checks` job, and resolved discussions;
require zero approving reviewers; block force pushes and deletion; apply the rules
to administrators too. Apply to both existing branches with:

```bash
bash scripts/protect-branches.sh
```

GitHub currently returns HTTP 403 for protection on this private repository's
plan. The configuration file alone does not enforce protection. Upgrade the
owner's plan to GitHub Pro before applying it; keep the repository private.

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
