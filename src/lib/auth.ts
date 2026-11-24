import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { admin as adminPlugin } from 'better-auth/plugins/admin'
import { phoneNumber } from 'better-auth/plugins/phone-number'
import { tanstackStartCookies } from 'better-auth/tanstack-start'
import { eq } from 'drizzle-orm'
import { db } from '@/db'
import * as schema from '@/db/schema'
import { user as userTable } from '@/db/schema'
import { toE164 } from '@/lib/phone'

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

/**
 * Whether to switch sign-in rate limiting off. Local development ONLY.
 *
 * ## Why this exists
 *
 * Better Auth applies a built-in special rule to `/sign-in*`, `/sign-up*`,
 * `/change-password` and `/change-email` of **3 requests per 10 seconds**,
 * and it overrides the `window`/`max` configured below — those apply to
 * everything else. The check suites each sign in two or three times, so
 * running two of them back to back reliably answers 429, and the failures
 * read exactly like authorisation bugs ("sign-in failed: 429"). That cost
 * real debugging time twice.
 *
 * It bites harder locally than the numbers suggest. Rate limit buckets are
 * keyed by client IP, taken from `cf-connecting-ip` (see `advanced` below).
 * There is no such header on localhost, so Better Auth falls back to a
 * **single shared bucket for the whole server** — every harness, every
 * browser tab and every developer on that server draw down the same three.
 *
 * ## Why it cannot be switched on by accident in production
 *
 * The flag alone is not enough: `BETTER_AUTH_URL` must also point at
 * localhost. That second condition is what makes this safe to have in the
 * codebase at all, and it excludes every deployed environment by
 * construction rather than by trust —
 *
 *   - production    `https://ghlc-attendance.qovah.workers.dev`  → refused
 *   - staging       `https://ghlc-attendance-staging…`           → refused
 *   - previews      `""` (origin inferred per request)           → refused
 *
 * So setting `AUTH_DISABLE_RATE_LIMIT=true` as a Worker secret on any
 * deployed environment does nothing except log an error saying it was
 * ignored. Turning brute-force protection off on an app holding ~1,000
 * people's phone numbers should not be one typo away, and this is an app
 * whose users sign in with a phone number and a password.
 *
 * Read at module scope, which is safe for `process.env` here — Workers
 * populate it from vars and secrets before evaluation
 * (`nodejs_compat_populate_process_env`, see wrangler.jsonc). It is the
 * *clock* that is not available at module scope on workerd, not the
 * environment (README §21).
 */
export function mayDisableRateLimit(
  flag: string | undefined,
  baseUrl: string | undefined,
): boolean {
  if (flag !== 'true') return false
  /*
   * Anchored, and the port is the only thing allowed between the host and
   * the end or a slash. Without the anchors `https://localhost.evil.com` and
   * `https://evil.com/localhost` would both pass.
   */
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(baseUrl ?? '')
}

function rateLimitDisabled(): boolean {
  if (process.env.AUTH_DISABLE_RATE_LIMIT !== 'true') return false

  const url = process.env.BETTER_AUTH_URL ?? ''
  const isLocal = mayDisableRateLimit('true', url)

  if (!isLocal) {
    console.error(
      `AUTH_DISABLE_RATE_LIMIT=true was IGNORED: BETTER_AUTH_URL is "${url}", which is not localhost. ` +
        'Sign-in rate limiting stays ON. This flag is for local development only.',
    )
    return false
  }

  console.warn('AUTH_DISABLE_RATE_LIMIT=true — sign-in rate limiting is OFF for this local server.')
  return true
}

const rateLimitEnabled = !rateLimitDisabled()

export const auth = betterAuth({
  secret,
  /*
   * `||`, not `??`: an empty string must fall through too. Cloudflare preview
   * deployments get a generated hostname that cannot be known at build time,
   * so wrangler.jsonc sets BETTER_AUTH_URL to "" there and Better Auth infers
   * the origin from the request instead. With `??` the empty string would win
   * and every preview sign-in would fail against a baseURL of "".
   *
   * Inference is only acceptable because it is scoped to previews: the origin
   * comes from the Host header, which a caller controls. Production and local
   * dev both set the variable explicitly, and production must keep doing so —
   * it is what pins the cookie domain and the callback URLs.
   */
  baseURL: process.env.BETTER_AUTH_URL || undefined,

  database: drizzleAdapter(db, {
    provider: 'pg',
    schema,
  }),

  trustedOrigins: ['http://localhost:3000', 'http://localhost:3001'],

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
   * The only way in. Sign-up stays disabled: accounts are created by an
   * administrator, never self-served.
   *
   * `minPasswordLength` is enforced by Better Auth on every path that sets a
   * password, including the admin reset, so a hurried administrator cannot
   * provision an account with "1234" to be fixed later.
   */
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 10,
  },

  /**
   * `mustChangePassword` is ours, not Better Auth's, and it must be declared
   * here or it is silently stripped from the session user — the column keeps
   * its value in the database, `fetchSession` reports `false`, and the forced
   * password change never fires. It fails open and quietly, which is the worst
   * way for this particular flag to fail.
   *
   * `input: false` stops it being settable through any user-facing update
   * endpoint: only our own server functions may raise or clear it.
   */
  user: {
    additionalFields: {
      mustChangePassword: {
        type: 'boolean',
        required: false,
        defaultValue: false,
        input: false,
      },
    },
  },

  session: {
    // Sunday mornings shouldn't involve logging in again.
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
  },

  /*
   * NOTE: `window`/`max` here do NOT govern sign-in. Better Auth applies a
   * built-in rule of 3 per 10s to `/sign-in*`, `/sign-up*`,
   * `/change-password` and `/change-email` that takes precedence; these
   * numbers cover every other endpoint. See `rateLimitDisabled` above.
   */
  rateLimit: {
    enabled: rateLimitEnabled,
    window: 60,
    max: 20,
  },

  advanced: {
    // Local previews on different localhost ports otherwise share Better Auth cookies.
    ...(process.env.BETTER_AUTH_COOKIE_PREFIX
      ? { cookiePrefix: process.env.BETTER_AUTH_COOKIE_PREFIX }
      : {}),
    /*
     * Where the caller's IP comes from behind Cloudflare.
     *
     * Without this the Worker warns "Rate limiting could not determine a
     * client IP and is falling back to a single shared per-path bucket" — i.e.
     * the 20-per-minute limit above becomes global rather than per-person. One
     * leader mistyping their password on a Sunday morning would then lock out
     * every other leader trying to sign in, which is precisely when the app is
     * under load.
     *
     * `cf-connecting-ip` is set by Cloudflare itself and cannot be spoofed by
     * the client: the edge overwrites any inbound copy. Do not add
     * `x-forwarded-for` alongside it — that one IS caller-supplied, so anyone
     * could evade the limit by varying it.
     */
    ipAddress: {
      ipAddressHeaders: ['cf-connecting-ip'],
    },
  },

  plugins: [
    /*
     * Kept ONLY so a phone number can be used as a sign-in identifier
     * (`POST /sign-in/phone-number`, phone + password). All of this plugin's
     * one-time-code machinery is deliberately disabled below.
     */
    phoneNumber({
      /*
       * MUST stay false. When true, signing in with an unverified number does
       * not simply fail — the route generates an OTP and calls `sendOTP`
       * before rejecting, which would quietly spend an SMS credit on every
       * attempt. Numbers are vouched for by the administrator who types them
       * in, and `phoneNumberVerified` is set at creation.
       */
      requireVerification: false,

      /**
       * Gate sign-in on an existing, active account.
       *
       * Runs before the password is even checked, so a deactivated leader is
       * refused regardless of whether they still remember their password —
       * `banned` stays the single source of truth for deactivation rather
       * than something only the session layer enforces.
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
        return Boolean(account) && !account?.banned
      },

      /**
       * NOTE: `signUpOnVerification` is deliberately NOT configured.
       *
       * With it, anyone who can receive an SMS could create themselves an
       * account by verifying a code. Accounts here are provisioned by an
       * administrator. Do not add it without also adding an invitation
       * mechanism.
       */

      /**
       * OTP sign-in was removed in favour of passwords, but this plugin still
       * exposes `/phone-number/send-otp` and the password-reset routes
       * publicly. Throwing here makes those endpoints inert rather than
       * leaving a second, unmonitored way into the app that nobody tests and
       * that spends SMS credits when poked.
       *
       * Password resets are performed by an administrator (see
       * `resetUserPassword` in src/lib/server/users.ts).
       */
      sendOTP: async () => {
        throw new Error(
          'One-time-code sign-in is disabled. Ask an administrator to reset your password.',
        )
      },
    }),

    adminPlugin({
      /*
       * Better Auth's own admin endpoints gate on this. We do not call them —
       * user management is our own server functions, authorised against the
       * `roles` tables — so this is belt-and-braces for a surface we do not
       * use rather than the app's authorisation model.
       */
      adminRoles: ['admin'],
      defaultRole: 'group_leader',
    }),

    // Must remain LAST in the plugins array.
    tanstackStartCookies(),
  ],
})

export type Auth = typeof auth
