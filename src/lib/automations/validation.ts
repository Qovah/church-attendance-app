import { FIELD_TYPES, workflowGraphSchema } from './types'
import type { Condition, WorkflowGraph } from './types'
import { nodePorts } from './rules'

function validateCondition(
  condition: Condition,
  errors: string[],
  context: string,
  depth = 0,
): void {
  if (depth > 8) {
    errors.push(`${context}: conditions may nest at most eight levels.`)
    return
  }
  if (condition.kind === 'all' || condition.kind === 'any') {
    for (const child of condition.conditions) validateCondition(child, errors, context, depth + 1)
    return
  }
  const type = FIELD_TYPES[condition.field]
  const { operator, value } = condition
  if (operator === 'exists' || operator === 'not_exists') return
  if (
    ['gt', 'gte', 'lt', 'lte'].includes(operator) &&
    (type !== 'number' || typeof value !== 'number')
  )
    errors.push(`${context}: numeric comparisons need a number field and value.`)
  if (operator === 'in' && (type !== 'string' || !Array.isArray(value)))
    errors.push(`${context}: “in” needs a text field and list of values.`)
  if (
    operator === 'contains' &&
    ((type !== 'string' && type !== 'list') || typeof value !== 'string')
  )
    errors.push(`${context}: “contains” needs text or a list and a text value.`)
  if (operator === 'eq' || operator === 'neq') {
    if (
      (type === 'number' && typeof value !== 'number') ||
      (type === 'string' && typeof value !== 'string') ||
      type === 'list'
    )
      errors.push(`${context}: comparison value does not match the field type.`)
  }
}

/** Validates editable graphs before publishing. Drafts may remain incomplete. */
export function validateGraph(input: unknown): string[] {
  const parsed = workflowGraphSchema.safeParse(input)
  if (!parsed.success)
    return parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'Workflow'}: ${issue.message}`,
    )
  const graph: WorkflowGraph = parsed.data
  const errors: string[] = []
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]))
  if (nodes.size !== graph.nodes.length) errors.push('Node IDs must be unique.')
  if (new Set(graph.edges.map((edge) => edge.id)).size !== graph.edges.length)
    errors.push('Connection IDs must be unique.')
  const entries = graph.nodes.filter((node) => node.kind === 'entry')
  if (entries.length !== 1) errors.push('Use exactly one Start block.')
  if (!graph.nodes.some((node) => node.kind === 'end')) errors.push('Add an End block.')
  if (
    graph.policies.startDate &&
    graph.policies.endDate &&
    graph.policies.startDate > graph.policies.endDate
  )
    errors.push('The end date must be on or after the start date.')
  validateCondition(graph.trigger.condition, errors, 'Trigger')
  if (graph.policies.stopCondition)
    validateCondition(graph.policies.stopCondition, errors, 'Stop rule')
  for (const edge of graph.edges) {
    const source = nodes.get(edge.source),
      target = nodes.get(edge.target)
    if (!source || !target) {
      errors.push('Every connection must reference existing blocks.')
      continue
    }
    if (!nodePorts(source).includes(edge.port))
      errors.push(`${source.label}: unsupported ${edge.port} connection.`)
    if (target.kind === 'entry') errors.push('Connections cannot return to Start.')
  }
  for (const node of graph.nodes) {
    for (const port of nodePorts(node)) {
      const edges = graph.edges.filter((edge) => edge.source === node.id && edge.port === port)
      if (edges.length !== 1) errors.push(`${node.label}: connect exactly one ${port} path.`)
    }
    if (node.kind === 'condition' || (node.kind === 'wait' && node.mode === 'condition'))
      validateCondition(node.condition, errors, node.label)
    if (node.kind === 'repeat' && node.until) validateCondition(node.until, errors, node.label)
    if (node.kind === 'update_member') {
      const choices = {
        membershipStage: ['first_timer', 'visitor', 'regular', 'member'],
        status: ['active', 'inactive', 'relocated', 'deceased'],
        maritalStatus: ['single', 'married', 'divorced', 'separated', 'widowed'],
      }
      if (!choices[node.field].includes(node.value))
        errors.push(`${node.label}: invalid ${node.field} value.`)
    }
    const messages =
      node.kind === 'sms'
        ? [node.message]
        : node.kind === 'notify'
          ? [node.title, node.message]
          : node.kind === 'task'
            ? [node.title, node.description]
            : []
    for (const message of messages) {
      for (const match of message.matchAll(/\{([^{}]+)\}/g)) {
        const key = match[1] ?? ''
        if (!['firstname', 'lastname', 'displayName'].includes(key) && !(key in FIELD_TYPES))
          errors.push(`${node.label}: unsupported template variable {${key}}.`)
      }
    }
  }
  const reachable = new Set<string>()
  const visit = (id: string): void => {
    if (reachable.has(id)) return
    reachable.add(id)
    for (const edge of graph.edges.filter((candidate) => candidate.source === id))
      visit(edge.target)
  }
  for (const entry of entries) visit(entry.id)
  for (const node of graph.nodes)
    if (!reachable.has(node.id))
      errors.push(`${node.label}: connect this block to Start or remove it.`)
  // Removing repeat controllers must remove all cycles; all other back edges are invalid.
  const visiting = new Set<string>(),
    visited = new Set<string>()
  const cycle = (id: string): boolean => {
    if (nodes.get(id)?.kind === 'repeat') return false
    if (visiting.has(id)) return true
    if (visited.has(id)) return false
    visiting.add(id)
    for (const edge of graph.edges.filter((candidate) => candidate.source === id))
      if (cycle(edge.target)) return true
    visiting.delete(id)
    visited.add(id)
    return false
  }
  if (graph.nodes.some((node) => cycle(node.id)))
    errors.push('Cycles must pass through a Repeat block with an interval and exit.')
  for (const controller of graph.nodes.filter((node) => node.kind === 'repeat')) {
    const body = graph.edges.find((edge) => edge.source === controller.id && edge.port === 'repeat')
    const seen = new Set<string>()
    const returns = (id: string): boolean => {
      if (id === controller.id) return true
      if (seen.has(id)) return false
      seen.add(id)
      return graph.edges
        .filter((candidate) => candidate.source === id)
        .some((edge) => returns(edge.target))
    }
    if (body && !returns(body.target))
      errors.push(`${controller.label}: connect the repeat section back to its Repeat block.`)
  }
  return [...new Set(errors)]
}
