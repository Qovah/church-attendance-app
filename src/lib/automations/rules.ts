import type {
  Condition,
  Facts,
  FactValue,
  Port,
  WorkflowGraph,
  WorkflowNode,
  WorkflowPolicy,
} from './types'

/** Missing facts do not satisfy comparisons, including inequality. */
export function conditionMatches(condition: Condition, facts: Facts): boolean {
  if (condition.kind === 'all') return condition.conditions.every((c) => conditionMatches(c, facts))
  if (condition.kind === 'any') return condition.conditions.some((c) => conditionMatches(c, facts))
  const actual = facts[condition.field]
  if (condition.operator === 'exists')
    return actual !== undefined && actual !== null && actual !== ''
  if (condition.operator === 'not_exists')
    return actual === undefined || actual === null || actual === ''
  if (actual === undefined || actual === null) return false
  const expected = condition.value
  switch (condition.operator) {
    case 'eq':
      return actual === expected
    case 'neq':
      return actual !== expected
    case 'gt':
      return typeof actual === 'number' && typeof expected === 'number' && actual > expected
    case 'gte':
      return typeof actual === 'number' && typeof expected === 'number' && actual >= expected
    case 'lt':
      return typeof actual === 'number' && typeof expected === 'number' && actual < expected
    case 'lte':
      return typeof actual === 'number' && typeof expected === 'number' && actual <= expected
    case 'contains':
      return (
        typeof expected === 'string' &&
        (typeof actual === 'string' || Array.isArray(actual)) &&
        actual.includes(expected)
      )
    case 'in':
      return typeof actual === 'string' && Array.isArray(expected) && expected.includes(actual)
  }
}

export function nodePorts(node: WorkflowNode): Port[] {
  if (node.kind === 'end') return []
  if (node.kind === 'condition') return ['yes', 'no']
  if (node.kind === 'repeat') return ['repeat', 'done']
  if (
    node.kind === 'wait' &&
    ((node.mode === 'event' && node.timeoutMinutes !== undefined) ||
      (node.mode === 'condition' &&
        (node.timeoutMinutes !== undefined || node.pastPolicy === 'skip')) ||
      (node.mode === 'date' && node.pastPolicy === 'skip'))
  )
    return ['next', 'timeout']
  return ['next']
}
export function activeOn(policy: WorkflowPolicy, now: Date): boolean {
  const day = now.toISOString().slice(0, 10)
  return (
    (!policy.startDate || day >= policy.startDate) && (!policy.endDate || day <= policy.endDate)
  )
}
function clockMinutes(clock: string): number {
  const [h, m] = clock.split(':').map(Number)
  return (h ?? 0) * 60 + (m ?? 0)
}
export function sendWindowOpen(
  policy: Pick<WorkflowPolicy, 'sendStart' | 'sendEnd'>,
  now: Date,
): boolean {
  const start = clockMinutes(policy.sendStart),
    end = clockMinutes(policy.sendEnd),
    current = now.getUTCHours() * 60 + now.getUTCMinutes()
  if (start === end) return true
  return start < end ? current >= start && current < end : current >= start || current < end
}
export function nextWindowAt(policy: WorkflowPolicy, now: Date): Date | null {
  let candidate = new Date(now)
  if (policy.startDate && candidate.toISOString().slice(0, 10) < policy.startDate)
    candidate = new Date(`${policy.startDate}T00:00:00Z`)
  if (!sendWindowOpen(policy, candidate)) {
    const start = clockMinutes(policy.sendStart)
    const next = new Date(candidate)
    next.setUTCHours(Math.floor(start / 60), start % 60, 0, 0)
    if (next < candidate) next.setUTCDate(next.getUTCDate() + 1)
    candidate = next
  }
  return activeOn(policy, candidate) ? candidate : null
}
export function nextScheduleAt(anchor: string, everyMinutes: number, now: Date): Date {
  const origin = Date.parse(anchor),
    interval = everyMinutes * 60000
  return new Date(origin + Math.max(0, Math.ceil((now.getTime() - origin) / interval)) * interval)
}
export type WaitState = { armed?: boolean }
export type WaitDecision = {
  status: 'ready' | 'wait' | 'timeout'
  dueAt: Date | null
  state: WaitState
}
/** Date next_future means next daily occurrence of the configured UTC clock. */
export function waitDecision(
  node: Extract<WorkflowNode, { kind: 'wait' }>,
  options: {
    now: Date
    enteredAt: Date
    facts: Facts
    initialFacts?: Facts
    eventOccurred?: boolean
    state?: WaitState
  },
): WaitDecision {
  const { now, enteredAt, facts } = options
  const state = options.state ?? {}
  const result = (status: WaitDecision['status'], dueAt: Date | null = null): WaitDecision => ({
    status,
    dueAt,
    state,
  })
  if (node.mode === 'duration') {
    const dueAt = new Date(enteredAt.getTime() + node.minutes * 60000)
    return result(now >= dueAt ? 'ready' : 'wait', dueAt)
  }
  if (node.mode === 'date') {
    let dueAt = new Date(node.at)
    if (dueAt < enteredAt) {
      if (node.pastPolicy === 'skip') return result('timeout')
      if (node.pastPolicy === 'next_future') {
        const elapsedDays = Math.floor((enteredAt.getTime() - dueAt.getTime()) / 86400000) + 1
        dueAt = new Date(dueAt.getTime() + elapsedDays * 86400000)
      }
    }
    return result(now >= dueAt ? 'ready' : 'wait', dueAt)
  }
  const deadline =
    node.timeoutMinutes === undefined
      ? null
      : new Date(enteredAt.getTime() + node.timeoutMinutes * 60000)
  if (node.mode === 'event') {
    if (options.eventOccurred) return result('ready')
  } else {
    const matches = conditionMatches(node.condition, facts)
    const initiallyMatches = conditionMatches(node.condition, options.initialFacts ?? facts)
    if (node.pastPolicy === 'skip' && initiallyMatches) return result('timeout')
    if (node.pastPolicy === 'next_future' && initiallyMatches && !state.armed) {
      if (!matches) state.armed = true
    } else if (matches) return result('ready')
  }
  return deadline && now >= deadline ? result('timeout', deadline) : result('wait', deadline)
}
export type SimulationStep = {
  nodeId: string
  label: string
  status: 'passed' | 'waiting' | 'action' | 'completed' | 'unknown'
  port?: Port
  message: string
}
/** Pure preview: actions are described, never executed, and future inputs stay unknown. */
export function simulateGraph(
  graph: WorkflowGraph,
  facts: Facts,
  now: Date = new Date(),
): SimulationStep[] {
  const trace: SimulationStep[] = []
  let node: WorkflowNode | undefined = graph.nodes.find((n) => n.kind === 'entry')
  const visited = new Set<string>()
  while (node && trace.length < 100) {
    if (visited.has(node.id)) {
      trace.push({
        nodeId: node.id,
        label: node.label,
        status: 'unknown',
        message: 'Repeat continues in the durable runner.',
      })
      break
    }
    visited.add(node.id)
    let port: Port = 'next'
    if (node.kind === 'end') {
      trace.push({
        nodeId: node.id,
        label: node.label,
        status: 'completed',
        message: 'This path ends.',
      })
      break
    }
    if (node.kind === 'condition') port = conditionMatches(node.condition, facts) ? 'yes' : 'no'
    else if (node.kind === 'repeat') {
      trace.push({
        nodeId: node.id,
        label: node.label,
        status: 'unknown',
        message: 'Future iterations depend on future facts.',
      })
      break
    } else if (node.kind === 'wait') {
      const decision = waitDecision(node, { now, enteredAt: now, facts })
      if (decision.status === 'wait') {
        trace.push({
          nodeId: node.id,
          label: node.label,
          status: 'waiting',
          message: 'Execution waits here. Future outcomes are unknown.',
        })
        break
      }
      if (decision.status === 'timeout') port = 'timeout'
    }
    const action = !['entry', 'condition', 'wait'].includes(node.kind)
    trace.push({
      nodeId: node.id,
      label: node.label,
      status: action ? 'action' : 'passed',
      port,
      message: action
        ? 'Would execute this action; no side effects in simulation.'
        : `Follow ${port}.`,
    })
    const edge: WorkflowGraph['edges'][number] | undefined = graph.edges.find(
      (e) => e.source === node?.id && e.port === port,
    )
    node = edge ? graph.nodes.find((n) => n.id === edge.target) : undefined
  }
  return trace
}
export function formatFact(value: FactValue | undefined): string {
  return Array.isArray(value)
    ? value.join(', ')
    : value === null || value === undefined
      ? ''
      : String(value)
}
