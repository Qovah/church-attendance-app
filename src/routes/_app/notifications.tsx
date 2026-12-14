import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { Bell, MailCheck } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { notificationsQueryOptions } from '@/lib/queries/work'
import { markNotificationRead } from '@/lib/server/work'

export const Route = createFileRoute('/_app/notifications')({
  loader: ({ context }) => context.queryClient.ensureQueryData(notificationsQueryOptions()),
  component: NotificationsPage,
})

function NotificationsPage() {
  const [offset, setOffset] = useState(0)
  const { data } = useSuspenseQuery(notificationsQueryOptions(offset))
  const queryClient = useQueryClient()
  const mark = useMutation({
    mutationFn: (input: { id: string; read: boolean }) => markNotificationRead({ data: input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['notifications'] }),
    onError: (error: Error) => toast.error(error.message),
  })
  return (
    <div className="mx-auto w-full max-w-4xl">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl font-light">Staff inbox</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Notifications addressed to your account.
          </p>
        </div>
        <Badge variant="secondary" aria-live="polite">
          {data.unread} unread
        </Badge>
      </header>
      {data.rows.length === 0 ? (
        <div className="mt-6 flex gap-3 rounded-xl border border-dashed p-6">
          <Bell className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
          <div>
            <p className="font-medium">Your inbox is clear</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Staff notifications from automations will appear here.
            </p>
          </div>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {data.rows.map((notification) => (
            <li key={notification.id} className="rounded-xl border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <h2 className="min-w-0 flex-1 break-words font-medium">{notification.title}</h2>
                {notification.readAt ? null : <Badge>Unread</Badge>}
              </div>
              {notification.body ? (
                <p className="mt-2 whitespace-pre-wrap break-words text-sm">{notification.body}</p>
              ) : null}
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <time
                  dateTime={new Date(notification.createdAt).toISOString()}
                  className="text-xs text-muted-foreground"
                >
                  {new Date(notification.createdAt).toLocaleString('en-GB', {
                    timeZone: 'Africa/Accra',
                  })}{' '}
                  (Accra)
                </time>
                <Button
                  variant="outline"
                  className="h-11"
                  disabled={mark.isPending}
                  onClick={() => mark.mutate({ id: notification.id, read: !notification.readAt })}
                >
                  <MailCheck className="size-4" />
                  {mark.isPending && mark.variables?.id === notification.id
                    ? 'Updating…'
                    : notification.readAt
                      ? 'Mark unread'
                      : 'Mark read'}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {offset > 0 || data.hasMore ? (
        <div className="mt-5 flex items-center justify-between gap-3">
          <Button
            variant="outline"
            disabled={offset === 0}
            onClick={() => setOffset(Math.max(0, offset - 50))}
          >
            Previous
          </Button>
          <span className="text-sm text-muted-foreground">Page {Math.floor(offset / 50) + 1}</span>
          <Button variant="outline" disabled={!data.hasMore} onClick={() => setOffset(offset + 50)}>
            Next
          </Button>
        </div>
      ) : null}
    </div>
  )
}
