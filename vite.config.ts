import { fileURLToPath } from 'node:url'
import tailwindcss from '@tailwindcss/vite'
import { nitroV2Plugin } from '@tanstack/nitro-v2-vite-plugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  /*
   * Order matters: tailwind, then tanstackStart, then nitro, then react.
   *
   * Nitro is what decides the deployment shape, and it is deliberately the
   * framework-agnostic layer — swapping hosts is a `preset` change here, not a
   * dependency swap. Start itself has no `target` option: its config is parsed
   * by a zod schema that *silently strips* unknown keys, so
   * `tanstackStart({ target: 'node-server' })` type-checks, runs, and does
   * nothing at all. That is also why `pnpm start` was broken — it looked for a
   * `.output/server/index.mjs` that nothing was emitting. Nitro emits exactly
   * that path, so adding this plugin fixes `pnpm start` as a side effect.
   */
  plugins: [
    tailwindcss(),
    tanstackStart(),
    nitroV2Plugin({
      /*
       * `cloudflare-module` is the Workers preset (module syntax, not the
       * legacy service-worker one, and not `cloudflare-pages`). To move host,
       * change this one string — `node-server`, `netlify`, `bun`, … — and
       * nothing else in the app has to know.
       */
      preset: 'cloudflare-module',
      /*
       * Not optional, despite being phrased as a warning. Without it Nitro
       * falls back to a 2024 date, silently resolves the *legacy* preset
       * (`cloudflare-module-legacy`) and then cannot resolve `cloudflare:sockets`
       * — which is precisely how `pg` opens a TCP connection on Workers, via
       * the `pg-cloudflare` package. Keep this roughly in step with
       * compatibility_date in wrangler.jsonc.
       */
      compatibilityDate: '2026-10-01',
      /*
       * pdfmake is CommonJS and its `normalizeFilename` helper references
       * `__dirname`, which does not exist in a Worker. Without this, every PDF
       * export fails with `__dirname is not defined` — and fails *quietly*:
       * the server function still answers HTTP 200 with an error payload, so
       * request traces read "ok" and only the browser sees the failure.
       *
       * A constant is enough because pdfmake only uses it to strip a prefix off
       * a filename before looking it up in its own virtual filesystem; it never
       * touches a real directory. Our documents reference no local files
       * anyway — the font is built-in Helvetica and the logo is a data URI.
       *
       * This is a banner rather than nitro's `replace`, because `replace`
       * substituted the bare identifier but left `__dirname.length` intact —
       * half a fix is worse than none here, since the build looks clean and
       * only the PDF endpoint breaks. Declaring the variable covers every
       * reference. `var` is module-scoped in ESM, so each chunk gets its own
       * and nothing leaks across the bundle.
       */
      rollupConfig: { output: { banner: 'var __dirname = "/";' } },
      /*
       * `pg` references the optional native libpq client behind a lazy
       * `pg.native` getter. Nitro bundles with externals disallowed, so that
       * reference is resolved statically even though it is never evaluated,
       * and the build fails. See shims/pg-native-stub.mjs for why this is a
       * throwing stub rather than an empty module.
       */
      alias: {
        // ExcelJS's legacy stream package expects a CommonJS Stream constructor.
        // Use Workers' native Node-compatible streams instead.
        'readable-stream': 'node:stream',
        'pg-native': fileURLToPath(new URL('./shims/pg-native-stub.mjs', import.meta.url)),
      },
      /*
       * Required, or Nitro skips writing a wrangler config entirely and
       * `wrangler deploy` has nothing to read. With it on, Nitro merges
       * ./wrangler.jsonc and fills in `main` and the `assets` directory
       * itself — which is why neither of those is set over there.
       */
      cloudflare: { deployConfig: true },
    }),
    viteReact(),
  ],
})
