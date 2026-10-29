import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin as adminPlugin } from 'better-auth/plugins/admin'
import { phoneNumber } from 'better-auth/plugins/phone-number'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { eq, inArray } from 'drizzle-orm'
import { db } from '@/db'
import * as schema from '@/db/schema'
import { user as userTable, verification as verificationTable } from '@/db/schema'
import { getSmsProvider } from '@/lib/sms'
import { formatPhoneForDisplay, toE164 } from '@/lib/phone'

const secret = process.env.BETTER_AUTH_SECRET

if (!secret) {
  throw new Error('BETTER_AUTH_SECRET is not set. Generate one with `openssl rand -base64 32`.')
}

/**
 * Synthesised, non-routable email for phone-only accounts.
 *
 * Better Auth requires every user to have an email, but most of our users have
 * none — the source spreadsheet has no email column at all. `.invalid` is
 * reserved by RFC 2606 precisely so it can never resolve, which makes an
 * accidental send impossible rather than merely unlikely.
 */
export function syntheticEmailForPhone(phoneE164: string): string {
  return `${phoneE164.replace(/^\+/, '')}@ghlc.invalid`
}

export function isSyntheticEmail(email: string): boolean {
  return email.endsWith('@ghlc.invalid')
}

export const auth = betterAuth({
  secret,
  baseURL: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',

  database: drizzleAdapter(db, {
    provider: 'pg',
    schema,
  }),

  /**
   * NOTE: `advanced.database.joins` is deliberately left OFF.
   *
   * It is the recommended optimisation since 1.5 (fewer round trips on session
   * reads), but with this hand-written Drizzle schema it throws
   * `Cannot read properties of undefined (reading 'referencedTable')` on every
   * session read — the adapter's join builder cannot resolve our inline
   * `.references()` foreign keys and appears to want generated `relations()`
   * declarations instead.
   *
   * Session reads work correctly without it. Revisit by declaring Drizzle
   * relations for user/session/account, and only then measure whether the
   * latency win is worth it at our scale (a few dozen staff users).
   */

  /**
   * Available for admins and anyone who does have an email, but sign-up is
   * disabled: accounts are created by an administrator, never self-served.
   */
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 10,
  },

  session: {
    // Sunday mornings shouldn't involve logging in again.
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },

  rateLimit: {
    enabled: true,
    window: 60,
    max: 20,
  },

  plugins: [
    phoneNumber({
      otpLength: 6,
      expiresIn: 300,
      allowedAttempts: 3,
      requireVerification: true,

      /**
       * Gate OTP requests on an existing, active account.
       *
       * Without this, `send-otp` cheerfully issues a code for *any* number, so
       * the UI said "we texted you" to people who have no account, and the
       * subsequent `verify` died with an opaque 500 (`FAILED_TO_UPDATE_USER`,
       * thrown because there is no user to mark verified and
       * `signUpOnVerification` is deliberately off). It also meant anyone
       * could make us spend SMS credits on arbitrary numbers.
       *
       * This is the only hook that runs *before* the code is generated and
       * sent, which is why the two unrelated jobs below live together.
       *
       * It does tell a caller which numbers have accounts. That is a trade we
       * accept: this is internal staff software for a few dozen leaders, and
       * the alternative is a dead end that looks like a bug to the one person
       * it matters to — the leader who mistyped a digit on a Sunday morning.
       */
      phoneNumberValidator: async (input: string): Promise<boolean> => {
        const e164 = toE164(input)
        if (!e164) return false

        const account = await db.query.user.findFirst({
          where: eq(userTable.phoneNumber, e164),
          columns: { id: true, banned: true },
        })
        if (!account || account.banned) return false

        /**
         * Drop any code still outstanding for this number. Better Auth inserts
         * a new verification row per request without clearing the old one, so
         * "Resend code" otherwise leaves the previous code alive until it
         * expires. The newest row is the one that gets matched, so the stale
         * one is only litter — but it is litter that is a currently-valid
         * login code, and it accumulates a row per tap.
         */
        await db
          .delete(verificationTable)
          .where(inArray(verificationTable.identifier, [e164, input]))

        return true
      },

      /**
       * NOTE: `signUpOnVerification` is deliberately NOT configured.
       *
       * With it, anyone who can receive an SMS could create themselves an
       * account by verifying a code. This is staff software for a church —
       * accounts are provisioned by an administrator, and phone OTP only ever
       * signs in a user who already exists. Do not add it without also adding
       * an invitation mechanism.
       */

      sendOTP: async ({ phoneNumber: rawPhone, code }) => {
        const e164 = toE164(rawPhone) ?? rawPhone
        const result = await getSmsProvider().send({
          recipients: [{ phoneE164: e164 }],
          message: `Your GHLC attendance login code is ${code}. It expires in 5 minutes. Do not share it.`,
        })

        if (!result.ok) {
          // Surfaces as a failed login rather than a silent hang.
          throw new Error(
            `Could not send login code to ${formatPhoneForDisplay(e164)}: ${result.error}`,
          )
        }
      },
    }),

    adminPlugin({
      // Only this role may manage other users; see src/lib/permissions.ts.
      adminRoles: ['admin'],
      defaultRole: 'group_leader',
    }),

    // Must remain LAST in the plugins array.
    tanstackStartCookies(),
  ],
})

export type Auth = typeof auth
