import { createFileRoute } from '@tanstack/react-router'
import { runAutomations } from '@/lib/server/automation-job'
async function handle(request: Request): Promise<Response> {
  const secret = process.env.AUTOMATION_CRON_SECRET
  if (!secret)
    return Response.json({ error: 'Automation scheduler is not configured.' }, { status: 503 })
  const provided = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
  let diff = provided.length ^ secret.length
  for (let i = 0; i < secret.length; i++)
    diff |= secret.charCodeAt(i) ^ (provided.charCodeAt(i) || 0)
  if (diff) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    return Response.json(await runAutomations())
  } catch {
    console.error(JSON.stringify({ job: 'automations', error: 'Runner failed.' }))
    return Response.json({ error: 'Automation run failed; inspect server logs.' }, { status: 500 })
  }
}
export const Route = createFileRoute('/api/automations/run')({
  server: { handlers: { POST: ({ request }) => handle(request) } },
})
