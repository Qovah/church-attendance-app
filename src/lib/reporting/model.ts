import {
  comparisonRange,
  reportDateLabel,
  reportPeriodLabel,
  returnOutcome,
  type ChurchReport,
  type ReportArea,
  type ReportFilters,
  type ReportMetric,
  type ReportRow,
  type ReportTable,
} from '../reporting'

export type MemberFact = {
  id: string
  displayName: string
  membershipStage: string
  status: string
  primaryCellId: string | null
  gender: string | null
  birthYear: number | null
  joinedAt: string | null
  createdAt: string
  mergedIntoId: string | null
  hasPhone: boolean
  hasBirthday: boolean
}
export type HistoryFact = {
  memberId: string
  effectiveAt: string
  membershipStage: string
  status: string
  primaryCellId: string | null
  cellName: string | null
  gender: string | null
  birthYear: number | null
  joinedAt: string | null
  mergedIntoId: string | null
}
export type ServiceFact = {
  id: string
  date: string
  typeId: string
  typeName: string
  title: string | null
  closed: boolean
  submitted: boolean
  headcount: number | null
  rosterSize: number | null
}
export type VisitFact = { serviceId: string; memberId: string; date: string; typeId: string }
export type SnapshotFact = {
  serviceId: string
  memberId: string
  eligible: boolean
  present: boolean
  membershipStage: string
  status: string
  cellId: string | null
  cellName: string | null
  gender: string | null
  birthYear: number | null
  historyKnown: boolean
}
export type RegistrationFact = {
  memberId: string
  serviceId: string | null
  registeredAt: string
  inferredFromProfile?: boolean
}
export type TaskFact = {
  id: string
  memberId: string | null
  title: string
  assignee: string
  dueAt: string | null
  createdAt: string
  completedAt: string | null
  statusChanges?: { at: string; status: 'open' | 'completed' }[]
}
export type ReportingFacts = {
  members: MemberFact[]
  history: HistoryFact[]
  services: ServiceFact[]
  visits: VisitFact[]
  snapshots: SnapshotFact[]
  registrations: RegistrationFact[]
  tasks: TaskFact[]
  canReadTasks: boolean
  captures: { serviceId: string; historyComplete: boolean }[]
  options: ChurchReport['options']
  evaluatedAt: string
  registrationTrackingStartedAt?: string
}
const inRange = (date: string, range: { from: string; to: string }) =>
  date.slice(0, 10) >= range.from && date.slice(0, 10) <= range.to
const pretty = (value: string | null) => (value ? value.replaceAll('_', ' ') : 'Not recorded')
function table(key: string, title: string, columns: string[], rows: ReportRow[]): ReportTable {
  return { key, title, columns, rows }
}

/** Pure report model shared by screen and exports. No contact values enter this model. */
export function buildChurchReport(
  facts: ReportingFacts,
  filters: ReportFilters,
  area: ReportArea,
  canExport: boolean,
): ChurchReport {
  const memberById = new Map(facts.members.map((m) => [m.id, m]))
  const trackedMemberIds = new Set(facts.registrations.map((registration) => registration.memberId))
  const canonical = (id: string): string => {
    const seen = new Set<string>()
    let current = id
    while (memberById.get(current)?.mergedIntoId && !seen.has(current)) {
      seen.add(current)
      current = memberById.get(current)?.mergedIntoId ?? current
    }
    return current
  }
  const historyByMember = new Map<string, HistoryFact[]>()
  for (const h of facts.history) {
    const rows = historyByMember.get(h.memberId) ?? []
    rows.push(h)
    historyByMember.set(h.memberId, rows)
  }
  for (const rows of historyByMember.values())
    rows.sort((a, b) => a.effectiveAt.localeCompare(b.effectiveAt))
  const memberState = (member: MemberFact, at: string) => {
    const h = historyByMember
      .get(member.id)
      ?.findLast((entry) => entry.effectiveAt.slice(0, 10) <= at)
    return { ...member, ...h, historyKnown: Boolean(h) }
  }
  const matches = (state: { primaryCellId: string | null; membershipStage: string }) =>
    (!filters.groupId || state.primaryCellId === filters.groupId) &&
    (!filters.stage || state.membershipStage === filters.stage)
  const knownServices = new Map(facts.services.map((s) => [s.id, s]))
  const serviceMatches = (s: ServiceFact) =>
    (filters.mode !== 'service' || s.id === filters.serviceId) &&
    (!filters.serviceTypeId || s.typeId === filters.serviceTypeId)
  const captureIds = new Set(facts.captures.map((c) => c.serviceId))
  const snapshotByService = new Map<string, SnapshotFact[]>()
  for (const row of facts.snapshots) {
    const rows = snapshotByService.get(row.serviceId) ?? []
    rows.push(row)
    snapshotByService.set(row.serviceId, rows)
  }
  const visitsByService = new Map<string, VisitFact[]>()
  const datesByMember = new Map<string, string[]>()
  for (const visit of facts.visits) {
    const id = canonical(visit.memberId)
    const rows = visitsByService.get(visit.serviceId) ?? []
    rows.push({ ...visit, memberId: id })
    visitsByService.set(visit.serviceId, rows)
    // Newcomer return means any closed church service, independent of the selected service type.
    const dates = datesByMember.get(id) ?? []
    dates.push(visit.date)
    datesByMember.set(id, dates)
  }
  for (const [id, dates] of datesByMember) datesByMember.set(id, [...new Set(dates)].toSorted())
  const personRow = (id: string, cells: (string | number | null)[]): ReportRow => ({
    id,
    cells,
    href: `/members/${canonical(id)}`,
  })
  const isUnassigned = (id: string | null) =>
    !id || facts.options.groups.some((g) => g.id === id && g.isUnassignedBucket)
  const groupName = (id: string | null) =>
    facts.options.groups.find((g) => g.id === id)?.name ?? 'No group assigned'
  const rowsForService = (service: ServiceFact): SnapshotFact[] => {
    if (captureIds.has(service.id)) return snapshotByService.get(service.id) ?? []
    // Legacy fallback is visibly labelled. Never manufacture an absent list from current profiles.
    return [...new Set((visitsByService.get(service.id) ?? []).map((v) => v.memberId))].flatMap(
      (id) => {
        const m = memberById.get(id)
        if (!m) return []
        const state = memberState(m, service.date)
        return [
          {
            serviceId: service.id,
            memberId: id,
            eligible: false,
            present: true,
            membershipStage: state.membershipStage,
            status: state.status,
            cellId: state.primaryCellId,
            cellName: groupName(state.primaryCellId),
            gender: state.gender,
            birthYear: state.birthYear,
            historyKnown: state.historyKnown,
          },
        ]
      },
    )
  }
  const analyze = (range: { from: string; to: string }) => {
    const services = facts.services.filter((s) => inRange(s.date, range) && serviceMatches(s))
    const closed = services.filter((s) => s.closed)
    const attendanceServices =
      filters.mode === 'service' || filters.mode === 'day' ? services : closed
    const rawRows = attendanceServices.flatMap((service) =>
      rowsForService(service)
        .filter((row) =>
          matches({ primaryCellId: row.cellId, membershipStage: row.membershipStage }),
        )
        .map((row) => ({ ...row, eligible: service.closed && row.eligible })),
    )
    const deduplicated = new Map<string, SnapshotFact>()
    for (const row of rawRows) {
      const id = canonical(row.memberId)
      const key = `${row.serviceId}:${id}`
      const before = deduplicated.get(key)
      deduplicated.set(key, {
        ...(before ?? row),
        memberId: id,
        present: row.present || Boolean(before?.present),
        eligible: row.eligible || Boolean(before?.eligible),
      })
    }
    const selectedRows = [...deduplicated.values()]
    const present = new Set(
      selectedRows.filter((r) => r.present).map((r) => `${r.serviceId}:${canonical(r.memberId)}`),
    )
    const participants = new Set(
      selectedRows.filter((r) => r.present).map((r) => canonical(r.memberId)),
    )
    const population = facts.members
      .map((m) => memberState(m, range.to))
      .filter((m) => !m.mergedIntoId && m.createdAt.slice(0, 10) <= range.to && matches(m))
    const firstRegistrations = new Map<string, RegistrationFact>()
    const allRegistrations: RegistrationFact[] = [
      ...facts.registrations,
      ...facts.members
        .filter((member) => !trackedMemberIds.has(member.id))
        .map((member) => ({
          memberId: member.id,
          serviceId: null,
          registeredAt: member.createdAt,
          inferredFromProfile: true,
        })),
    ]
    for (const r of allRegistrations.toSorted((a, b) =>
      a.registeredAt.localeCompare(b.registeredAt),
    )) {
      const id = canonical(r.memberId)
      if (!firstRegistrations.has(id)) firstRegistrations.set(id, { ...r, memberId: id })
    }
    const registrations = [...firstRegistrations.values()]
      .filter((r) =>
        filters.mode === 'service'
          ? r.serviceId === filters.serviceId
          : inRange(r.registeredAt, range),
      )
      .filter((r) => {
        const m = memberById.get(canonical(r.memberId))
        if (!m || !matches(memberState(m, r.registeredAt.slice(0, 10)))) return false
        return (
          !filters.serviceTypeId ||
          (r.serviceId !== null && knownServices.get(r.serviceId)?.typeId === filters.serviceTypeId)
        )
      })
    const newcomerIds = [...participants].filter((id) => {
      const first = datesByMember.get(id)?.[0]
      return first && inRange(first, range)
    })
    const today = facts.evaluatedAt.slice(0, 10)
    const newcomers = newcomerIds.map((id) => {
      const dates = datesByMember.get(id) ?? []
      const first = dates[0] ?? range.from
      return {
        id,
        first,
        outcome: returnOutcome(first, dates.slice(1), filters.returnWeeks, today),
      }
    })
    const tasks = facts.tasks
      .map((t) => {
        if (!t.statusChanges?.length) return t
        const last = t.statusChanges.findLast((change) => change.at.slice(0, 10) <= range.to)
        return { ...t, completedAt: last?.status === 'completed' ? last.at : null }
      })
      .filter(
        (t) =>
          inRange(t.createdAt, range) ||
          (t.completedAt && inRange(t.completedAt, range)) ||
          (t.createdAt.slice(0, 10) <= range.to &&
            (!t.completedAt || t.completedAt.slice(0, 10) > range.to)),
      )
      .filter((t) => {
        if (!filters.groupId && !filters.stage) return true
        const m = t.memberId ? memberById.get(canonical(t.memberId)) : undefined
        return Boolean(m && matches(memberState(m, range.to)))
      })
    const openTasks = tasks.filter(
      (t) =>
        t.createdAt.slice(0, 10) <= range.to &&
        (!t.completedAt || t.completedAt.slice(0, 10) > range.to),
    )
    const counts: Record<string, number> = {
      registered: population.length,
      participants: participants.size,
      registrations: new Set(registrations.map((r) => canonical(r.memberId))).size,
      visits: present.size,
      average: attendanceServices.length
        ? Math.round((present.size / attendanceServices.length) * 10) / 10
        : 0,
      first: newcomers.length,
      returned: newcomers.filter((n) => n.outcome === 'returned').length,
      pending: newcomers.filter((n) => n.outcome === 'pending').length,
      closed: closed.length,
      open: services.length - closed.length,
      noGroup: population.filter((m) => isUnassigned(m.primaryCellId)).length,
      incomplete: population.filter((m) => !m.hasPhone || !m.hasBirthday || !m.gender).length,
      tasks: openTasks.length,
      overdue: openTasks.filter((t) => t.dueAt && t.dueAt.slice(0, 10) <= range.to).length,
      completed: tasks.filter((t) =>
        t.statusChanges?.length
          ? t.statusChanges.some(
              (change) => change.status === 'completed' && inRange(change.at, range),
            )
          : t.completedAt && inRange(t.completedAt, range),
      ).length,
    }
    const completedWindows = (counts.first ?? 0) - (counts.pending ?? 0)
    counts.returnRate = completedWindows > 0 ? ((counts.returned ?? 0) / completedWindows) * 100 : 0
    return {
      services,
      closed,
      selectedRows,
      participants,
      population,
      registrations,
      newcomers,
      tasks,
      openTasks,
      counts,
    }
  }
  const current = analyze(filters)
  const comparison = comparisonRange(filters)
  const previous = comparison ? analyze(comparison) : null
  const { population, participants, closed, registrations, newcomers, selectedRows } = current
  const tables: ReportTable[] = []
  const metric = (key: string, label: string, tableKey: string): ReportMetric => ({
    key,
    label,
    value:
      key === 'registrations' &&
      filters.mode === 'service' &&
      !registrations.length &&
      (!facts.registrationTrackingStartedAt ||
        filters.to < facts.registrationTrackingStartedAt.slice(0, 10))
        ? null
        : key === 'returnRate' && current.counts.first === current.counts.pending
          ? null
          : (current.counts[key] ?? 0),
    previous:
      key === 'returnRate' && previous?.counts.first === previous?.counts.pending
        ? null
        : (previous?.counts[key] ?? null),
    tableKey,
    description: (
      {
        registered: 'Everyone on the list by the end date, including names added earlier.',
        registrations:
          'People whose names were added to the app during these dates. They may already attend church.',
        participants:
          'People ticked present at one or more services during these dates. Each person counts once. Only completed attendance lists count.',
        first:
          'People whose earliest saved attendance is in these dates. This may not be their first visit to church.',
      } as Record<string, string>
    )[key],
  })
  const populationTable = table(
    'population',
    'People on the list at the end of this period',
    ['Name', 'Membership stage', 'Status', 'Group'],
    population.map((m) =>
      personRow(m.id, [
        m.displayName,
        pretty(m.membershipStage),
        pretty(m.status),
        ('cellName' in m ? m.cellName : null) ?? groupName(m.primaryCellId),
      ]),
    ),
  )
  const participantsTable = table(
    'participants',
    'People who attended',
    ['Name', 'Services attended'],
    [...participants].map((id) =>
      personRow(id, [
        memberById.get(id)?.displayName ?? 'Unknown member',
        new Set(
          selectedRows
            .filter((r) => r.present && canonical(r.memberId) === id)
            .map((r) => r.serviceId),
        ).size,
      ]),
    ),
  )
  const registrationTable = table(
    'registrations',
    'People added to the list',
    ['Name', 'Added on', 'Membership stage', 'Service', 'Date source'],
    registrations.map((r) =>
      personRow(r.memberId, [
        memberById.get(canonical(r.memberId))?.displayName ?? 'Unknown member',
        r.registeredAt.slice(0, 10),
        pretty(
          memberState(memberById.get(canonical(r.memberId))!, r.registeredAt.slice(0, 10))
            .membershipStage,
        ),
        r.serviceId
          ? `${knownServices.get(r.serviceId)?.typeName ?? 'Service'} · ${knownServices.get(r.serviceId)?.date ?? ''}`
          : 'Not linked to a service',
        r.inferredFromProfile ? 'Profile creation date' : 'Registration record',
      ]),
    ),
  )
  const newcomerTable = table(
    'newcomers',
    'First recorded attendees and returns',
    ['Name', 'First attendance', 'Return outcome', 'Current stage', 'Current group'],
    newcomers.map((n) => {
      const m = memberById.get(n.id)
      return personRow(n.id, [
        m?.displayName ?? 'Unknown member',
        n.first,
        pretty(n.outcome),
        pretty(m?.membershipStage ?? null),
        groupName(m?.primaryCellId ?? null),
      ])
    }),
  )
  const servicesTable = table(
    'services',
    'Service detail',
    [
      'Date',
      'Service',
      'Attendance state',
      'Present',
      'New registrations',
      'Door headcount',
      'Eligible roll',
      'Absent (captured roll)',
    ],
    current.services.map((s) => {
      const rows = selectedRows.filter((r) => r.serviceId === s.id)
      const present = new Set(rows.filter((r) => r.present).map((r) => canonical(r.memberId))).size
      return {
        id: s.id,
        href: `/reports/service?serviceId=${s.id}`,
        cells: [
          s.date,
          s.title ?? s.typeName,
          s.closed ? 'Closed' : s.submitted ? 'Awaiting approval' : 'Open',
          s.closed ? present : null,
          new Set(
            facts.registrations
              .filter((r) => r.serviceId === s.id)
              .filter((r) => {
                const m = memberById.get(canonical(r.memberId))
                return m && matches(memberState(m, r.registeredAt.slice(0, 10)))
              })
              .map((r) => canonical(r.memberId)),
          ).size,
          filters.groupId || filters.stage ? null : s.headcount,
          captureIds.has(s.id)
            ? new Set(rows.filter((r) => r.eligible).map((r) => canonical(r.memberId))).size
            : filters.groupId || filters.stage
              ? null
              : s.rosterSize,
          s.closed && captureIds.has(s.id)
            ? new Set(
                rows.filter((r) => r.eligible && !r.present).map((r) => canonical(r.memberId)),
              ).size
            : null,
        ],
      }
    }),
  )
  let metrics: ReportMetric[] = []
  const breakdowns: ChurchReport['breakdowns'] = []
  const tally = (title: string, values: string[]) => {
    const counts = new Map<string, number>()
    for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
    breakdowns.push({
      title,
      rows: [...counts]
        .map(([label, value]) => ({ label, value }))
        .toSorted((a, b) => b.value - a.value),
    })
  }
  switch (area) {
    case 'overview':
      metrics = [
        metric('registered', `Names on the list by ${reportDateLabel(filters.to)}`, 'population'),
        metric('participants', 'People marked present during these dates', 'participants'),
        metric(
          'registrations',
          filters.mode === 'service'
            ? 'New registrations'
            : `Names added ${reportPeriodLabel(filters.from, filters.to)}`,
          'registrations',
        ),
        metric('first', 'People marked present for the first time in our records', 'newcomers'),
      ]
      tables.push(
        populationTable,
        participantsTable,
        registrationTable,
        newcomerTable,
        servicesTable,
      )
      break
    case 'people':
      metrics = [
        metric('registered', `Names on the list by ${reportDateLabel(filters.to)}`, 'population'),
        metric(
          'registrations',
          filters.mode === 'service'
            ? 'New registrations'
            : `Names added ${reportPeriodLabel(filters.from, filters.to)}`,
          'registrations',
        ),
        metric('noGroup', 'Without a group', 'no-group'),
      ]
      tables.push(populationTable, registrationTable, {
        ...populationTable,
        key: 'no-group',
        title: 'People without a group',
        rows: populationTable.rows.filter((r) =>
          isUnassigned(population.find((m) => m.id === r.id)?.primaryCellId ?? null),
        ),
      })
      tables.push(
        table(
          'membership-changes',
          'Membership and status changes',
          ['Name', 'Changed on', 'Previous stage', 'New stage', 'Previous status', 'New status'],
          facts.history.flatMap((h) => {
            if (!inRange(h.effectiveAt, filters) || !matches(h)) return []
            const previousState = historyByMember
              .get(h.memberId)
              ?.findLast((entry) => entry.effectiveAt < h.effectiveAt)
            if (
              !previousState ||
              (previousState.membershipStage === h.membershipStage &&
                previousState.status === h.status)
            )
              return []
            return [
              {
                ...personRow(h.memberId, [
                  memberById.get(canonical(h.memberId))?.displayName ?? 'Unknown member',
                  h.effectiveAt.slice(0, 10),
                  pretty(previousState.membershipStage),
                  pretty(h.membershipStage),
                  pretty(previousState.status),
                  pretty(h.status),
                ]),
                id: `${h.memberId}:${h.effectiveAt}`,
              },
            ]
          }),
        ),
      )
      tally(
        'Membership stages',
        population.map((m) => pretty(m.membershipStage)),
      )
      tally(
        'Member status',
        population.map((m) => pretty(m.status)),
      )
      tally(
        'Gender',
        population.map((m) => pretty(m.gender)),
      )
      tally(
        'Age at period end',
        population.map((m) => {
          if (!m.birthYear) return 'Year not recorded'
          const age = Number(filters.to.slice(0, 4)) - m.birthYear
          return age < 13
            ? 'Under 13'
            : age < 20
              ? '13–19'
              : age < 36
                ? '20–35'
                : age < 60
                  ? '36–59'
                  : '60+'
        }),
      )
      break
    case 'services':
      metrics = [
        metric('visits', 'Total attendances', 'attendances'),
        metric('participants', 'Unique people', 'participants'),
        metric(
          'average',
          filters.mode === 'day' || filters.mode === 'service'
            ? 'Average per service'
            : 'Average per closed service',
          'services',
        ),
        metric(
          'registrations',
          filters.mode === 'service'
            ? 'New registrations'
            : `Names added ${reportPeriodLabel(filters.from, filters.to)}`,
          'registrations',
        ),
      ]
      tables.push(
        servicesTable,
        participantsTable,
        registrationTable,
        table(
          'attendances',
          'Recorded attendances',
          ['Name', 'Service date', 'Service type', 'Group at service'],
          selectedRows
            .filter((r) => r.present)
            .map((r) => ({
              ...personRow(r.memberId, [
                memberById.get(canonical(r.memberId))?.displayName ?? 'Unknown member',
                knownServices.get(r.serviceId)?.date ?? '',
                knownServices.get(r.serviceId)?.typeName ?? '',
                r.cellName ?? 'No group assigned',
              ]),
              id: `${r.serviceId}:${r.memberId}`,
            })),
        ),
      )
      tally(
        'Attendance by service type',
        selectedRows
          .filter((r) => r.present)
          .map((r) => knownServices.get(r.serviceId)?.typeName ?? 'Unknown'),
      )
      break
    case 'visitors':
      breakdowns.push({
        title: 'Visitor progression (current integration)',
        rows: [
          { label: 'First recorded attendees', value: newcomers.length },
          {
            label: 'Returned within window',
            value: newcomers.filter((n) => n.outcome === 'returned').length,
          },
          {
            label: 'Returned and in a group today',
            value: newcomers.filter(
              (n) =>
                n.outcome === 'returned' &&
                !isUnassigned(memberById.get(n.id)?.primaryCellId ?? null),
            ).length,
          },
          {
            label: 'Returned, grouped, and member today',
            value: newcomers.filter(
              (n) =>
                n.outcome === 'returned' &&
                !isUnassigned(memberById.get(n.id)?.primaryCellId ?? null) &&
                memberById.get(n.id)?.membershipStage === 'member',
            ).length,
          },
        ],
      })
      metrics = [
        metric('first', 'People marked present for the first time in our records', 'newcomers'),
        metric('returned', 'Returned within window', 'returned'),
        metric('pending', 'Return window pending', 'pending'),
        { ...metric('returnRate', 'Newcomer return rate', 'newcomers'), unit: 'percent' },
      ]
      tables.push(
        newcomerTable,
        {
          ...newcomerTable,
          key: 'returned',
          title: 'Returned newcomers',
          rows: newcomerTable.rows.filter(
            (r) => newcomers.find((n) => n.id === r.id)?.outcome === 'returned',
          ),
        },
        {
          ...newcomerTable,
          key: 'pending',
          title: 'Pending return windows',
          rows: newcomerTable.rows.filter(
            (r) => newcomers.find((n) => n.id === r.id)?.outcome === 'pending',
          ),
        },
      )
      break
    case 'groups': {
      metrics = [
        metric('participants', 'Unique participants', 'participants'),
        metric('noGroup', 'Without a group', 'no-group'),
      ]
      const groupRows = facts.options.groups
        .filter((g) => !filters.groupId || g.id === filters.groupId)
        .map((g) => {
          const rows = selectedRows.filter((r) => r.cellId === g.id)
          const eligible = rows.filter((r) => r.eligible).length
          const presentEligible = rows.filter((r) => r.eligible && r.present).length
          return {
            id: g.id,
            cells: [
              g.name,
              population.filter((m) => m.primaryCellId === g.id).length,
              new Set(rows.filter((r) => r.present).map((r) => canonical(r.memberId))).size,
              eligible ? Math.round((presentEligible / eligible) * 100) : null,
              previous ? previous.population.filter((m) => m.primaryCellId === g.id).length : null,
              previous
                ? population.filter((m) => m.primaryCellId === g.id).length -
                  previous.population.filter((m) => m.primaryCellId === g.id).length
                : null,
            ],
          }
        })
      tables.push(
        table(
          'groups',
          'Group membership and participation',
          [
            'Group',
            'Members at period end',
            'Unique participants',
            'Attendance rate % (captured rolls)',
            'Members at comparison end',
            'Membership change',
          ],
          groupRows,
        ),
        populationTable,
        participantsTable,
        {
          ...populationTable,
          key: 'no-group',
          title: 'People without a group',
          rows: populationTable.rows.filter((r) =>
            isUnassigned(population.find((m) => m.id === r.id)?.primaryCellId ?? null),
          ),
        },
      )
      breakdowns.push({
        title: 'People by group at period end',
        rows: facts.options.groups
          .filter((g) => !filters.groupId || g.id === filters.groupId)
          .map((g) => ({
            label: g.name,
            value: population.filter((m) => m.primaryCellId === g.id).length,
          })),
      })
      break
    }
    case 'care': {
      metrics = facts.canReadTasks
        ? [
            metric('tasks', 'Open at period end', 'open-tasks'),
            metric('overdue', 'Due by period end', 'overdue'),
            metric('completed', 'Completed in period', 'completed'),
          ]
        : []
      const taskRows = (tasks: TaskFact[]) =>
        tasks.map((t) => ({
          id: t.id,
          href: '/tasks',
          cells: [
            t.title,
            t.memberId
              ? (memberById.get(canonical(t.memberId))?.displayName ?? 'Unknown member')
              : 'No linked member',
            t.assignee,
            t.dueAt?.slice(0, 10) ?? null,
            t.completedAt?.slice(0, 10) ?? null,
          ],
        }))
      if (facts.canReadTasks)
        tables.push(
          table(
            'open-tasks',
            'Open follow-up tasks',
            ['Task', 'Person', 'Assigned to', 'Due date', 'Completed'],
            taskRows(current.openTasks),
          ),
          table(
            'overdue',
            'Tasks due by period end',
            ['Task', 'Person', 'Assigned to', 'Due date', 'Completed'],
            taskRows(
              current.openTasks.filter((t) => t.dueAt && t.dueAt.slice(0, 10) <= filters.to),
            ),
          ),
          table(
            'completed',
            'Completed follow-ups',
            ['Task', 'Person', 'Assigned to', 'Due date', 'Completed'],
            taskRows(
              current.tasks.filter((t) =>
                t.statusChanges?.length
                  ? t.statusChanges.some(
                      (change) => change.status === 'completed' && inRange(change.at, filters),
                    )
                  : t.completedAt && inRange(t.completedAt, filters),
              ),
            ),
          ),
        )
      break
    }
    case 'quality':
      metrics = [
        metric('incomplete', 'Incomplete profiles', 'incomplete'),
        metric('open', 'Unclosed services', 'unclosed'),
        metric('closed', 'Closed services', 'closed'),
      ]
      tables.push(
        table(
          'incomplete',
          'Profiles needing attention (current details)',
          ['Name', 'Missing phone', 'Missing birthday', 'Missing gender'],
          population
            .filter((m) => !m.hasPhone || !m.hasBirthday || !m.gender)
            .map((m) =>
              personRow(m.id, [
                m.displayName,
                m.hasPhone ? 'No' : 'Yes',
                m.hasBirthday ? 'No' : 'Yes',
                m.gender ? 'No' : 'Yes',
              ]),
            ),
        ),
        {
          ...servicesTable,
          key: 'unclosed',
          title: 'Open or awaiting approval',
          rows: servicesTable.rows.filter(
            (r) => current.services.find((s) => s.id === r.id)?.closed === false,
          ),
        },
        {
          ...servicesTable,
          key: 'closed',
          title: 'Closed services',
          rows: servicesTable.rows.filter(
            (r) => current.services.find((s) => s.id === r.id)?.closed === true,
          ),
        },
      )
      break
  }
  if (metrics.some((metric) => metric.key === 'registrations')) {
    const stages = new Map<string, number>([
      ['first_timer', 0],
      ['visitor', 0],
      ['regular', 0],
      ['member', 0],
    ])
    let limited = false
    for (const registration of registrations) {
      const member = memberById.get(canonical(registration.memberId))
      if (!member) continue
      const state = memberState(member, registration.registeredAt.slice(0, 10))
      limited ||= !state.historyKnown
      stages.set(state.membershipStage, (stages.get(state.membershipStage) ?? 0) + 1)
    }
    const labels: Record<string, string> = {
      first_timer: 'First timers',
      visitor: 'Visitors',
      regular: 'Regulars',
      member: 'Members',
    }
    breakdowns.push({
      tableKey: 'registrations',
      title: 'Membership stages of names added during these dates',
      description: limited
        ? 'Only these added names. Some older stage history is missing, so current stages are used where needed.'
        : 'Only these added names, using their saved stage when they were added.',
      rows: [...stages].map(([stage, value]) => ({ label: labels[stage] ?? pretty(stage), value })),
    })
  }
  const notes = [
    'People marked present counts each person once, using completed attendance lists. Open lists and lists waiting for approval are not counted yet.',
    'Names on the list is the total by the end date, including names added before these dates and people of any active/inactive status. Service filters do not change this total.',
    'People added to the list counts profiles added during these dates, including imported profiles. It does not mean they first joined the church then.',
  ]
  if (
    filters.serviceTypeId &&
    facts.members.some(
      (member) => !trackedMemberIds.has(member.id) && inRange(member.createdAt, filters),
    )
  )
    notes.push(
      'Some older profiles have no service recorded. They cannot be included when a service filter is selected.',
    )
  if (registrations.some((registration) => registration.inferredFromProfile))
    notes.push(
      'Some older entries use profile creation dates because they have no registration record. Their first church visit and service are not guessed.',
    )
  if (
    current.closed.some(
      (s) =>
        !captureIds.has(s.id) ||
        facts.captures.find((c) => c.serviceId === s.id)?.historyComplete === false,
    ) ||
    selectedRows.some((r) => !r.historyKnown) ||
    population.some((m) => !m.historyKnown)
  )
    notes.push(
      'Historical coverage is limited for this selection. Before history capture began, breakdowns may use current profile details; legacy absences and group rates are not reconstructed.',
    )
  if (area === 'services')
    notes.push(
      'Service registration counts include everyone explicitly attributed to that service, even if their profile was entered later. The new-registration headline uses the profile registration date.',
    )
  if (area === 'groups')
    notes.push(
      'Group participation reports use primary cell assignments. Ministry staffing is outside this report.',
    )
  if (area === 'people')
    notes.push(
      'Age bands use birth year at period end and are approximate. Missing birth years are shown separately.',
    )
  if (area === 'visitors')
    notes.push(
      `First attendee means first recorded attendance, not necessarily their first visit to church. Returns are checked across all closed service types within ${filters.returnWeeks} weeks, as of ${facts.evaluatedAt.slice(0, 10)}. Pending windows are excluded from the return-rate denominator. Current stage and group describe integration today, not a historical conversion date.`,
    )
  if (area === 'visitors' && current.counts.first === current.counts.pending)
    notes.push(
      'There are no completed return windows in this selection. The return rate is unavailable until a return outcome can be measured.',
    )
  if (area === 'care')
    notes.push(
      facts.canReadTasks
        ? 'Task visibility follows the same assigned/created-by scope as Follow-up tasks. Task status at period end is reconstructed from audited changes where available; older unaudited records use their saved completion date. Service type does not filter care tasks.'
        : 'Follow-up task permission is required to view care records.',
    )
  if (area === 'quality')
    notes.push(
      'Profile completeness uses contact-presence flags today; it does not expose phone values. Service completeness is for the selected period.',
    )
  if (filters.groupId || filters.stage)
    notes.push(
      'Group and stage filters use the profile at each service or registration where known, and the profile at period end for register totals. Door headcounts are hidden because they cannot be split by these filters.',
    )
  const trend = closed
    .map((s) => ({
      label: `${s.date} · ${s.typeName}`,
      value: new Set(
        selectedRows
          .filter((r) => r.serviceId === s.id && r.present)
          .map((r) => canonical(r.memberId)),
      ).size,
      reference: filters.groupId || filters.stage ? null : s.headcount,
    }))
    .toSorted((a, b) => a.label.localeCompare(b.label))
  return {
    area,
    title: {
      overview: 'Church overview',
      people: 'People and membership',
      services: 'Services and attendance',
      visitors: 'Visitors and integration',
      groups: 'Cells and groups',
      care: 'Pastoral care and follow-up',
      quality: 'Administration and data quality',
    }[area],
    filters,
    evaluatedAt: facts.evaluatedAt,
    comparison,
    metrics,
    trend,
    breakdowns,
    tables,
    notes,
    options: facts.options,
    canExport,
  }
}
