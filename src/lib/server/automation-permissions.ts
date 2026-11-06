import type { Condition, WorkflowGraph } from '@/lib/automations/types'
import type { Permission } from '@/lib/permission-catalog'
export function requiredWorkflowPermissions(graph: WorkflowGraph): Permission[] {
  const permissions = new Set<Permission>([
    'automations.publish',
    'automations.read',
    'members.read',
  ])
  const inspect = (condition: Condition) => {
    if (condition.kind === 'all' || condition.kind === 'any') {
      condition.conditions.forEach(inspect)
      return
    }
    if (condition.field.startsWith('service.')) permissions.add('services.read')
    if (condition.field === 'missedCount' || condition.field === 'daysSinceAttendance')
      permissions.add('attendance.read')
    if (condition.field.startsWith('task.')) permissions.add('tasks.read')
    if (condition.field === 'member.ministryIds' || condition.field === 'member.primaryCellId')
      permissions.add('groups.read')
  }
  inspect(graph.trigger.condition)
  if (graph.policies.stopCondition) inspect(graph.policies.stopCondition)
  if (graph.trigger.kind === 'event') {
    if (graph.trigger.event.startsWith('service.')) permissions.add('services.read')
    if (graph.trigger.event.startsWith('attendance.')) permissions.add('attendance.read')
    if (graph.trigger.event.startsWith('task.')) permissions.add('tasks.read')
  }
  for (const node of graph.nodes) {
    if ('condition' in node) inspect(node.condition)
    if ('until' in node && node.until) inspect(node.until)

    if (node.kind === 'sms') {
      permissions.add('sms.send')
      permissions.add('members.read.phone')
    }
    if (node.kind === 'task') permissions.add('tasks.create')
    if (node.kind === 'notify') permissions.add('notifications.read')
    if (node.kind === 'update_member') permissions.add('members.update')
    if (node.kind === 'ministry') {
      permissions.add('groups.update')
      permissions.add('members.update')
    }
    if ('recipients' in node && node.recipients.kind === 'segment') permissions.add('segments.read')
  }
  return [...permissions]
}
