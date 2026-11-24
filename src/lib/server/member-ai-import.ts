/**
 * Reading a rough list of people — a WhatsApp dump, a photo of a sign-up
 * sheet, a forwarded SMS — and turning it into a reviewable draft.
 *
 * Server-only, and NOT a `createServerFn` module: nothing in `src/routes`
 * imports it. The server functions that call it live in
 * `./ai-imports.ts`, which exports server functions and nothing else
 * (CLAUDE.md §1).
 *
 * ## What the model is and is not allowed to decide
 *
 * It reads. That is all. Everything with a consequence is computed here, by
 * the same code the rest of the app uses:
 *
 *   phone numbers      `parsePhone`              (not the model)
 *   name splitting     `parseFullName`           (not the model)
 *   "already on roll"  `scoreRegistrationMatch`  (not the model)
 *   membership stage   the reviewer, per batch   (not the model)
 *   what gets written  the reviewer, per row     (not the model)
 *
 * The reason is cheap to state and expensive to learn: a model asked whether
 * two Ghanaian names are the same person will answer confidently either way,
 * and this roster contains both "Yeboah Solomon / Solomon Yeboah" (one
 * person) and two unrelated people who share an Akan day-name. The scoring in
 * `@/lib/duplicate-match` was calibrated against this actual roster. A model's
 * opinion would be a second, uncalibrated answer that disagrees with the
 * duplicate queue.
 *
 * ## Personal data leaves the building here
 *
 * This is the only part of the app that sends member details to a third-party
 * API, and it sends them outside Ghana (CLAUDE.md §3). That is inherent to
 * the feature, not an oversight, but it has consequences that are written
 * down rather than assumed:
 *
 *  - Only what the user pasted or uploaded is sent. The roster is NEVER sent.
 *    Duplicate matching happens here, after the model has answered, against a
 *    roster the model never sees. A thousand members' names and numbers do
 *    not leave the database because somebody pasted four.
 *  - The uploaded bytes are not stored (see `src/db/schema/ai-imports.ts`).
 *  - The permission is its own (`members.import_ai`), so granting it is a
 *    deliberate act and not a side effect of being allowed to add a member.
 */
import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { Output, generateText } from 'ai'
import { eq, isNull } from 'drizzle-orm'
import { db } from '@/db'
import { groups, members } from '@/db/schema'
import { SUGGEST_MATCH_THRESHOLD, scoreRegistrationMatch } from '@/lib/duplicate-match'
import {
  type DraftMatch,
  type DraftRow,
  type ExtractedPerson,
  type MembershipStage,
  type RowFlag,
  extractionSchema,
} from '@/lib/member-intake'
import { parseFullName } from '@/lib/names'
import { formatPhoneForDisplay, parsePhone } from '@/lib/phone'

/* ------------------------------------------------------------------ */
/* Models                                                             */
/* ------------------------------------------------------------------ */

/**
 * The two models, in the order they are tried.
 *
 * Haiku first: it is the cheaper of the two and reads handwriting and
 * WhatsApp formatting well enough for this. `gpt-6-luna` is the fallback,
 * tried whenever the first one is not configured or does not answer.
 *
 * Both are pinned by exact id rather than an alias. An alias that silently
 * moves to a new model version would change how a photo of a sign-up sheet is
 * read, with nobody noticing until a draft came back wrong.
 */
const MODELS = [
  { id: 'claude-haiku-5-5', provider: 'anthropic' as const, label: 'Claude Haiku 5.5' },
  { id: 'gpt-6-luna', provider: 'openai' as const, label: 'GPT-6 Luna' },
]

/** Which models this environment actually has a key for. */
export function configuredModels(): { id: string; label: string }[] {
  return MODELS.filter((m) =>
    m.provider === 'anthropic' ? !!process.env.ANTHROPIC_API_KEY : !!process.env.OPENAI_API_KEY,
  ).map((m) => ({ id: m.id, label: m.label }))
}

/**
 * Build the provider lazily, per request.
 *
 * Built per request rather than once at module scope. Not because the
 * environment is unavailable there — it is: workerd populates `process.env`
 * from vars and secrets before evaluation
 * (`nodejs_compat_populate_process_env`, see wrangler.jsonc), which is how
 * `src/lib/auth.ts` reads BETTER_AUTH_SECRET at module scope and works in
 * production. It is the *clock* that is missing before the first I/O, not the
 * environment (README §21).
 *
 * The reason is narrower: a key rotated with `wrangler secret put` takes
 * effect on the next request rather than whenever the isolate happens to be
 * recycled, and nothing is constructed for a provider this request will not
 * use. Constructing a provider is cheap, so there is nothing to save by
 * hoisting it.
 */
function modelFor(spec: (typeof MODELS)[number]) {
  if (spec.provider === 'anthropic') {
    const apiKey = process.env.ANTHROPIC_API_KEY
    if (!apiKey) return null
    return createAnthropic({ apiKey })(spec.id)
  }
  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) return null
  return createOpenAI({ apiKey })(spec.id)
}

/* ------------------------------------------------------------------ */
/* The prompt                                                         */
/* ------------------------------------------------------------------ */

/**
 * What the model is told.
 *
 * Written against the failure modes this input actually has, each of which
 * cost something real when the importer got it wrong:
 *
 *  - **Inventing.** A list of forty names with four phone numbers must come
 *    back as forty names and four phone numbers, not forty guesses. Every
 *    field is explicitly allowed to be null and the model is told that null
 *    is the right answer, repeatedly, because the default behaviour of an
 *    obliging model is to fill the form in.
 *  - **Dropping.** The other direction. A model that cannot read the bottom
 *    of a photo should say so in `notes`, not return the top half as if it
 *    were the whole thing. This codebase's characteristic failure is a
 *    confident, silent, partial answer.
 *  - **Tidying names.** Ghanaian names are not an English model's strong
 *    suit, and "correcting" Kwabena to Kwabena is fine but correcting Yaa to
 *    Yaw is a different person. Names come back verbatim.
 *  - **Non-people.** Group chats contain "Good morning all", "+5 from
 *    Tema", a pastor's name in the header and a forwarded flyer. None of
 *    those are members.
 */
const SYSTEM_PROMPT = `You read rough lists of people and turn them into structured records for a church membership roll in Ghana.

The input is whatever somebody pasted or photographed: a WhatsApp message, a thread of messages, a forwarded SMS, a photo of a handwritten sign-up sheet, a scanned form, a PDF. It is messy. That is expected.

YOUR ONE JOB IS TO READ, NOT TO IMPROVE.

Rules, in order of importance:

1. NEVER INVENT. If a field is not in the source, it is null. A list of names with no phone numbers must come back as names with null phones. Do not guess gender from a name — Ghanaian names do not map to gender reliably and a wrong guess is stored as fact. Do not guess a birth year from an age bracket. Do not expand an abbreviation you are not sure of. Null is always a correct answer; a plausible invention never is.

2. NEVER SILENTLY DROP. If part of the input is unreadable — a photo is cut off, handwriting is illegible, a column is cropped, the text runs out mid-list — add a plain-English line to "notes" saying exactly what you could not read. Returning 12 people from a list of 20 without saying so is the worst thing you can do here. If you can see there are more entries than you could read, say how many you think are missing.

3. NAMES VERBATIM. Copy the name exactly as written, including spelling, capitalisation and word order. Do not reorder "Yeboah Solomon" into "Solomon Yeboah". Do not expand initials. Do not strip titles like "Ps", "Bro", "Sis", "Dr" — leave them in; they are handled later. Do not correct spelling, even when you are confident: the roll is matched on spelling and a helpful correction creates a duplicate.

4. ONLY PEOPLE WHO ARE BEING LISTED AS MEMBERS. Skip greetings, chatter, the sender of the message, names mentioned in passing ("tell Kofi"), counts without names ("+5 from Tema" — mention that in notes instead), and anything that is clearly not a person being registered. If you are unsure whether someone counts, include them and say why you were unsure in notes.

5. SOURCE TEXT. For every person, "sourceText" must be the exact fragment of the input you read them from, copied verbatim and kept short. This is what a human checks you against. If you cannot point at a fragment, you are inventing the person.

Fields:
- name: required, verbatim as above.
- phone: the digits as written, including any leading 0 or +233 and any second number. Do not reformat, do not strip, do not validate — that is done later. Null if absent.
- gender: only when the source states it (a column header, "M"/"F", "Mr"/"Mrs", "brother"/"sister"). Never from the name alone.
- birthDay / birthMonth / birthYear: as three numbers; birthMonth is 1-12. A birthday given as "14 March" is day 14, month 3, year null — that is normal and complete. Never fabricate a year.
- maritalStatus: only when stated.
- email: only when an actual address appears.
- residentialAddress: where they live, if given. Not a landmark mentioned in chat.
- note: anything else said about this specific person that does not fit a field — "wants to join the choir", "Mensah's wife", "first time", "needs transport". Keep it brief and factual, in the source's own words where possible. This is valuable; do not discard it.

Return every person you can read, in the order they appear in the source.`

/* ------------------------------------------------------------------ */
/* Calling the model                                                  */
/* ------------------------------------------------------------------ */

/**
 * A provider failure, said precisely enough to act on.
 *
 * The status and the URL are both included, and the URL is the reason this
 * function exists. Building this feature, every Anthropic call failed with a
 * bare "Not Found" while the key was valid and the model existed — because
 * the environment had `ANTHROPIC_BASE_URL` set to a local proxy, which the
 * provider picks up silently, so the requests were never going to Anthropic
 * at all. A 404 with no endpoint in it sent the investigation to the key and
 * the model id, which were both fine.
 *
 * Same lesson as the SimplySend adapter, which reported a missing auth header
 * as an invalid API key: name the endpoint and quote the provider, because
 * "unauthorised" and "you are talking to the wrong server" need completely
 * different responses from whoever reads this.
 */
function describeProviderError(error: unknown): string {
  if (error && typeof error === 'object') {
    const e = error as { message?: string; statusCode?: number; url?: string }
    const bits = [e.message ?? String(error)]
    if (e.statusCode) bits.push(`HTTP ${e.statusCode}`)
    if (e.url) bits.push(`at ${e.url}`)
    return bits.join(' — ')
  }
  return String(error)
}

export type IngestInput = {
  text: string | null
  files: { filename: string; mediaType: string; data: Uint8Array }[]
}

export type ExtractionResult = {
  people: ExtractedPerson[]
  notes: string[]
  /** Which model answered, for the provenance column. */
  model: string
  /** Models that were tried and failed, for the error message if all do. */
  attempts: { model: string; error: string }[]
}

/**
 * Ask a model to read the input, falling back to the next one.
 *
 * Every failure is tried on the other model, including a schema-validation
 * failure, because "the model answered with something that is not the shape
 * we asked for" is exactly the case where a second opinion is worth having.
 * What is NOT retried is an empty input — that is our bug, not the model's.
 */
export async function extractPeople(input: IngestInput): Promise<ExtractionResult> {
  if (!input.text && input.files.length === 0) {
    throw new Error('There is nothing to read — paste a list or attach a file.')
  }

  const content: Array<
    | { type: 'text'; text: string }
    | { type: 'file'; data: Uint8Array; mediaType: string; filename: string }
  > = []

  if (input.text) {
    content.push({ type: 'text', text: `Here is the list:\n\n${input.text}` })
  }
  for (const file of input.files) {
    content.push({
      type: 'file',
      data: file.data,
      mediaType: file.mediaType,
      filename: file.filename,
    })
  }
  if (input.files.length > 0) {
    content.push({
      type: 'text',
      text: 'Read the attached file(s) as well. If any of it is unreadable, say so in notes.',
    })
  }

  const attempts: { model: string; error: string }[] = []

  for (const spec of MODELS) {
    const model = modelFor(spec)
    if (!model) {
      attempts.push({ model: spec.label, error: 'no API key configured' })
      continue
    }

    try {
      const { output } = await generateText({
        model,
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content }],
        output: Output.object({ schema: extractionSchema }),
        /*
         * Generous, because the output is one object per person and a photo
         * of a sign-up sheet can hold fifty. Too low a cap truncates the JSON
         * and the whole read fails validation at the last row.
         */
        maxOutputTokens: 16_000,
        /*
         * Reading, not reasoning. This is transcription with a schema, and
         * thinking about it buys nothing while costing tokens and seconds in
         * front of somebody waiting at a dialog.
         *
         * Set per provider because they disagree about how to say it, and
         * saying it the wrong way is not an error — `temperature` on a
         * reasoning model comes back as a *warning* and is ignored, so the
         * setting looks applied and is not.
         */
        ...(spec.provider === 'anthropic'
          ? { providerOptions: { anthropic: { thinking: { type: 'disabled' as const } } } }
          : { providerOptions: { openai: { reasoningEffort: 'none' } } }),
      })

      return {
        people: output.people,
        notes: output.notes,
        model: spec.label,
        attempts,
      }
    } catch (error) {
      attempts.push({ model: spec.label, error: describeProviderError(error) })
    }
  }

  /*
   * Said with the provider's own words, not a generic "AI unavailable".
   * A missing key and a rate limit need completely different responses from
   * whoever is reading this, and hiding which one happened sends them looking
   * in the wrong place — the same mistake the SimplySend adapter made.
   */
  throw new Error(
    `No model could read that list. ${attempts
      .map((a) => `${a.model}: ${a.error}`)
      .join(' | ')}`.slice(0, 1000),
  )
}

/* ------------------------------------------------------------------ */
/* Working out what the reading means                                 */
/* ------------------------------------------------------------------ */

/** The roster, reduced to what duplicate scoring needs. */
type RosterRow = {
  id: string
  displayName: string
  phoneE164: string | null
  gender: string | null
  birthMonth: number | null
  residentialAddress: string | null
  cellName: string | null
}

export async function loadRoster(): Promise<RosterRow[]> {
  return db
    .select({
      id: members.id,
      displayName: members.displayName,
      phoneE164: members.phoneE164,
      gender: members.gender,
      birthMonth: members.birthMonth,
      residentialAddress: members.residentialAddress,
      cellName: groups.name,
    })
    .from(members)
    .leftJoin(groups, eq(groups.id, members.primaryCellId))
    .where(isNull(members.mergedIntoId))
}

/** How many roster matches a single row offers before it is just noise. */
const MAX_MATCHES_PER_ROW = 3

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/**
 * Turn what the model said into reviewable rows.
 *
 * Pure apart from the roster it is handed, so the check suite can drive it
 * with fixtures and no database. This is where every judgement that matters
 * is made, and none of them are the model's.
 *
 * `previous` carries the reviewer's decisions across a re-analysis: editing
 * one row's phone number must not silently un-drop the four rows they
 * dropped a minute ago.
 */
export function analyseRows(
  people: ExtractedPerson[],
  roster: RosterRow[],
  options: {
    canSeePhones: boolean
    previous?: DraftRow[]
    /**
     * Compare every row against the whole roster.
     *
     * Off for a large spreadsheet, and not as an optimisation to revisit:
     * it is 1,000 rows times 1,000 members, which is a million comparisons
     * inside one request. Those imports get their duplicates the way they
     * always have — queued into `merge_candidates` after the insert, by
     * `findDuplicatePairs`, which blocks the comparison properly.
     */
    matchRoster?: boolean
    /** Stage per row, where a spreadsheet column supplied one. */
    stages?: (MembershipStage | null)[]
  },
): DraftRow[] {
  const matchRoster = options.matchRoster !== false
  const rows: DraftRow[] = people.map((person, index) => {
    const flags: RowFlag[] = []

    /*
     * Phone. An empty field is not a problem — 44 of the imported roster
     * genuinely have no number — but something unreadable in it is, because
     * a number we cannot text looks exactly like a number we can.
     */
    let phoneE164: string | null = null
    if (person.phone && person.phone.trim()) {
      const parsed = parsePhone(person.phone)
      if (!parsed.ok) {
        flags.push('phone-unparseable')
      } else {
        phoneE164 = parsed.e164
        if (parsed.suspicious) flags.push('phone-suspicious')
      }
    } else {
      flags.push('no-phone')
    }

    if (parseFullName(person.name).ambiguous) flags.push('name-unclear')

    /*
     * Birthday. Mirrors `normaliseBirthday` in `members.ts` exactly — a day
     * with no month cannot be stored or greeted, and 31 February is a
     * birthday that never arrives. Flagged rather than corrected: guessing
     * which month was meant is not something a draft should do quietly.
     */
    if (person.birthMonth === null && person.birthDay !== null) {
      flags.push('birthday-invalid')
    } else if (person.birthMonth !== null && person.birthDay !== null) {
      const daysInMonth = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
        person.birthMonth - 1
      ] as number
      if (person.birthDay > daysInMonth) flags.push('birthday-invalid')
    }

    if (person.email && person.email.trim() && !EMAIL_SHAPE.test(person.email.trim())) {
      flags.push('email-invalid')
    }

    /*
     * Who on the roll might this be?
     *
     * `scoreRegistrationMatch`, not the importer's `scoreMemberPair`, and the
     * choice matters. This is the registration-desk situation to the letter:
     * a thin record (usually a bare name), in front of somebody who can still
     * walk away from creating the duplicate. The importer's scorer is tuned
     * for two complete records and would stay quiet about precisely the
     * near-miss spellings a model reading handwriting produces.
     */
    const typed = { displayName: person.name, phoneE164, gender: person.gender }
    const matches: DraftMatch[] = !matchRoster
      ? []
      : roster
          .map((row) => ({ row, ...scoreRegistrationMatch(typed, row) }))
          .filter((m) => m.score >= SUGGEST_MATCH_THRESHOLD)
          .toSorted(
            (a, b) => b.score - a.score || a.row.displayName.localeCompare(b.row.displayName),
          )
          .slice(0, MAX_MATCHES_PER_ROW)
          .map(({ row, score, reasons }) => ({
            memberId: row.id,
            displayName: row.displayName,
            /* Redacted here, not in the component, like `findSimilarMembers`. */
            phoneDisplay:
              options.canSeePhones && row.phoneE164 ? formatPhoneForDisplay(row.phoneE164) : null,
            cellName: row.cellName,
            score,
            reasons,
          }))

    if (matches.length > 0) flags.push('possible-duplicate')

    /*
     * Keep the row's identity stable across re-analysis so the dialog does
     * not lose the reviewer's place, and carry their decisions forward.
     *
     * Aligned by position, which holds because re-analysis only ever edits a
     * row in place: dropping a row sets a flag on it rather than removing
     * it, so the array never changes length or order between saves.
     */
    const carried = options.previous?.[index]

    return {
      id: carried?.id ?? crypto.randomUUID(),
      person,
      flags,
      matches,
      dropped: carried?.dropped ?? false,
      keepDespiteMatch: carried?.keepDespiteMatch ?? false,
      phoneE164,
      /*
       * A sheet that states the stage wins over the default; a reviewer's
       * change wins over both.
       */
      stage: carried?.stage ?? options.stages?.[index] ?? 'first_timer',
      present: carried?.present ?? false,
    }
  })

  /*
   * And who in this same batch might be each other?
   *
   * Done after the roster pass because it is a different question with a
   * different remedy: a roster duplicate is "do not add this person again",
   * a batch duplicate is "you pasted the same person twice". Both are shown;
   * neither blocks.
   */
  if (!matchRoster) return rows

  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i] as DraftRow
      const b = rows[j] as DraftRow
      const { score } = scoreRegistrationMatch(
        { displayName: a.person.name, phoneE164: a.phoneE164, gender: a.person.gender },
        {
          id: b.id,
          displayName: b.person.name,
          phoneE164: b.phoneE164,
          gender: b.person.gender,
          birthMonth: b.person.birthMonth,
          residentialAddress: b.person.residentialAddress,
        },
      )
      if (score >= SUGGEST_MATCH_THRESHOLD) {
        if (!a.flags.includes('duplicate-in-batch')) a.flags.push('duplicate-in-batch')
        if (!b.flags.includes('duplicate-in-batch')) b.flags.push('duplicate-in-batch')
      }
    }
  }

  return rows
}
