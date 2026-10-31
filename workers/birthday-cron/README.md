# ghlc-birthday-cron

Calls `POST /api/birthdays/run` on the main app once an hour. That is all it
does: it holds no database binding, no SMS credentials and no member data.

It fires hourly rather than daily because **the send time is an admin setting**
(`birthdays.sendHour`, on the app's SMS → Birthday messages screen). This
Worker gives the app an opportunity each hour; the app decides whether this is
the hour. Changing the time therefore needs no deploy.

Firing 24 times a day cannot double-text anybody: the app claims a
`(member_id, year)` row before calling the SMS provider.

## Deploy

```bash
cd workers/birthday-cron
npx wrangler secret put BIRTHDAY_CRON_SECRET   # same value as the app's
npx wrangler deploy
```

The secret must match `BIRTHDAY_CRON_SECRET` on the `ghlc-attendance` Worker.
Without it the endpoint answers 503 and nothing is sent — it fails closed,
because this route spends SMS credits.

## Checking it

```bash
npx wrangler tail --name ghlc-birthday-cron
```

Every invocation logs, including the skips, because "it ran and it was not the
hour" and "it never ran" are different problems.
