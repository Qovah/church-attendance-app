import { fetchNotifications, fetchTaskAssignees, fetchTasks } from '@/lib/server/work'

export const tasksQueryOptions = (status: 'open' | 'completed' | 'all' = 'open', offset = 0) => ({
  queryKey: ['tasks', status, offset],
  queryFn: () => fetchTasks({ data: { status, offset } }),
})

export const taskAssigneesQueryOptions = {
  queryKey: ['task-assignees'],
  queryFn: () => fetchTaskAssignees(),
}

export const notificationsQueryOptions = (offset = 0) => ({
  queryKey: ['notifications', offset],
  queryFn: () => fetchNotifications({ data: { offset } }),
})
