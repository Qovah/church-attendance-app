/**
 * Telling "this record is gone" apart from "this broke".
 *
 * They are different things to the person on the screen. A member who was
 * merged into a duplicate is a normal, expected outcome and the right response
 * is "open the surviving record". A failed query is a fault, and the right
 * response is "try again, then fetch someone technical". Rendering both as
 * "Something went wrong" trains people to ignore the message.
 *
 * Why match on the message, which is ordinarily a bad idea: a server function
 * is an RPC boundary. The error crosses it serialised, so the class is lost and
 * only `message` survives — `instanceof` cannot work here, and there is no
 * error code in the payload to key off. Matching the sentence the server
 * already writes is the available option.
 *
 * The fragility is real: reword those strings in src/lib/server/*.ts and a
 * genuine 404 silently becomes a generic error page. It fails in the safe
 * direction — a missing record shown as an error is wrong but harmless, the
 * reverse would hide a fault — and the phrases are matched loosely enough to
 * survive punctuation changes. Replace this with a structured error code on the
 * server when one of those modules is next touched for another reason.
 */

/** Phrases the server uses for a record that is legitimately not there. */
const GONE_PHRASES = ['no longer exists', 'was merged into another', 'does not exist']

export function isRecordGone(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  const normalised = message.toLowerCase()
  return GONE_PHRASES.some((phrase) => normalised.includes(phrase))
}
