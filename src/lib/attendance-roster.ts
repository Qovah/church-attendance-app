/** Presence filters use pending taps immediately and preserve the existing search/name order. */
export function rosterPresence(
  row: { id: string; present: boolean },
  optimistic: ReadonlyMap<string, boolean>,
): boolean {
  return optimistic.get(row.id) ?? row.present
}

export function filterRosterPresence<T extends { id: string; present: boolean }>(
  rows: T[],
  presentOnly: boolean,
  optimistic: ReadonlyMap<string, boolean>,
): T[] {
  return presentOnly ? rows.filter((row) => rosterPresence(row, optimistic)) : rows
}
