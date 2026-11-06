import { FIELD_TYPES } from './types'
import type { Condition, NodeKind, WorkflowGraph, WorkflowNode } from './types'

export const FIELD_CATALOG = Object.entries(FIELD_TYPES).map(([field, type]) => ({
  field,
  label: field.replaceAll('.', ' › '),
  type,
}))
export const NODE_CATALOG: { kind: NodeKind; label: string; description: string }[] = [
  { kind: 'entry', label: 'Start', description: 'The workflow begins here.' },
  {
    kind: 'condition',
    label: 'Condition',
    description: 'Choose a yes or no path using current or captured facts.',
  },
  { kind: 'wait', label: 'Wait', description: 'Pause until a time, condition, or matching event.' },
  {
    kind: 'repeat',
    label: 'Repeat',
    description: 'Repeat a connected section with an interval and exit.',
  },
  {
    kind: 'sms',
    label: 'Send SMS',
    description: 'Send a personalized message to selected recipients.',
  },
  {
    kind: 'task',
    label: 'Create follow-up task',
    description: 'Assign work and a due date to staff.',
  },
  { kind: 'notify', label: 'Notify staff', description: 'Add a notification to the staff inbox.' },
  {
    kind: 'update_member',
    label: 'Update member',
    description: 'Change an allowed field on the subject member.',
  },
  {
    kind: 'ministry',
    label: 'Change ministry membership',
    description: 'Add or remove the subject from a ministry.',
  },
  { kind: 'end', label: 'End', description: 'Complete this path.' },
]
export function matchAll(): Condition {
  return { kind: 'all', conditions: [] }
}
export function createNode(kind: NodeKind, index = 0): WorkflowNode {
  const base = {
    id: crypto.randomUUID(),
    label: NODE_CATALOG.find((n) => n.kind === kind)?.label ?? kind,
    position: { x: 100 + index * 40, y: 100 + index * 220 },
  }
  switch (kind) {
    case 'entry':
      return { ...base, kind }
    case 'condition':
      return {
        ...base,
        kind,
        condition: {
          kind: 'predicate',
          field: 'member.membershipStage',
          operator: 'eq',
          value: 'first_timer',
        },
      }
    case 'wait':
      return { ...base, kind, mode: 'duration', minutes: 1440 }
    case 'repeat':
      return { ...base, kind, everyMinutes: 1440, maxIterations: 3 }
    case 'sms':
      return { ...base, kind, message: 'Hello {firstname}', recipients: { kind: 'subject' } }
    case 'task':
      return {
        ...base,
        kind,
        title: 'Follow up',
        description: '',
        dueInMinutes: 1440,
        recipients: { kind: 'subject' },
      }
    case 'notify':
      return {
        ...base,
        kind,
        title: 'Workflow notification',
        message: 'A workflow needs your attention.',
        recipients: { kind: 'subject' },
      }
    case 'update_member':
      return { ...base, kind, field: 'membershipStage', value: 'regular' }
    case 'ministry':
      return { ...base, kind, operation: 'add', groupId: '' }
    case 'end':
      return { ...base, kind }
  }
}
export function createBlankGraph(): WorkflowGraph {
  const start = createNode('entry')
  const end = createNode('end', 1)
  return {
    nodes: [start, end],
    edges: [{ id: crypto.randomUUID(), source: start.id, target: end.id, port: 'next' }],
    trigger: { kind: 'event', event: 'member.created', condition: matchAll() },
    policies: {
      startDate: null,
      endDate: null,
      sendStart: '08:00',
      sendEnd: '18:00',
      includeExisting: false,
      retainEnrollment: true,
      reentry: 'after_end',
      dailyCap: 100,
    },
  }
}
