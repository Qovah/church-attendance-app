/**
 * Password rules shared by the forms and the server functions.
 *
 * Client-safe by necessity: the user screens show and validate against the
 * minimum length, and a plain export inside `src/lib/server/users.ts` would
 * stop that module being stubbed and ship the schema to the browser
 * (CLAUDE.md §1).
 */

/**
 * The minimum a password may be, mirrored from `emailAndPassword` in auth.ts.
 *
 * Duplicated deliberately so the server function rejects a short password with
 * a sentence a human can act on, rather than letting Better Auth throw its own
 * generic error from two layers down.
 */
export const MIN_PASSWORD_LENGTH = 10

/**
 * A first password nobody chose and nobody needs to remember.
 *
 * Read aloud or texted, then replaced on first sign-in, so it is built to
 * survive being spoken: no characters that sound or look alike (0/O, 1/l/I)
 * and grouped in fours. `crypto.getRandomValues`, not `Math.random`, because
 * this is a credential even if it only works once.
 *
 * Client-safe and used by the "Generate" button, which is the point: an
 * administrator inventing a password on the spot picks a worse one, and
 * reuses it across people.
 */
export function generateTemporaryPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  const bytes = new Uint32Array(12)
  crypto.getRandomValues(bytes)
  const chars = [...bytes].map((n) => alphabet[n % alphabet.length])
  return `${chars.slice(0, 4).join('')}-${chars.slice(4, 8).join('')}-${chars.slice(8, 12).join('')}`
}
