import { spawn } from 'node:child_process'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import { Client } from 'pg'

// Each Worker's Cloudflare build pins its own DEPLOY_BRANCH and secret
// DATABASE_URL. Feature branches have no build trigger or migration credentials.
const target = process.env.DEPLOY_BRANCH
const branch = process.env.WORKERS_CI_BRANCH
if (
  process.env.WORKERS_CI !== '1' ||
  (target !== 'main' && target !== 'staging') ||
  branch !== target
) {
  throw new Error(
    'Deployment refused: only the matching main or staging Cloudflare build may deploy.',
  )
}
if (!process.env.DATABASE_URL) throw new Error('Deployment database URL is missing.')
if (new URL(process.env.DATABASE_URL).hostname.includes('-pooler.')) {
  throw new Error('Migrations require a direct database URL, not the pooled endpoint.')
}

const client = new Client({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 15_000,
  statement_timeout: 300_000,
})

try {
  await client.connect()
  // Use a direct Neon connection: session locks cannot cross transaction pools.
  // Hold this lock through deployment so two builds cannot migrate concurrently.
  await client.query('SELECT pg_advisory_lock(716204, 1)')
  await migrate(drizzle(client), { migrationsFolder: './drizzle' })

  const args =
    target === 'main'
      ? ['wrangler', 'deploy', '--config', '.output/server/wrangler.json']
      : ['wrangler', 'deploy', '--config', '.output/server/wrangler.json', '--env', 'staging']
  await new Promise<void>((resolve, reject) => {
    // Migration credentials belong to this process, not the uploader.
    const { DATABASE_URL: _databaseUrl, ...uploadEnv } = process.env
    const child = spawn('pnpm', ['exec', ...args], { stdio: 'inherit', env: uploadEnv })
    child.on('error', reject)
    child.on('exit', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`Cloudflare deployment failed (exit ${code}).`))
    })
  })
} finally {
  // Disconnect also releases the session advisory lock after any failure.
  await client.end()
}
