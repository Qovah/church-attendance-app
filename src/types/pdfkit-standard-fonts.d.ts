/**
 * Types for pdfkit's `standard-fonts/*` subpath exports.
 *
 * These modules exist in pdfkit 0.20 (see its `exports` map) but nothing
 * declares them. We import them because a Cloudflare Worker has no filesystem
 * for pdfkit to load base-14 metrics from; see src/lib/server/pdf.ts.
 *
 * The value is deliberately `unknown`. It is pdfkit's internal AFM
 * representation — glyph widths, kerning pairs, bounding boxes — and we never
 * read a field of it, only hand it straight back to `registerStdFonts`.
 * Describing it in detail would be inventing a contract we cannot enforce, and
 * `unknown` stops anyone accidentally relying on a shape we guessed.
 */
declare module 'pdfkit/standard-fonts/Helvetica' {
  const metrics: unknown
  export default metrics
}

declare module 'pdfkit/standard-fonts/HelveticaBold' {
  const metrics: unknown
  export default metrics
}

declare module 'pdfkit/standard-fonts/HelveticaOblique' {
  const metrics: unknown
  export default metrics
}

declare module 'pdfkit/standard-fonts/HelveticaBoldOblique' {
  const metrics: unknown
  export default metrics
}
