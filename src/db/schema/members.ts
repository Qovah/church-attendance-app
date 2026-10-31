import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import {
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core'
import { user } from './auth'
import {
  educationLevelEnum,
  employmentStatusEnum,
  genderEnum,
  maritalStatusEnum,
  memberSourceEnum,
  memberStatusEnum,
  membershipStageEnum,
} from './enums'
/*
 * The other half of the mutual foreign key described in ./groups.ts: a member
 * points at their primary cell, a cell points at the member who leads it.
 * Lazy on both sides via drizzle's `AnyPgColumn` thunk, so inert at runtime.
 */
// oxlint-disable-next-line import/no-cycle
import { groups } from './groups'

/**
 * A family or anyone else sharing a handset.
 *
 * This exists because the source spreadsheet had 82 phone numbers shared
 * across multiple rows, 69 of them belonging to different names. Without
 * households, a bulk SMS hits one phone four times.
 */
export const households = pgTable(
  'households',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: text('name').notNull(),
    primaryPhoneE164: text('primary_phone_e164'),
    address: text('address'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('households_phone_idx').on(t.primaryPhoneE164)],
)

export const members = pgTable(
  'members',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /** Exactly as written on the form. Never overwritten by name parsing. */
    displayName: text('display_name').notNull(),

    /**
     * Split from displayName at import for SimplySend's {firstname}/{lastname}
     * template variables. Best-effort and human-reviewable: the source data has
     * titles baked into names ("Ps Daniel Kwesi Konde Zah") and reversed name
     * order ("Yeboah Solomon" vs "Solomon Yeboah").
     */
    givenName: text('given_name'),
    familyName: text('family_name'),

    /** Nullable from day one; the UI falls back to coloured initials. */
    photoUrl: text('photo_url'),

    gender: genderEnum('gender'),

    /**
     * A birthday is a day and a month. The year is a separate, optional fact.
     *
     * Three integers rather than a `date`, because a date cannot express the
     * common case: people will give the day they were born on and decline the
     * year, and a record of "14 March, year not given" has to be storable. It
     * is also what every consumer actually wants — the birthday job, the
     * monthly report and the segment builder all ask month-and-day questions
     * and none of them has ever needed a year.
     *
     * Both `birthDay` and `birthMonth` are present or both are absent; the
     * server enforces that. `birthYear` is only meaningful alongside them.
     */
    birthMonth: integer('birth_month'),
    birthDay: integer('birth_day'),
    birthYear: integer('birth_year'),
    /**
     * Superseded by the three columns above, which the migration backfilled
     * from it. Still here only so a deploy that lands before the migration
     * does not read a dropped column; nothing writes it. Drop it once prod
     * has been on the new columns for a release.
     */
    birthDate: date('birth_date'),

    maritalStatus: maritalStatusEnum('marital_status'),

    /**
     * Employment and education.
     *
     * The free-text fields are branch-specific: a job title
     * and industry are asked of the employed, a business description of the
     * self-employed, and skills of the unemployed. They are kept as separate
     * columns rather than one "occupation" blob because they answer different
     * questions — "who works in healthcare" and "who can do plumbing" are
     * both things a church gets asked, and one merged field answers neither.
     *
     * Free text, not enums: industries and trades ("construction, car
     * repairs, sewing, fashion, civil engineering, banking") are not a list
     * anybody could finish, and a wrong-but-tidy dropdown would lose the
     * detail that makes the answer useful.
     */
    employmentStatus: employmentStatusEnum('employment_status'),
    educationLevel: educationLevelEnum('education_level'),
    /** Employed: their role, and the industry they work in. */
    jobTitle: text('job_title'),
    industry: text('industry'),
    /** Self-employed: the business or service they run. */
    businessType: text('business_type'),
    /** Unemployed: what they can do, and would like to work with. */
    skills: text('skills'),
    /**
     * Other: the status in their own words. "Other" on its own records that
     * none of the five fit and nothing more, which is the same as not asking.
     */
    otherStatus: text('other_status'),

    /**
     * The age bracket as reported at signup, stored verbatim (e.g. '13 to 19').
     * Never compute age from this: the brackets overlap across form versions
     * ('16 to 21' alongside '13 to 19') and a bracket rots as someone ages.
     */
    ageGroupReported: text('age_group_reported'),
    ageGroupReportedAt: date('age_group_reported_at'),

    /** Canonical E.164. Nullable — 44 source rows had no phone at all. */
    phoneE164: text('phone_e164'),
    /** The original string, kept so a bad normalisation is always recoverable. */
    phoneRaw: text('phone_raw'),
    whatsappE164: text('whatsapp_e164'),

    /**
     * Email address. Nullable, and empty for the entire imported roster: the
     * old registration form never asked, so this starts at 0 of ~910.
     *
     * Not unique on purpose. Families share an address, and a uniqueness error
     * on a spouse's email would block saving a member record for a reason that
     * has nothing to do with the person being added. Where it has to be unique
     * — as the email on a login — that constraint lives on `user.email`, which
     * is where it belongs.
     */
    email: text('email'),

    residentialAddress: text('residential_address'),
    /** GhanaPost digital address. Only ~7% of source rows had one. */
    digitalAddress: text('digital_address'),

    householdId: uuid('household_id').references(() => households.id, { onDelete: 'set null' }),

    /** The one cell whose leader marks this member present. See ARCHITECTURE.md §4.3. */
    primaryCellId: uuid('primary_cell_id').references(() => groups.id, { onDelete: 'set null' }),

    membershipStage: membershipStageEnum('membership_stage').notNull().default('first_timer'),
    status: memberStatusEnum('status').notNull().default('active'),

    /** Free text, as collected. Only ~6% filled, so not a foreign key. */
    invitedByText: text('invited_by_text'),

    /**
     * Low-fill form answers: employment status, education level, field of
     * study, job title, industry, services offered, skills. Between 1% and 34%
     * filled, so not worth first-class columns. Queryable via GIN if needed.
     */
    profileExtra: jsonb('profile_extra').$type<Record<string, string>>().notNull().default({}),

    /** Set when this member is also a staff user who can log in. */
    userId: text('user_id')
      .references(() => user.id, { onDelete: 'set null' })
      .unique(),

    joinedAt: date('joined_at'),
    source: memberSourceEnum('source').notNull().default('app'),
    notes: text('notes'),

    /**
     * Tombstone for a merged duplicate: points at the record that survived.
     *
     * Merging never deletes. A soft merge keeps the original row (and its
     * import provenance) so the decision is reversible from `audit_log`, and
     * so a three-way duplicate doesn't lose its remaining pair. Every roster
     * query must filter `mergedIntoId IS NULL`.
     */
    mergedIntoId: uuid('merged_into_id').references((): AnyPgColumn => members.id, {
      onDelete: 'set null',
    }),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Not unique: 69 source rows legitimately share a handset within a family.
    index('members_phone_idx').on(t.phoneE164),
    index('members_status_idx').on(t.status),
    index('members_primary_cell_idx').on(t.primaryCellId),
    index('members_birth_month_idx').on(t.birthMonth),
    index('members_stage_idx').on(t.membershipStage),
    index('members_household_idx').on(t.householdId),
    index('members_merged_into_idx').on(t.mergedIntoId),
    uniqueIndex('members_user_unique').on(t.userId),
  ],
)

export type Member = typeof members.$inferSelect
export type NewMember = typeof members.$inferInsert
export type Household = typeof households.$inferSelect
