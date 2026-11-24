/**
 * The contract between the model, the server and the review screen.
 *
 * Client-safe in the sense of CLAUDE.md §1: this module imports nothing from
 * `src/db` or `src/lib/server`, so the extraction prompt, the server function
 * that validates the model's answer, and the dialog a person reviews it in all
 * speak the same types. The precedent is `src/lib/dates.ts`.
 *
 * ## The one idea this file is built around
 *
 * **A model reading a WhatsApp message is a witness, not a source.** Nothing
 * here is trusted:
 *
 *  - `ExtractedPerson` is what the model claims. Every field is nullable,
 *    because a list scribbled in a group chat genuinely does not contain most
 *    of them, and a model that cannot say "not given" will invent.
 *  - `DraftRow` is that claim plus what the *server* worked out about it with
 *    the same code everything else uses — `parsePhone`, `parseFullName`,
 *    `scoreRegistrationMatch`. The model never decides whether a phone number
 *    is valid or whether somebody is already on the roll.
 *  - Nothing reaches `members` until a person presses the button.
 *
 * This is the same rule the spreadsheet importer already follows ("a row is
 * never rejected for bad data … NOTHING is ever auto-merged"), applied to a
 * source that is much less reliable than a spreadsheet.
 */
import { z } from 'zod'

/* ------------------------------------------------------------------ */
/* Membership stage                                                   */
/* ------------------------------------------------------------------ */

export const MEMBERSHIP_STAGES = ['first_timer', 'visitor', 'regular', 'member'] as const
export type MembershipStage = (typeof MEMBERSHIP_STAGES)[number]

export const MEMBERSHIP_STAGE_LABELS: Record<MembershipStage, string> = {
  first_timer: 'First timer',
  visitor: 'Visitor',
  regular: 'Regular',
  member: 'Member',
}

/**
 * Above this many people, the review stops being row-by-row.
 *
 * A pasted group-chat list is a dozen people and every one of them deserves
 * a look. The membership spreadsheet is ~1,000 and scrolling it in a dialog
 * is not review, it is theatre — nobody reads row 700, so the screen would
 * be claiming an inspection that did not happen. Past this point the dialog
 * shows counts and problems instead, which is an honest description of what
 * a person can actually check about a file that size.
 */
export const ROW_BY_ROW_LIMIT = 150

/* ------------------------------------------------------------------ */
/* What the model is asked for                                        */
/* ------------------------------------------------------------------ */

/**
 * One person, as read out of the pasted text or the photo.
 *
 * Every field except the name is nullable and every field is optional to the
 * model in practice, because the realistic input is "Ama Serwaa 0244123456"
 * repeated forty times. Asking for more than is there is how a list of names
 * becomes a list of invented genders.
 *
 * Deliberately NOT asked for:
 *
 *  - Anything derived. No `givenName`/`familyName` split — `parseFullName`
 *    does that, it already handles the honorifics and reversed order this
 *    roster is full of, and a second opinion from a model would just be a
 *    second answer to keep in step with the first.
 *  - `membershipStage`. It looks tempting ("new converts" in the message
 *    header) but the stage drives follow-up, and a model guessing it from a
 *    group name would be a silent, consequential wrong answer. The reviewer
 *    sets it for the whole batch instead.
 *  - E.164 phone numbers. `parsePhone` owns that, including the Ghanaian
 *    prefixes and the "0268855759/0558126267" shared-cell shape.
 */
export const extractedPersonSchema = z.object({
  /**
   * The person's name, exactly as written in the source.
   *
   * Not cleaned up, not title-cased, not reordered: `parseFullName` does all
   * of that downstream, and a reviewer comparing the draft against the
   * original needs to see what was actually written.
   */
  name: z.string().trim().min(1).max(120),

  /** The phone number as written. Parsed server-side, never by the model. */
  phone: z.string().trim().max(60).nullable(),

  gender: z.enum(['male', 'female']).nullable(),

  /**
   * Birthday as three separate facts, because that is how this database
   * stores it and how people actually give it — "14 March" with no year is
   * the common case, and most of the roster is a bare month.
   */
  birthDay: z.number().int().min(1).max(31).nullable(),
  birthMonth: z.number().int().min(1).max(12).nullable(),
  birthYear: z.number().int().min(1900).max(2100).nullable(),

  maritalStatus: z.enum(['single', 'married', 'divorced', 'separated', 'widowed']).nullable(),

  email: z.string().trim().max(200).nullable(),

  residentialAddress: z.string().trim().max(300).nullable(),

  /**
   * Anything else said about this person that does not fit a field —
   * "wants to join the choir", "Kofi's wife", "needs a lift".
   *
   * This field is why the whole thing is worth doing. A rough list from a
   * group chat is mostly *context*, and a schema that silently drops it
   * would throw away the reason somebody wrote the message.
   */
  note: z.string().trim().max(500).nullable(),

  /**
   * The exact fragment of the input this person was read from.
   *
   * The single most important field for review. It is what lets the dialog
   * show "From: Ama Serwaa — 0244123456" under the parsed record, so a
   * reviewer can check the model against the source without scrolling back
   * through a wall of pasted chat. A hallucinated person has no plausible
   * source line, which makes this a detector as well as a convenience.
   */
  sourceText: z.string().trim().max(500),
})

export type ExtractedPerson = z.infer<typeof extractedPersonSchema>

/**
 * The whole answer: the people, and what the model could not manage.
 *
 * `notes` exists because the alternative is a model that silently drops the
 * half of the photo it could not read. An importer that quietly returns 12
 * people from a list of 20 is the exact failure this codebase keeps
 * producing — a confident, wrong, un-announced answer.
 */
export const extractionSchema = z.object({
  people: z.array(extractedPersonSchema).max(300),
  notes: z.array(z.string().trim().max(300)).max(20),
})

export type Extraction = z.infer<typeof extractionSchema>

/* ------------------------------------------------------------------ */
/* What the server makes of it                                        */
/* ------------------------------------------------------------------ */

/**
 * Why a row is flagged for attention.
 *
 * A closed vocabulary rather than free text, so the dialog can group and
 * count them and so the check suite can assert on them. Each one is
 * actionable — it tells the reviewer what to *do* — which is the test for
 * whether a flag belongs here at all.
 */
export const ROW_FLAGS = [
  /** A record on the roster looks like this person. Needs a decision. */
  'possible-duplicate',
  /** Another row in this same batch looks like this person. */
  'duplicate-in-batch',
  /** Something was written in the phone field and it is not a usable number. */
  'phone-unparseable',
  /** Parses, but the prefix is not one Ghanaian networks use. */
  'phone-suspicious',
  /** No phone number at all. Not an error — 44 of the roster have none. */
  'no-phone',
  /** The name could not be split into given/family with any confidence. */
  'name-unclear',
  /** A day of birth with no month, or 31 February. Cannot be stored. */
  'birthday-invalid',
  /** Something non-empty in the email field that is not an email address. */
  'email-invalid',
] as const

export type RowFlag = (typeof ROW_FLAGS)[number]

/**
 * What each flag says on screen, and how loudly.
 *
 * `blocking` means the row cannot be imported until it is fixed or dropped —
 * the red "Needs price" equivalent from the design. Everything else is amber:
 * worth a look, imported anyway if the reviewer is happy.
 *
 * Only two things block, and both for the same reason: they are values the
 * database cannot hold, so importing would either throw or silently store
 * something other than what is on screen. A possible duplicate is explicitly
 * NOT blocking — families share names and handsets here, and refusing the
 * import would make the AI importer worse at the exact case the duplicate
 * queue already exists to adjudicate.
 */
export const ROW_FLAG_INFO: Record<RowFlag, { label: string; blocking: boolean; hint: string }> = {
  'possible-duplicate': {
    label: 'Similar',
    blocking: false,
    hint: 'Someone on the roll looks like this person. Import anyway, or drop the row.',
  },
  'duplicate-in-batch': {
    label: 'Twice in this list',
    blocking: false,
    hint: 'This person appears more than once in what you pasted.',
  },
  'phone-unparseable': {
    label: 'Check number',
    blocking: true,
    hint: 'That is not a number we could text. Fix it, or clear it to import without one.',
  },
  'phone-suspicious': {
    label: 'Unusual number',
    blocking: false,
    hint: 'The prefix is not one a Ghanaian network uses. It may still be right.',
  },
  'no-phone': {
    label: 'No number',
    blocking: false,
    hint: 'Nothing to text them on. Plenty of the roll is like this.',
  },
  'name-unclear': {
    label: 'Check name',
    blocking: false,
    hint: 'We could not tell which part is the surname. The full name is stored as written.',
  },
  'birthday-invalid': {
    label: 'Check birthday',
    blocking: true,
    hint: 'That birthday is not a real date, or has a day with no month.',
  },
  'email-invalid': {
    label: 'Check email',
    blocking: true,
    hint: 'That does not look like an email address. Fix it, or clear it.',
  },
}

/** A record on the roster that might be the same person as a draft row. */
export type DraftMatch = {
  memberId: string
  displayName: string
  /** Null when the reviewer may not see phone numbers. */
  phoneDisplay: string | null
  cellName: string | null
  score: number
  reasons: string[]
}

/**
 * One row of a draft: what the model said, what the server made of it, and
 * what the reviewer has decided so far.
 *
 * The reviewer's edits are written back into `person`, so the draft is always
 * "the current best version of this record" rather than an original plus a
 * patch. Re-analysing after an edit recomputes `flags` and `matches` from the
 * edited values, which is what makes fixing a phone number actually clear the
 * flag.
 */
export type DraftRow = {
  /** Stable across saves, so the dialog can keep selection across a refetch. */
  id: string
  person: ExtractedPerson
  flags: RowFlag[]
  /** Roster records that look like this person, best first. */
  matches: DraftMatch[]
  /**
   * Set by the reviewer. A dropped row stays in the draft — so the provenance
   * records what was rejected — and is simply not imported.
   */
  dropped: boolean
  /**
   * The reviewer has looked at the duplicate warning and wants both records.
   * Suppresses `possible-duplicate` from the blocking/attention counts
   * without hiding the match itself.
   */
  keepDespiteMatch: boolean
  /** E.164, computed server-side from `person.phone`. Null when unusable. */
  phoneE164: string | null

  /**
   * This person's membership stage. Always set — there is no batch default.
   *
   * The first version put one stage in the footer and applied it to
   * everybody, which was wrong: a real list is mixed ("the new converts and
   * a few regulars who came back"), and forcing one value silently
   * relabelled established members as first timers, which then drives
   * follow-up at people who do not need it. Every row carries its own,
   * changed in bulk from the toolbar.
   *
   * Deliberately NOT asked of the model (see the note on `ExtractedPerson`):
   * a guess from a group name is a consequential invention. A template
   * spreadsheet DOES set it, because the form asks "is this your first
   * time" — so a sheet arrives already correct, per person.
   */
  stage: MembershipStage

  /**
   * Whether to mark this person present at the chosen gathering.
   *
   * Per person because a list written up after the fact routinely mixes
   * people who were in the room with people who were only mentioned.
   */
  present: boolean
}

/* ------------------------------------------------------------------ */
/* Reading a draft                                                    */
/* ------------------------------------------------------------------ */

/** Flags that still want attention, honouring the reviewer's decisions. */
export function liveFlags(row: DraftRow): RowFlag[] {
  if (row.keepDespiteMatch) {
    return row.flags.filter((f) => f !== 'possible-duplicate' && f !== 'duplicate-in-batch')
  }
  return row.flags
}

/** Can this row be imported as it stands? */
export function isBlocked(row: DraftRow): boolean {
  return !row.dropped && liveFlags(row).some((f) => ROW_FLAG_INFO[f].blocking)
}

/** Worth a look, but would import fine. */
export function needsAttention(row: DraftRow): boolean {
  return !row.dropped && liveFlags(row).length > 0
}

export type DraftSummary = {
  total: number
  /** Rows that would be created if the button were pressed now. */
  importable: number
  dropped: number
  blocked: number
  attention: number
  /** How many of the kept, importable rows will be marked present. */
  present: number
}

export function summarise(rows: DraftRow[]): DraftSummary {
  const kept = rows.filter((r) => !r.dropped)
  const blocked = kept.filter(isBlocked)
  return {
    total: rows.length,
    importable: kept.length - blocked.length,
    dropped: rows.length - kept.length,
    blocked: blocked.length,
    attention: kept.filter(needsAttention).length,
    present: kept.filter((r) => r.present && !isBlocked(r)).length,
  }
}

/* ------------------------------------------------------------------ */
/* Rendering                                                          */
/* ------------------------------------------------------------------ */

const MONTHS_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

/** "14 Mar 1991", "Mar", or null. Mirrors how the roster stores a birthday. */
export function describeBirthday(person: ExtractedPerson): string | null {
  if (person.birthMonth === null) return null
  const month = MONTHS_SHORT[person.birthMonth - 1] ?? ''
  const day = person.birthDay === null ? '' : `${person.birthDay} `
  const year = person.birthYear === null ? '' : ` ${person.birthYear}`
  return `${day}${month}${year}`.trim()
}

/** A one-line description of what is known, for the row in the list. */
export function describeRow(row: DraftRow): string {
  const parts = [
    row.phoneE164 ?? row.person.phone,
    row.person.gender === null ? null : row.person.gender === 'male' ? 'Male' : 'Female',
    describeBirthday(row.person),
    row.person.residentialAddress,
  ].filter((p): p is string => Boolean(p))
  return parts.length > 0 ? parts.join(' · ') : 'Name only'
}
