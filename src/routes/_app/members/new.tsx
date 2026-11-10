import { BackLink, useReturnToPrevious } from '@/components/back-link'
import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { ChevronLeft } from 'lucide-react'
import { toast } from 'sonner'
import { z } from 'zod'
import { EMPTY_MEMBER, MemberForm } from '@/components/member-form'
import { Button } from '@/components/ui/button'
import { membersQueryOptions, registrationServicesQueryOptions } from '@/lib/queries/members'
import { createMember } from '@/lib/server/members'

export const Route = createFileRoute('/_app/members/new')({
  validateSearch: z.object({ serviceId: z.string().uuid().optional() }),
  loader: ({ context }) =>
    Promise.all([
      context.queryClient.query(membersQueryOptions),
      context.queryClient.query(registrationServicesQueryOptions),
    ]),
  component: NewMemberPage,
})

function NewMemberPage() {
  const { serviceId } = Route.useSearch()
  const { data } = useSuspenseQuery(membersQueryOptions)
  const { data: registrationServices } = useSuspenseQuery(registrationServicesQueryOptions)
  const returnToPrevious = useReturnToPrevious(serviceId ? `/attendance/${serviceId}` : '/members')
  const queryClient = useQueryClient()

  const mutation = useMutation({
    mutationFn: createMember,
    onSuccess: async (result) => {
      /*
       * A shared phone number is a warning, never a block. Families share
       * handsets here — 82 numbers in the source data were shared — so the
       * duplicate queue is where a human decides, not the registration form.
       */
      toast.success(`${result.displayName} added`, {
        description: result.possibleDuplicateOf
          ? `Note: ${result.possibleDuplicateOf} has the same phone number. If they are the same person, sort it out under Duplicates.`
          : undefined,
        duration: result.possibleDuplicateOf ? 10_000 : 4000,
      })
      await queryClient.invalidateQueries({ queryKey: ['members'] })
      await queryClient.invalidateQueries({
        predicate: (query) =>
          ['attendance', 'services', 'open-services'].includes(String(query.queryKey[0])),
      })
      await queryClient.invalidateQueries({
        predicate: (query) => String(query.queryKey[0]).includes('report'),
      })
      returnToPrevious()
    },
    onError: (e: Error) => toast.error(e.message),
  })

  return (
    <div className="mx-auto w-full max-w-2xl">
      <Button asChild variant="ghost" size="sm" className="-ml-2">
        <BackLink
          to={serviceId ? '/attendance/$serviceId' : '/members'}
          params={serviceId ? { serviceId } : {}}
        >
          <ChevronLeft className="size-4" />
          Back
        </BackLink>
      </Button>

      <h1 className="mt-4 font-display text-3xl font-light">Add a member</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Only the name is required. Everything else can be filled in later.
      </p>

      <div className="mt-8">
        <MemberForm
          initial={{ ...EMPTY_MEMBER, registrationServiceId: serviceId ?? null }}
          registrationServices={registrationServices}
          allowMarkPresent
          cells={data.cells}
          ministries={data.ministries}
          canSeeContacts={data.canSeeContacts}
          canSeeAddress={data.canSeeAddress}
          submitLabel="Add member"
          pending={mutation.isPending}
          onSubmit={(values) => mutation.mutate({ data: values })}
          onCancel={returnToPrevious}
        />
      </div>
    </div>
  )
}
