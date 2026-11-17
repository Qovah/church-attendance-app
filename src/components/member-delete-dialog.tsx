/**
 * Permanent deletion, with the cascade shown before it happens.
 *
 * The impact is fetched rather than assumed, because the number that matters
 * — how many closed rolls this person is counted in — is not visible on the
 * screen you delete from. Deleting somebody who was marked present at eleven
 * services quietly changes eleven published figures, and that has to be read
 * before it is done, not discovered afterwards.
 *
 * Shared by the duplicate review queue and the member record, so the two
 * cannot drift into telling people different things about the same action.
 */
import { useQuery } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { fetchDeletionImpact } from '@/lib/server/duplicates'

export function MemberDeleteDialog({
  memberId,
  name,
  pending,
  onCancel,
  onConfirm,
}: {
  memberId: string
  name: string
  pending: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const { data: impact, isPending } = useQuery({
    queryKey: ['deletion-impact', memberId],
    queryFn: () => fetchDeletionImpact({ data: { memberId } }),
  })

  const [typed, setTyped] = useState('')
  const confirmed = typed.trim().toLowerCase() === 'delete'

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {name} permanently?</DialogTitle>
          <DialogDescription>
            This removes the record from the database. It is not a merge and not reversible from
            inside the app.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          {isPending ? (
            <p className="text-sm text-muted-foreground">Checking what this would affect…</p>
          ) : impact && impact.attendanceRows > 0 ? (
            <p className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
              <TriangleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
              <span>
                Their <strong>{impact.attendanceRows}</strong> attendance{' '}
                {impact.attendanceRows === 1 ? 'record goes' : 'records go'} too
                {impact.closedRolls > 0 ? (
                  <>
                    , including <strong>{impact.closedRolls}</strong> closed{' '}
                    {impact.closedRolls === 1 ? 'roll' : 'rolls'} whose published figures will drop
                    by one
                  </>
                ) : null}
                . If you want to keep that history, merge instead.
              </span>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">
              They have no attendance history, so nothing else is affected.
            </p>
          )}

          <p className="text-xs leading-relaxed text-muted-foreground">
            The full record is written to the activity log first, so the details can be re-entered
            by hand. The attendance history cannot be.
          </p>

          <div className="space-y-1.5 pt-1">
            <Label htmlFor="confirm-delete">
              Type <span className="font-mono">delete</span> to confirm
            </Label>
            <Input
              id="confirm-delete"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="h-11"
              autoComplete="off"
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={pending || !confirmed} onClick={onConfirm}>
            {pending ? 'Deleting…' : 'Delete permanently'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
