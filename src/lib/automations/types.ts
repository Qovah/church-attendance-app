import { z } from 'zod'

export const EVENT_TYPES = [
  'member.created',
  'member.updated',
  'ministry.joined',
  'ministry.left',
  'service.created',
  'service.updated',
  'attendance.recorded',
  'attendance.closed',
  'task.created',
  'task.completed',
] as const
export const eventTypeSchema = z.enum(EVENT_TYPES)
export type EventType = z.infer<typeof eventTypeSchema>
export const FIELD_TYPES = {
  'member.id': 'string',
  'member.displayName': 'string',
  'member.membershipStage': 'string',
  'member.status': 'string',
  'member.gender': 'string',
  'member.maritalStatus': 'string',
  'member.primaryCellId': 'string',
  'member.ministryIds': 'list',
  'member.birthMonth': 'number',
  'event.type': 'string',
  'event.groupId': 'string',
  'event.membershipStage': 'string',
  'event.field': 'string',
  'event.oldValue': 'string',
  'event.newValue': 'string',
  'service.id': 'string',
  'service.typeId': 'string',
  'service.title': 'string',
  'service.cadence': 'string',
  'service.date': 'string',
  'task.status': 'string',
  'task.id': 'string',
  missedCount: 'number',
  daysSinceAttendance: 'number',
  'enrollment.membershipStage': 'string',
} as const
export const fieldSchema = z.enum(
  Object.keys(FIELD_TYPES) as [keyof typeof FIELD_TYPES, ...(keyof typeof FIELD_TYPES)[]],
)
export type Field = z.infer<typeof fieldSchema>
export const operatorSchema = z.enum([
  'eq',
  'neq',
  'gt',
  'gte',
  'lt',
  'lte',
  'contains',
  'in',
  'exists',
  'not_exists',
])
const valueSchema = z.union([
  z.string().max(500),
  z.number().finite(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(500)).max(100),
])
export type FactValue = z.infer<typeof valueSchema>
export type Facts = Record<string, FactValue>
export const predicateSchema = z
  .object({
    kind: z.literal('predicate'),
    field: fieldSchema,
    operator: operatorSchema,
    value: valueSchema,
  })
  .strict()
export type Condition =
  | z.infer<typeof predicateSchema>
  | { kind: 'all'; conditions: Condition[] }
  | { kind: 'any'; conditions: Condition[] }
export const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    predicateSchema,
    z
      .object({ kind: z.enum(['all', 'any']), conditions: z.array(conditionSchema).max(20) })
      .strict(),
  ]),
)
export const recipientSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('subject') }).strict(),
  z.object({ kind: z.literal('audience') }).strict(),
  z.object({ kind: z.literal('cell_leader') }).strict(),
  z.object({ kind: z.literal('ministry_leader'), groupId: z.string().uuid().optional() }).strict(),
  z
    .object({ kind: z.literal('members'), memberIds: z.array(z.string().uuid()).min(1).max(100) })
    .strict(),
  z
    .object({ kind: z.literal('staff'), userIds: z.array(z.string().min(1)).min(1).max(100) })
    .strict(),
  z.object({ kind: z.literal('segment'), segmentId: z.string().uuid() }).strict(),
])
export type Recipient = z.infer<typeof recipientSchema>
const base = {
  id: z.string().min(1).max(100),
  label: z.string().max(100),
  position: z.object({ x: z.number().finite(), y: z.number().finite() }),
}
export const waitNodeSchema = z.discriminatedUnion('mode', [
  z
    .object({
      ...base,
      kind: z.literal('wait'),
      mode: z.literal('duration'),
      minutes: z.number().int().min(1).max(525600),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('wait'),
      mode: z.literal('date'),
      at: z.string().datetime(),
      pastPolicy: z.enum(['skip', 'run_once', 'next_future']),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('wait'),
      mode: z.literal('condition'),
      condition: conditionSchema,
      timeoutMinutes: z.number().int().positive().max(525600).optional(),
      pastPolicy: z.enum(['skip', 'run_once', 'next_future']),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('wait'),
      mode: z.literal('event'),
      event: eventTypeSchema,
      timeoutMinutes: z.number().int().positive().max(525600).optional(),
    })
    .strict(),
])
export const workflowNodeSchema = z.union([
  z.object({ ...base, kind: z.literal('entry') }).strict(),
  z.object({ ...base, kind: z.literal('condition'), condition: conditionSchema }).strict(),
  waitNodeSchema,
  z
    .object({
      ...base,
      kind: z.literal('repeat'),
      everyMinutes: z.number().int().min(1).max(525600),
      maxIterations: z.number().int().min(1).max(1000),
      until: conditionSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('sms'),
      message: z.string().min(1).max(1600),
      recipients: recipientSchema,
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('task'),
      title: z.string().min(1).max(200),
      description: z.string().max(2000),
      dueInMinutes: z.number().int().min(0).max(525600),
      recipients: recipientSchema,
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('notify'),
      title: z.string().min(1).max(200),
      message: z.string().min(1).max(2000),
      recipients: recipientSchema,
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('update_member'),
      field: z.enum(['membershipStage', 'status', 'maritalStatus']),
      value: z.string().min(1).max(50),
    })
    .strict(),
  z
    .object({
      ...base,
      kind: z.literal('ministry'),
      operation: z.enum(['add', 'remove']),
      groupId: z.string().uuid(),
    })
    .strict(),
  z.object({ ...base, kind: z.literal('end') }).strict(),
])
export type WorkflowNode = z.infer<typeof workflowNodeSchema>
export type NodeKind = WorkflowNode['kind']
export const portSchema = z.enum(['next', 'yes', 'no', 'timeout', 'repeat', 'done'])
export type Port = z.infer<typeof portSchema>
export const workflowTriggerSchema = z.discriminatedUnion('kind', [
  z
    .object({ kind: z.literal('event'), event: eventTypeSchema, condition: conditionSchema })
    .strict(),
  z
    .object({
      kind: z.literal('schedule'),
      everyMinutes: z.number().int().min(1).max(525600),
      anchor: z.string().datetime(),
      condition: conditionSchema,
      mode: z.enum(['per_member', 'audience']),
    })
    .strict(),
  z.object({ kind: z.literal('audience'), condition: conditionSchema }).strict(),
  z
    .object({
      kind: z.literal('manual'),
      mode: z.enum(['per_member', 'audience']),
      condition: conditionSchema,
    })
    .strict(),
])
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) => !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v,
    'Invalid calendar date',
  )
export const workflowPolicySchema = z
  .object({
    startDate: date.nullable(),
    endDate: date.nullable(),
    sendStart: time,
    sendEnd: time,
    includeExisting: z.boolean(),
    retainEnrollment: z.boolean(),
    reentry: z.enum(['never', 'after_end', 'restart', 'parallel']),
    stopEvents: z.array(eventTypeSchema).max(10).optional(),
    stopCondition: conditionSchema.optional(),
    dailyCap: z.number().int().min(1).max(10000),
  })
  .strict()
export type WorkflowPolicy = z.infer<typeof workflowPolicySchema>
export const workflowGraphSchema = z
  .object({
    nodes: z.array(workflowNodeSchema).min(1).max(100),
    edges: z
      .array(
        z
          .object({
            id: z.string().min(1),
            source: z.string(),
            target: z.string(),
            port: portSchema,
          })
          .strict(),
      )
      .max(200),
    trigger: workflowTriggerSchema,
    policies: workflowPolicySchema,
  })
  .strict()
export type WorkflowGraph = z.infer<typeof workflowGraphSchema>
