/**
 * Load the membership spreadsheet from inside the app.
 *
 * Previously this was `pnpm import:members -- --file …`, which meant the only
 * way to add the roll was a terminal and a checkout. The dialog runs the same
 * code (`src/lib/server/member-import.ts`), so a sheet imported here and a
 * sheet imported at a terminal produce the same roster.
 *
 * Two deliberate steps. Choosing a file only *checks* it: the sheet is parsed
 * and reported on, and nothing is written. Importing is a second, separate
 * press, after the count and the problems are on screen. A thousand people
 * arriving on the roll is not something to do with one tap on a file picker.
 *
 * The button that opens this is gated on `imports.create` — see the Members
 * page. That gate is UX only; `importMembers` re-checks the capability itself,
 * because every server function is a publicly POST-able endpoint.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { FileSpreadsheet, TriangleAlert, Upload } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { importMembers } from '@/lib/server/imports'

type Outcome = Awaited<ReturnType<typeof importMembers>>

/** Read the file as base64, which is what a server function argument can hold. */
function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('That file could not be read.'))
    reader.onload = () => {
      const result = String(reader.result)
      /* Strip the `data:…;base64,` prefix the reader adds. */
      resolve(result.includes(',') ? (result.split(',').pop() ?? '') : result)
    }
    reader.readAsDataURL(file)
  })
}

export function ImportMembersDialog({ onImported }: { onImported: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [checked, setChecked] = useState<Outcome | null>(null)
  const [done, setDone] = useState<Outcome | null>(null)
  const queryClient = useQueryClient()

  const reset = () => {
    setFile(null)
    setChecked(null)
    setDone(null)
  }

  const run = useMutation({
    mutationFn: async (dryRun: boolean) => {
      if (!file) throw new Error('Choose a file first.')
      const content = await toBase64(file)
      return importMembers({ data: { filename: file.name, content, dryRun } })
    },
    onSuccess: async (outcome, dryRun) => {
      if (dryRun) {
        setChecked(outcome)
        return
      }
      setDone(outcome)
      await queryClient.invalidateQueries({ queryKey: ['members'] })
      await queryClient.invalidateQueries({ queryKey: ['duplicates'] })
      await onImported()
      toast.success(`${outcome.inserted.toLocaleString()} members imported`)
    },
    onError: (error: Error) => toast.error(error.message),
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (!next) reset()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">
          <Upload className="size-4" />
          Import
        </Button>
      </DialogTrigger>

      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-display text-2xl font-light">Import members</DialogTitle>
          <DialogDescription>
            The membership submission spreadsheet, as exported from the form. Everybody arrives in
            the Unassigned cell; nothing is merged and nobody is replaced.
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="mt-4 space-y-3 rounded-xl border bg-card p-4 text-sm">
            <p className="font-medium">{done.inserted.toLocaleString()} members imported.</p>
            {done.duplicates.total > 0 ? (
              <p className="text-muted-foreground">
                {done.duplicates.total.toLocaleString()} possible duplicate
                {done.duplicates.total === 1 ? '' : 's'} went to the Duplicates queue —{' '}
                {done.duplicates.likely} likely, {done.duplicates.probable} probable,{' '}
                {done.duplicates.possible} possible. Nothing was merged.
              </p>
            ) : (
              <p className="text-muted-foreground">Nothing looked like a duplicate.</p>
            )}
            <Button variant="outline" className="w-full" onClick={() => setOpen(false)}>
              Close
            </Button>
          </div>
        ) : (
          <div className="mt-4 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="import-file">Spreadsheet</Label>
              <Input
                id="import-file"
                type="file"
                accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="h-11 py-2"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null)
                  setChecked(null)
                }}
              />
              <p className="text-xs leading-relaxed text-muted-foreground">
                An .xlsx with the form&rsquo;s own columns. Checking it first tells you what is in
                it; nothing is written until you press Import.
              </p>
            </div>

            {checked ? (
              <div className="space-y-2 rounded-xl border bg-muted/40 p-4 text-sm">
                <p className="font-medium">
                  {checked.parsed.toLocaleString()} row{checked.parsed === 1 ? '' : 's'} ready to
                  import.
                </p>
                {checked.skippedBlankNames > 0 ? (
                  <p className="text-muted-foreground">
                    {checked.skippedBlankNames} row
                    {checked.skippedBlankNames === 1 ? '' : 's'} had no name and will be skipped.
                  </p>
                ) : null}
                {checked.problems.length > 0 ? (
                  <ul className="space-y-0.5 text-xs text-muted-foreground">
                    {checked.problems.slice(0, 6).map((p) => (
                      <li key={p.problem}>
                        {p.count.toLocaleString()} × {p.problem}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {/*
                 * Said plainly, because it is the one thing somebody should
                 * know before pressing: a problem does not drop the person.
                 */}
                <p className="flex items-start gap-2 text-xs text-muted-foreground">
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
                  Rows with problems are still imported — the problem is recorded against them, not
                  used to discard anybody.
                </p>
              </div>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              {checked ? (
                <Button disabled={run.isPending} onClick={() => run.mutate(false)}>
                  <FileSpreadsheet className="size-4" />
                  {run.isPending
                    ? 'Importing…'
                    : `Import ${checked.parsed.toLocaleString()} members`}
                </Button>
              ) : (
                <Button disabled={!file || run.isPending} onClick={() => run.mutate(true)}>
                  {run.isPending ? 'Checking…' : 'Check the file'}
                </Button>
              )}
            </DialogFooter>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
