import assert from 'node:assert/strict'
import { mobileViewportBounds, MOBILE_VIEWPORT_QUERY } from '../src/lib/mobile-viewport'
assert.equal(MOBILE_VIEWPORT_QUERY, '(width < 64rem)')
assert.deepEqual(mobileViewportBounds(null, 844), { height: 844, top: 0 })
assert.deepEqual(mobileViewportBounds({ height: 480, offsetTop: 64, scale: 1 }, 844), {
  height: 480,
  top: 64,
})
assert.deepEqual(mobileViewportBounds({ height: 844, offsetTop: 0, scale: 1 }, 844), {
  height: 844,
  top: 0,
})
assert.deepEqual(mobileViewportBounds({ height: 480.5, offsetTop: 20.25, scale: 1 }, 844), {
  height: 480.5,
  top: 20.25,
})
assert.deepEqual(mobileViewportBounds({ height: 844, offsetTop: -20, scale: 1 }, 844), {
  height: 844,
  top: 0,
})
assert.equal(mobileViewportBounds({ height: 400, offsetTop: 0, scale: 2 }, 844), null)
assert.equal(mobileViewportBounds({ height: 0, offsetTop: 0, scale: 1 }, 844), null)
assert.equal(mobileViewportBounds({ height: NaN, offsetTop: 0, scale: 1 }, 844), null)
assert.equal(mobileViewportBounds({ height: 844, offsetTop: Infinity, scale: 1 }, 844), null)
assert.equal(mobileViewportBounds({ height: 844, offsetTop: 0, scale: NaN }, 844), null)
console.info(
  '11 mobile viewport checks passed: keyboard height, offsets, restoration, zoom, and invalid readings.',
)
