# Automation scheduler

This separate Worker calls the application's `POST /api/automations/run` every
minute. It has no database binding or SMS credentials. The app evaluates
published workflow graphs, advances due steps, and records outcomes.

It is independent of `workers/birthday-cron`; birthday configuration and its
hourly scheduler are unchanged.

## Setup when deployment is authorized

Apply the committed application migrations and publish the corresponding app
code first. Generate a dedicated shared secret with `openssl rand -hex 32`, then
store the same value as `AUTOMATION_CRON_SECRET` on both the app Worker and this
scheduler. Enter secrets through Wrangler's prompt rather than command arguments.

From the repository root, configure the app secret for the intended environment:

```bash
pnpm exec wrangler secret put AUTOMATION_CRON_SECRET --config wrangler.jsonc
```

For staging, use the app's `--env staging` and a separate scheduler name and
configuration. Never reuse a production scheduler target for a local test.

After provisioning the scheduler Worker in the intended Cloudflare account,
store its matching secret:

```bash
pnpm exec wrangler secret put AUTOMATION_CRON_SECRET --config workers/automation-cron/wrangler.jsonc
```

Set `TARGET_URL` to the complete URL of the chosen app endpoint, then deploy:

```bash
pnpm exec wrangler deploy --config workers/automation-cron/wrangler.jsonc \
  --var 'TARGET_URL:https://<app-host>/api/automations/run'
```

Replace `<app-host>` with the intended host. The minute cron becomes active on
deployment, so configure the target app and secret before enabling it. This
implementation has not provisioned or deployed the scheduler.

## Verification and failure handling

An unconfigured app endpoint returns 503; an invalid bearer credential returns 401. A runner failure returns 500. Scheduler logs contain the HTTP status and
report non-success responses as errors, without logging secrets or message text.

Use an isolated local database, fake secrets, and `SMS_DRY_RUN=true` for checks.
Simulation performs no actions. The normal runner defers SMS when the provider is
in dry-run mode; tasks and in-app notifications still represent real writes to
that local database. Check the workflow history and task/inbox screens for those
outcomes. Ambiguous SMS dispatches remain unknown rather than being blindly
retried.

Pause workflows in the app or disable this Worker's cron to stop unattended
processing. A pause cannot recall an SMS already dispatched. The runner also
pauses a workflow if its publishing account loses required permissions.
