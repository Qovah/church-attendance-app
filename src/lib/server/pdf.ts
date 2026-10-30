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
/**
 * Makes the base-14 Helvetica metrics available, on runtimes that cannot read
 * them from disk.
 *
 * On Node, pdfkit loads these AFM metrics off its own package directory the
 * first time a standard font is used, and its Node build does not even export
 * `registerStdFonts`. On Cloudflare Workers there is no filesystem, so that
 * lookup never happens and every export dies with
 * `Standard font "Helvetica-Bold" is not registered. Call registerStdFonts()`.
 *
 * Hence the feature test rather than a static import: `pdfkit` resolves to a
 * different build per runtime, so importing the name unconditionally breaks
 * Node with "does not provide an export named 'registerStdFonts'" — which is
 * exactly what it did, and only the report suite caught it.
 *
 * Only the four Helvetica faces are registered, matching ALLOWED_FONT_NAMES
 * below. Courier, Times, Symbol and ZapfDingbats are never referenced and
 * would be dead weight in the Worker bundle.
 *
 * Memoised on the promise so concurrent report requests register once.
 */
let stdFontsReady: Promise<void> | null = null

function ensureStdFonts(): Promise<void> {
  stdFontsReady ??= (async () => {
    const pdfkit = (await import('pdfkit')) as unknown as {
      registerStdFonts?: (...fonts: unknown[]) => void
    }

    // Node: pdfkit reads the metrics from its own package. Nothing to do.
    if (typeof pdfkit.registerStdFonts !== 'function') return

    const faces = await Promise.all([
      import('pdfkit/standard-fonts/Helvetica'),
      import('pdfkit/standard-fonts/HelveticaBold'),
      import('pdfkit/standard-fonts/HelveticaOblique'),
      import('pdfkit/standard-fonts/HelveticaBoldOblique'),
    ])

    pdfkit.registerStdFonts(...faces.map((face) => face.default))
  })()

  return stdFontsReady
}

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
  // Must happen before pdfmake resolves a font name, or Workers throws.
  await ensureStdFonts()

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
