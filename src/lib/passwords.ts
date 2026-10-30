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
