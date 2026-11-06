type Env = { TARGET_URL: string; AUTOMATION_CRON_SECRET: string }
export default {
  async scheduled(_event: ScheduledController, env: Env): Promise<void> {
    if (!env.TARGET_URL || !env.AUTOMATION_CRON_SECRET)
      throw new Error('Configure TARGET_URL and AUTOMATION_CRON_SECRET.')
    const response = await fetch(env.TARGET_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.AUTOMATION_CRON_SECRET}` },
      signal: AbortSignal.timeout(50000),
    })
    console.info(JSON.stringify({ job: 'automation-cron', status: response.status }))
    if (!response.ok) throw new Error(`Automation runner returned ${response.status}`)
  },
} satisfies ExportedHandler<Env>
