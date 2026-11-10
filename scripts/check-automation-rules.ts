import assert from 'node:assert/strict'
import { createBlankGraph, createNode } from '../src/lib/automations/catalog'
import {
  activeOn,
  conditionMatches,
  nextScheduleAt,
  nextWindowAt,
  nodePorts,
  sendWindowOpen,
  simulateGraph,
  waitDecision,
} from '../src/lib/automations/rules'
import { validateGraph } from '../src/lib/automations/validation'
import { workflowGraphSchema } from '../src/lib/automations/types'
import type { Condition, Facts, WorkflowGraph, WorkflowNode } from '../src/lib/automations/types'

let checks = 0
function check(name: string, run: () => void): void {
  run()
  checks++
  process.stdout.write(`✓ ${name}\n`)
}
const facts: Facts = {
  'member.membershipStage': 'first_timer',
  'member.status': 'active',
  missedCount: 4,
  daysSinceAttendance: 14,
  'member.ministryIds': ['choir'],
}
const missed: Condition = { kind: 'predicate', field: 'missedCount', operator: 'gte', value: 3 }
const at = (iso: string) => new Date(iso)
const now = at('2026-11-06T10:00:00Z')
const policy = createBlankGraph().policies
check('blank workflow is a valid editable graph', () =>
  assert.deepEqual(validateGraph(createBlankGraph()), []),
)
check('nested all/any predicates preserve boolean semantics', () =>
  assert.equal(
    conditionMatches(
      {
        kind: 'all',
        conditions: [
          missed,
          {
            kind: 'any',
            conditions: [
              { kind: 'predicate', field: 'member.status', operator: 'eq', value: 'active' },
              { kind: 'predicate', field: 'missedCount', operator: 'lt', value: 1 },
            ],
          },
        ],
      },
      facts,
    ),
    true,
  ),
)
check('numeric comparisons do not coerce text', () =>
  assert.equal(conditionMatches(missed, { missedCount: '4' }), false),
)
check('missing values never satisfy inequality', () =>
  assert.equal(
    conditionMatches(
      { kind: 'predicate', field: 'member.status', operator: 'neq', value: 'deceased' },
      {},
    ),
    false,
  ),
)
check('empty all matches everyone; empty any matches nobody', () => {
  assert.equal(conditionMatches({ kind: 'all', conditions: [] }, facts), true)
  assert.equal(conditionMatches({ kind: 'any', conditions: [] }, facts), false)
})
check('list contains and text-in-list work', () => {
  assert.equal(
    conditionMatches(
      { kind: 'predicate', field: 'member.ministryIds', operator: 'contains', value: 'choir' },
      facts,
    ),
    true,
  )
  assert.equal(
    conditionMatches(
      { kind: 'predicate', field: 'member.status', operator: 'in', value: ['active', 'inactive'] },
      facts,
    ),
    true,
  )
})
check('existence handles absent and null facts', () => {
  assert.equal(
    conditionMatches(
      { kind: 'predicate', field: 'member.status', operator: 'not_exists', value: null },
      {},
    ),
    true,
  )
  assert.equal(
    conditionMatches(
      { kind: 'predicate', field: 'member.status', operator: 'exists', value: null },
      { 'member.status': null },
    ),
    false,
  )
})
check('ordinary windows include start and exclude end', () => {
  assert.equal(sendWindowOpen(policy, at('2026-11-06T08:00:00Z')), true)
  assert.equal(sendWindowOpen(policy, at('2026-11-06T18:00:00Z')), false)
})
check('overnight windows work across calendar days', () => {
  const overnight = { ...policy, sendStart: '22:00', sendEnd: '06:00' }
  assert.equal(sendWindowOpen(overnight, at('2026-11-06T23:00:00Z')), true)
  assert.equal(sendWindowOpen(overnight, at('2026-11-07T03:00:00Z')), true)
  assert.equal(sendWindowOpen(overnight, now), false)
})
check('equal send endpoints mean all day', () =>
  assert.equal(sendWindowOpen({ ...policy, sendStart: '00:00', sendEnd: '00:00' }, now), true),
)
check('active dates are inclusive', () => {
  const bounded = { ...policy, startDate: '2026-11-06', endDate: '2026-11-07' }
  assert.equal(activeOn(bounded, now), true)
  assert.equal(activeOn(bounded, at('2026-11-07T23:59:59Z')), true)
  assert.equal(activeOn(bounded, at('2026-11-08T00:00:00Z')), false)
})
check('next window respects future start and expiry', () => {
  assert.equal(
    nextWindowAt({ ...policy, startDate: '2026-11-07' }, now)?.toISOString(),
    '2026-11-07T08:00:00.000Z',
  )
  assert.equal(nextWindowAt({ ...policy, endDate: '2026-11-06' }, at('2026-11-06T20:00:00Z')), null)
})
check('recurrence stays anchored after downtime', () =>
  assert.equal(
    nextScheduleAt('2026-11-06T08:00:00Z', 60, at('2026-11-06T11:37:00Z')).toISOString(),
    '2026-11-06T12:00:00.000Z',
  ),
)
const base = { id: 'wait', label: 'Wait', position: { x: 0, y: 0 }, kind: 'wait' } as const
check('duration wait survives a runner restart', () => {
  const node = { ...base, mode: 'duration', minutes: 60 } satisfies WorkflowNode
  assert.equal(
    waitDecision(node, { now, enteredAt: at('2026-11-06T09:30:00Z'), facts }).status,
    'wait',
  )
  assert.equal(
    waitDecision(node, { now, enteredAt: at('2026-11-06T09:00:00Z'), facts }).status,
    'ready',
  )
})
check('already passed milestones use the skip branch', () => {
  const node = {
    ...base,
    mode: 'condition',
    condition: missed,
    pastPolicy: 'skip',
  } satisfies WorkflowNode
  assert.equal(
    waitDecision(node, { now, enteredAt: now, facts, initialFacts: facts }).status,
    'timeout',
  )
  assert.deepEqual(nodePorts(node), ['next', 'timeout'])
})
check('newly reached milestones proceed normally', () => {
  const node = {
    ...base,
    mode: 'condition',
    condition: missed,
    pastPolicy: 'skip',
  } satisfies WorkflowNode
  assert.equal(
    waitDecision(node, { now, enteredAt: now, facts, initialFacts: { missedCount: 0 } }).status,
    'ready',
  )
})
check('next-future condition waits for false then true', () => {
  const node = {
    ...base,
    mode: 'condition',
    condition: missed,
    pastPolicy: 'next_future',
  } satisfies WorkflowNode
  const first = waitDecision(node, { now, enteredAt: now, facts, initialFacts: facts })
  assert.equal(first.status, 'wait')
  const second = waitDecision(node, {
    now,
    enteredAt: now,
    facts: { missedCount: 0 },
    initialFacts: facts,
    state: first.state,
  })
  assert.equal(second.state.armed, true)
  assert.equal(
    waitDecision(node, { now, enteredAt: now, facts, initialFacts: facts, state: second.state })
      .status,
    'ready',
  )
})
check('event arrival takes precedence over timeout when observed', () => {
  const node = {
    ...base,
    mode: 'event',
    event: 'attendance.recorded',
    timeoutMinutes: 10,
  } satisfies WorkflowNode
  assert.equal(
    waitDecision(node, { now, enteredAt: at('2026-11-06T09:00:00Z'), facts, eventOccurred: true })
      .status,
    'ready',
  )
  assert.equal(
    waitDecision(node, { now, enteredAt: at('2026-11-06T09:00:00Z'), facts }).status,
    'timeout',
  )
})
check('past date policy can select the next daily clock', () => {
  const node = {
    ...base,
    mode: 'date',
    at: '2026-11-01T09:00:00Z',
    pastPolicy: 'next_future',
  } satisfies WorkflowNode
  assert.equal(
    waitDecision(node, { now, enteredAt: now, facts }).dueAt?.toISOString(),
    '2026-11-07T09:00:00.000Z',
  )
})
function branchGraph(): WorkflowGraph {
  const graph = createBlankGraph()
  const start = graph.nodes[0],
    end = graph.nodes[1]
  assert.ok(start && end)
  const branch = createNode('condition')
  graph.nodes.push(branch)
  graph.edges = [
    { id: 'a', source: start.id, target: branch.id, port: 'next' },
    { id: 'b', source: branch.id, target: end.id, port: 'yes' },
    { id: 'c', source: branch.id, target: end.id, port: 'no' },
  ]
  return graph
}
check('branches require both paths and simulation follows current facts', () => {
  const graph = branchGraph()
  assert.deepEqual(validateGraph(graph), [])
  assert.equal(simulateGraph(graph, facts, now)[1]?.port, 'yes')
  graph.edges.pop()
  assert.ok(validateGraph(graph).some((e) => e.includes('no path')))
})
check('simulation stops at future waits without executing actions', () => {
  const graph = createBlankGraph()
  const start = graph.nodes[0],
    end = graph.nodes[1],
    wait = createNode('wait')
  assert.ok(start && end)
  graph.nodes.push(wait)
  graph.edges = [
    { id: 'a', source: start.id, target: wait.id, port: 'next' },
    { id: 'b', source: wait.id, target: end.id, port: 'next' },
  ]
  assert.equal(simulateGraph(graph, facts, now).at(-1)?.status, 'waiting')
})
check('arbitrary cycles fail validation', () => {
  const graph = branchGraph()
  const branch = graph.nodes.find((n) => n.kind === 'condition')
  assert.ok(branch)
  graph.edges.push({ id: 'loop', source: branch.id, target: branch.id, port: 'yes' })
  assert.ok(validateGraph(graph).some((e) => e.includes('Cycles')))
})
check('bounded repeat section with explicit return is valid', () => {
  const graph = createBlankGraph()
  const start = graph.nodes[0],
    end = graph.nodes[1],
    repeat = createNode('repeat'),
    action = createNode('notify')
  assert.ok(start && end)
  graph.nodes.push(repeat, action)
  graph.edges = [
    { id: 'a', source: start.id, target: repeat.id, port: 'next' },
    { id: 'b', source: repeat.id, target: action.id, port: 'repeat' },
    { id: 'c', source: action.id, target: repeat.id, port: 'next' },
    { id: 'd', source: repeat.id, target: end.id, port: 'done' },
  ]
  assert.deepEqual(validateGraph(graph), [])
  graph.edges = graph.edges.filter((e) => e.id !== 'c')
  graph.edges.push({ id: 'e', source: action.id, target: end.id, port: 'next' })
  assert.ok(validateGraph(graph).some((e) => e.includes('back to')))
})
check('unreachable nodes cannot silently publish', () => {
  const graph = createBlankGraph()
  graph.nodes.push(createNode('sms'))
  assert.ok(validateGraph(graph).some((e) => e.includes('connect this block')))
})
check('invalid dates and mismatched predicate types fail', () => {
  const graph = createBlankGraph()
  graph.policies.startDate = '2026-02-30'
  assert.equal(workflowGraphSchema.safeParse(graph).success, false)
  const other = createBlankGraph()
  other.trigger.condition = {
    kind: 'predicate',
    field: 'missedCount',
    operator: 'gte',
    value: 'three',
  }
  assert.ok(validateGraph(other).some((e) => e.includes('numeric')))
})
check('auth fields cannot be changed by a generic member action', () => {
  const graph = createBlankGraph()
  const invalid = {
    ...graph,
    nodes: [
      ...graph.nodes,
      { ...createNode('update_member'), kind: 'update_member', field: 'role', value: 'admin' },
    ],
  }
  assert.equal(workflowGraphSchema.safeParse(invalid).success, false)
})
check('unknown message placeholders fail before activation', () => {
  const graph = createBlankGraph()
  const sms = createNode('sms')
  if (sms.kind === 'sms') sms.message = 'Hi {secret}'
  graph.nodes.push(sms)
  assert.ok(validateGraph(graph).some((e) => e.includes('unsupported template')))
})
check('invalid repeat intervals and counts fail schema validation', () => {
  const graph = createBlankGraph()
  graph.nodes.push({ ...createNode('repeat'), kind: 'repeat', everyMinutes: 0, maxIterations: 0 })
  assert.equal(workflowGraphSchema.safeParse(graph).success, false)
})
check('manual trigger supports both execution modes and rejects invalid modes', () => {
  for (const mode of ['per_member', 'audience']) {
    const graph = {
      ...createBlankGraph(),
      trigger: { kind: 'manual', mode, condition: { kind: 'all', conditions: [] } },
    }
    assert.deepEqual(validateGraph(graph), [])
  }
  assert.equal(
    workflowGraphSchema.safeParse({
      ...createBlankGraph(),
      trigger: { kind: 'manual', mode: 'everyone', condition: { kind: 'all', conditions: [] } },
    }).success,
    false,
  )
})
process.stdout.write(`\n${checks} automation rule checks passed.\n`)
