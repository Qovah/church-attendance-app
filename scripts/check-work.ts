/** Exercises task ownership and private inbox boundaries over HTTP with isolated fixtures. */
import 'dotenv/config'
import assert from 'node:assert/strict'
import { and, eq, inArray } from 'drizzle-orm'
import { toJSON } from 'seroval'
import { db, pool } from '../src/db'
import { auditLog, rolePermissions, roles, user, userRoles } from '../src/db/schema'
import { followUpTasks, staffNotifications } from '../src/db/schema/work'
import { auth } from '../src/lib/auth'

const BASE = process.env.BETTER_AUTH_URL ?? 'http://localhost:3000'
const PASSWORD = 'work-check-password-not-a-secret'
const prefix = `zzcheck-work-${crypto.randomUUID()}`
const userIds: string[] = []
let roleId: string | undefined
let cookie = ''
let passed = 0

function check(label: string, condition: boolean) {
  assert.ok(condition, label)
  passed += 1
  console.info(`PASS ${label}`)
}

async function call(name: string, data: unknown, method: 'GET' | 'POST' = 'POST') {
  const id = Buffer.from(
    JSON.stringify({
      file: '/src/lib/server/work.ts?tss-serverfn-split',
      export: `${name}_createServerFn_handler`,
    }),
  ).toString('base64url')
  const payload = JSON.stringify(toJSON({ data }))
  const response = await fetch(
    `${BASE}/_serverFn/${id}${method === 'GET' ? `?payload=${encodeURIComponent(payload)}` : ''}`,
    {
      method,
      headers: {
        'Content-Type': 'application/json',
        'x-tsr-serverFn': 'true',
        Origin: BASE,
        Cookie: cookie,
      },
      ...(method === 'POST' ? { body: payload } : {}),
    },
  )
  const text = await response.text()
  return { ok: response.ok && !text.includes('$TSR/Error'), text }
}

async function makeUser(suffix: string, phoneNumber: string): Promise<string> {
  const ctx = await auth.$context
  const account = await ctx.internalAdapter.createUser(
    {
      name: `${prefix}-${suffix}`,
      email: `${prefix}-${suffix}@example.invalid`,
      emailVerified: false,
      phoneNumber,
      phoneNumberVerified: true,
      banned: false,
      role: 'none',
    },
    { method: 'admin' },
  )
  userIds.push(account.id)
  await ctx.internalAdapter.createAccount({
    userId: account.id,
    providerId: 'credential',
    accountId: account.id,
    password: await ctx.password.hash(PASSWORD),
  })
  if (!roleId) throw new Error('Missing fixture role')
  await db.insert(userRoles).values({ userId: account.id, roleId })
  return account.id
}

async function main() {
  check('anonymous task list is refused', !(await call('fetchTasks', {}, 'GET')).ok)
  check('anonymous inbox is refused', !(await call('fetchNotifications', {}, 'GET')).ok)
  const [role] = await db
    .insert(roles)
    .values({ slug: prefix, name: prefix })
    .returning({ id: roles.id })
  if (!role) throw new Error('Could not create fixture role')
  roleId = role.id
  await db.insert(rolePermissions).values(
    ['tasks.read', 'tasks.create', 'tasks.update', 'notifications.read'].map((permission) => ({
      roleId: role.id,
      permission,
    })),
  )
  const mine = await makeUser('mine', '+233240000079')
  const other = await makeUser('other', '+233240000078')
  const signedIn = await fetch(`${BASE}/api/auth/sign-in/phone-number`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phoneNumber: '+233240000079', password: PASSWORD }),
  })
  assert.ok(signedIn.ok, 'fixture sign-in')
  cookie = signedIn.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ')
  assert.ok(cookie, 'fixture session cookie')
  const created = await call('createTask', {
    title: `${prefix}-own-task`,
    description: 'Call the member',
    assigneeUserId: mine,
    dueAt: null,
    memberId: null,
  })
  check('staff can create assigned task', created.ok)
  const [ownTask] = await db
    .select()
    .from(followUpTasks)
    .where(and(eq(followUpTasks.createdBy, mine), eq(followUpTasks.title, `${prefix}-own-task`)))
  assert.ok(ownTask)
  const [foreignTask] = await db
    .insert(followUpTasks)
    .values({ title: `${prefix}-foreign-task`, assigneeUserId: other, createdBy: other })
    .returning({ id: followUpTasks.id })
  assert.ok(foreignTask)
  const listed = await call('fetchTasks', { status: 'all', offset: 0 }, 'GET')
  check('task list includes own task', listed.ok && listed.text.includes(`${prefix}-own-task`))
  check('task list excludes foreign task', !listed.text.includes(`${prefix}-foreign-task`))
  const taskPage = await fetch(`${BASE}/tasks`, { headers: { Cookie: cookie } })
  const taskHtml = await taskPage.text()
  check('task page renders assigned work', taskPage.ok && taskHtml.includes(`${prefix}-own-task`))
  check(
    'cannot complete another account task',
    !(await call('updateTaskStatus', { id: foreignTask.id, status: 'completed' })).ok,
  )
  check(
    'can complete assigned task',
    (await call('updateTaskStatus', { id: ownTask.id, status: 'completed' })).ok,
  )
  const [completed] = await db.select().from(followUpTasks).where(eq(followUpTasks.id, ownTask.id))
  check(
    'completion is persisted with timestamp',
    completed?.status === 'completed' && completed.completedAt !== null,
  )
  check(
    'can reopen assigned task',
    (await call('updateTaskStatus', { id: ownTask.id, status: 'open' })).ok,
  )
  const [note] = await db
    .insert(staffNotifications)
    .values({ title: `${prefix}-own-note`, userId: mine })
    .returning({ id: staffNotifications.id })
  const [foreignNote] = await db
    .insert(staffNotifications)
    .values({ title: `${prefix}-foreign-note`, userId: other })
    .returning({ id: staffNotifications.id })
  assert.ok(note && foreignNote)
  const inbox = await call('fetchNotifications', {}, 'GET')
  check('inbox contains own notification', inbox.ok && inbox.text.includes(`${prefix}-own-note`))
  check('inbox excludes foreign notification', !inbox.text.includes(`${prefix}-foreign-note`))
  const inboxPage = await fetch(`${BASE}/notifications`, { headers: { Cookie: cookie } })
  const inboxHtml = await inboxPage.text()
  check(
    'staff inbox page renders own notification',
    inboxPage.ok && inboxHtml.includes(`${prefix}-own-note`),
  )
  check(
    'cannot mark another inbox notification read',
    !(await call('markNotificationRead', { id: foreignNote.id, read: true })).ok,
  )
  check(
    'can mark own notification read',
    (await call('markNotificationRead', { id: note.id, read: true })).ok,
  )
  const [read] = await db
    .select()
    .from(staffNotifications)
    .where(eq(staffNotifications.id, note.id))
  check('read state persisted', read?.readAt !== null)
  await db.update(user).set({ banned: true }).where(eq(user.id, other))
  check(
    'inactive assignee refused',
    !(await call('createTask', { title: 'Do not create', assigneeUserId: other })).ok,
  )
  check(
    'empty task title refused',
    !(await call('createTask', { title: '  ', assigneeUserId: mine })).ok,
  )
  console.info(`${passed} work checks passed.`)
}

main()
  .catch((error: unknown) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(async () => {
    if (userIds.length > 0) {
      await db.delete(followUpTasks).where(inArray(followUpTasks.createdBy, userIds))
      await db.delete(staffNotifications).where(inArray(staffNotifications.userId, userIds))
      await db.delete(auditLog).where(inArray(auditLog.actorUserId, userIds))
      const ctx = await auth.$context
      for (const id of userIds) await ctx.internalAdapter.deleteUser(id)
    }
    if (roleId) await db.delete(roles).where(eq(roles.id, roleId))
    await pool.end()
  })
