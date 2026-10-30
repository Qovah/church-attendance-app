/**
 * PDF rendering. Server-only, and deliberately knows nothing about churches.
 *
 * Give it a title, some context lines and a table; it returns bytes. Every
 * report that needs printing goes through this one function, so page
 * furniture, fonts and the access policy are decided once.
 *
 * pdfmake 0.3 notes, verified against the installed package rather than
 * remembered — almost every recipe online is 0.2 and will not work:
 *
 *  - **Default import only.** `import { createPdf } from 'pdfmake'` type-checks
 *    and then throws at runtime, because the package is CommonJS and exports a
 *    singleton. This is the nastiest trap here: the compiler does not catch it.
 *  - **`PdfPrinter` no longer exists.** 0.2's `new PdfPrinter(fonts)` is now
 *    `setFonts()` on the singleton.
 *  - **There is no default font.** Rendering without registering one throws
 *    "Font 'Roboto' ... is not defined", and the layout engine falls back to
 *    Roboto whenever `defaultStyle.font` is unset.
 *  - **Everything returns a promise**; 0.2's callbacks are gone. `getStream()`
 *    may be consumed only once, but `getBuffer()` caches.
 *
 * Font choice: the standard PDF base-14 Helvetica, referenced by name with no
 * font files shipped. The app's screen font is Geist, so a printed report is
 * deliberately not pixel-identical to the screen — the alternative was
 * vendoring ~4 font binaries and taking on their licence for a cosmetic match
 * on a document that exists to be printed and ticked in biro.
 */
import fs from 'node:fs'
import path from 'node:path'
import pdfmake from 'pdfmake'
import type { Content, TDocumentDefinitions } from 'pdfmake/interfaces'
/*
 * pdfkit really does export this — pdfmake's own browser entry calls
 * `require('pdfkit').registerStdFonts(...)`. It is simply absent from the
 * typings, and because `pdfkit` already resolves to a typed module we cannot
 * add it by declaration merging. Scoped to this one import deliberately.
 */
// @ts-expect-error -- untyped export, see above
import { registerStdFonts } from 'pdfkit'
import Helvetica from 'pdfkit/standard-fonts/Helvetica'
import HelveticaBold from 'pdfkit/standard-fonts/HelveticaBold'
import HelveticaBoldOblique from 'pdfkit/standard-fonts/HelveticaBoldOblique'
import HelveticaOblique from 'pdfkit/standard-fonts/HelveticaOblique'

/*
 * Register the base-14 metrics explicitly, rather than letting pdfkit find
 * them.
 *
 * On Node, pdfkit loads these AFM metrics off its own disk the first time a
 * standard font is used. A Cloudflare Worker has no filesystem, so that lookup
 * never happens and every export dies with
 * `Standard font "Helvetica-Bold" is not registered. Call registerStdFonts()`.
 *
 * Importing the metrics as modules bundles them (a few KB each) instead, which
 * works in both runtimes. Only the four Helvetica faces are registered,
 * matching ALLOWED_FONT_NAMES below — Courier, Times, Symbol and ZapfDingbats
 * are never referenced and would be dead weight in the Worker bundle.
 *
 * Calling this on Node is harmless; registration is idempotent.
 */
registerStdFonts(Helvetica, HelveticaBold, HelveticaOblique, HelveticaBoldOblique)

/*
 * The access policies are a PROCESS-WIDE singleton, so they are set here at
 * module load rather than per request. Without them pdfmake will happily
 * fetch a remote URL or read an arbitrary local file referenced from a
 * document definition, and warns on every call that it is willing to.
 *
 * Nothing in this app's documents references either: the logo is inlined as a
 * data URI and the font is a built-in name, so both policies can be shut
 * completely. Base-14 font names are checked against the local policy too,
 * which is why Helvetica is allowed through explicitly.
 */
const ALLOWED_FONT_NAMES = new Set([
  'Helvetica',
  'Helvetica-Bold',
  'Helvetica-Oblique',
  'Helvetica-BoldOblique',
])

pdfmake.setUrlAccessPolicy(() => false)
pdfmake.setLocalAccessPolicy((target: string) => ALLOWED_FONT_NAMES.has(target))

pdfmake.setFonts({
  Helvetica: {
    normal: 'Helvetica',
    bold: 'Helvetica-Bold',
    italics: 'Helvetica-Oblique',
    bolditalics: 'Helvetica-BoldOblique',
  },
})

/** Read once; the file is ~37 KB and never changes at runtime. */
let logoDataUri: string | null = null
function logo(): string | null {
  if (logoDataUri !== null) return logoDataUri
  try {
    const file = path.join(process.cwd(), 'public', 'ghlc-logo-on-light.png')
    logoDataUri = `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`
    return logoDataUri
  } catch {
    /* A missing logo must never be the reason a report cannot be printed. */
    return null
  }
}

export type TableColumn = {
  header: string
  /** `'*'` shares leftover space; `'auto'` fits content. */
  width?: '*' | 'auto' | number
  align?: 'left' | 'right'
}

export type TableReportSpec = {
  title: string
  subtitle?: string
  /** Provenance lines printed under the title — what was measured, and how. */
  notes?: string[]
  columns: TableColumn[]
  rows: (string | number | null)[][]
  /** Shown in the footer beside the page numbers. */
  generatedBy?: string
  orientation?: 'portrait' | 'landscape'
  /** Printed instead of the table when there are no rows. */
  emptyMessage?: string
}

const INK = '#1a1a1a'
const MUTED = '#6b7280'
const RULE = '#e5e7eb'
/* The brand red, dark enough to stay legible when printed in greyscale. */
const BRAND = '#c00000'

export async function renderTablePdf(spec: TableReportSpec): Promise<Buffer> {
  const generatedAt = new Date().toLocaleString('en-GB', {
    dateStyle: 'full',
    timeStyle: 'short',
  })
  const logoUri = logo()

  const body: Content[] = [
    { text: spec.title, fontSize: 18, bold: true, color: INK, margin: [0, 0, 0, 2] },
  ]

  if (spec.subtitle) {
    body.push({ text: spec.subtitle, fontSize: 10, color: MUTED, margin: [0, 0, 0, 2] })
  }

  for (const note of spec.notes ?? []) {
    body.push({ text: note, fontSize: 8, color: MUTED, margin: [0, 0, 0, 1] })
  }

  body.push({
    canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1, lineColor: RULE }],
    margin: [0, 8, 0, 10],
  })

  if (spec.rows.length === 0) {
    body.push({
      text: spec.emptyMessage ?? 'Nothing to report.',
      fontSize: 10,
      italics: true,
      color: MUTED,
    })
  } else {
    body.push({
      table: {
        /*
         * The reason this app uses pdfmake at all: `headerRows: 1` reprints the
         * column headers at the top of every page. A 900-name list printed
         * without it is unreadable from page two onwards.
         */
        headerRows: 1,
        widths: spec.columns.map((c) => c.width ?? 'auto'),
        body: [
          spec.columns.map((c) => ({
            text: c.header,
            bold: true,
            fontSize: 9,
            color: INK,
            alignment: c.align ?? 'left',
          })),
          ...spec.rows.map((row) =>
            row.map((cell, i) => ({
              text: cell === null || cell === '' ? '—' : String(cell),
              fontSize: 9,
              color: cell === null || cell === '' ? MUTED : INK,
              alignment: spec.columns[i]?.align ?? 'left',
            })),
          ),
        ],
      },
      layout: {
        /* Horizontal rules only: vertical lines on a long list add noise. */
        hLineWidth: (i: number) => (i === 0 || i === 1 ? 1 : 0.5),
        vLineWidth: () => 0,
        hLineColor: (i: number) => (i <= 1 ? '#9ca3af' : RULE),
        paddingTop: () => 5,
        paddingBottom: () => 5,
        paddingLeft: () => 0,
        paddingRight: () => 8,
      },
    })
  }

  const definition: TDocumentDefinitions = {
    pageSize: 'A4',
    pageOrientation: spec.orientation ?? 'portrait',
    /* Top margin leaves room for the running header. */
    pageMargins: [40, 86, 40, 48],
    defaultStyle: { font: 'Helvetica', fontSize: 10, color: INK },
    images: logoUri ? { logo: logoUri } : undefined,

    header: () => ({
      margin: [40, 20, 40, 0],
      columns: [
        /* 22pt rendered as an illegible smudge; this is the smallest size at
           which the wordmark is actually readable on paper. */
        logoUri
          ? { image: 'logo', width: 54 }
          : { text: 'GHLC', fontSize: 12, bold: true, color: BRAND },
        {
          text: 'Glory Hope Life Centre',
          fontSize: 9,
          color: MUTED,
          alignment: 'right',
          margin: [0, 16, 0, 0],
        },
      ],
      columnGap: 8,
    }),

    footer: (currentPage: number, pageCount: number) => ({
      margin: [40, 12, 40, 0],
      columns: [
        {
          text: spec.generatedBy
            ? `Generated ${generatedAt} by ${spec.generatedBy}`
            : `Generated ${generatedAt}`,
          fontSize: 7,
          color: MUTED,
        },
        {
          text: `Page ${currentPage} of ${pageCount}`,
          fontSize: 7,
          color: MUTED,
          alignment: 'right',
        },
      ],
    }),

    content: body,
  }

  return pdfmake.createPdf(definition).getBuffer()
}

/** `Absence watchlist` → `absence-watchlist-2026-10-29.pdf` */
export function pdfFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '-')
    .replaceAll(/^-|-$/g, '')
  return `${slug}-${new Date().toISOString().slice(0, 10)}.pdf`
}
