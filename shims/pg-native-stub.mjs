/**
 * Build-time stand-in for `pg-native`, aliased in by vite.config.ts.
 *
 * Why this file exists: `pg` can optionally talk to Postgres through libpq via
 * the `pg-native` package. We do not use that — `src/db/index.ts` uses the
 * pure-JS client — but `pg/lib/index.js` still references it behind a lazy
 * `pg.native` getter. Nitro bundles the server with externals disallowed, so
 * the bundler resolves that reference statically even though nothing ever
 * evaluates it, and the build dies with:
 *
 *   Cannot resolve "pg-native" from .../pg/lib/native/client.js
 *   and externals are not allowed!
 *
 * Installing the real `pg-native` would be wrong: it is a native addon, so it
 * cannot run on Workers at all, and adding it would make a broken deployment
 * build cleanly.
 *
 * This throws rather than exporting an empty object on purpose. An empty stub
 * would let a future `pg.native` call fail somewhere deep and confusingly; this
 * fails immediately and says what to do. Nothing should ever construct it.
 */
const message =
  'pg-native is not available in this build. The Workers runtime cannot load ' +
  'native addons, so `src/db/index.ts` must keep using the pure-JS pg client. ' +
  'If you are seeing this, something asked for `pg.native`.'

export default class NativeClientUnavailable {
  constructor() {
    throw new Error(message)
  }
}
