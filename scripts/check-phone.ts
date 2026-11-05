/** Regression checks for Ghana defaults and explicit international numbers. */
import assert from 'node:assert/strict'
import { formatPhoneForDisplay, parsePhone, toE164 } from '../src/lib/phone'

const valid = [
  ['0244123456', '+233244123456'],
  ['244123456', '+233244123456'],
  ['0244 123 456', '+233244123456'],
  ['+233244123456', '+233244123456'],
  ['233244123456', '+233244123456'],
  ['00233244123456', '+233244123456'],
  ['+44 7911 123456', '+447911123456'],
  ['0044 7911 123456', '+447911123456'],
  ['+1 (202) 555-0123', '+12025550123'],
  ['+234 803 123 4567', '+2348031234567'],
  ['+49 1512 3456789', '+4915123456789'],
] as const
for (const [input, expected] of valid) {
  const parsed = parsePhone(input)
  assert.ok(parsed.ok, input)
  assert.equal(parsed.e164, expected, input)
  assert.equal(parsed.isGhana, expected.startsWith('+233'), input)
  assert.equal(toE164(expected), expected, `round trip: ${input}`)
}
for (const input of [
  '',
  'N/A',
  'Same as above',
  '2.72651E+18',
  '054971058',
  '0111111111',
  '+999123456789',
  '+1202',
  '+1234567890123456',
  '07911123456',
  '+44 7911 123456 ext 9',
  '+44+7911123456',
]) {
  assert.equal(parsePhone(input).ok, false, input)
}
const extra = parsePhone('0244123456 / +44 7911 123456')
assert.ok(extra.ok)
assert.deepEqual(extra.extras, ['+447911123456'])
const rare = parsePhone('0233383450')
assert.ok(rare.ok && rare.suspicious)
assert.equal(formatPhoneForDisplay('+233244123456'), '024 412 3456')
assert.equal(formatPhoneForDisplay('+447911123456'), '+447911123456')
console.info(
  'Phone checks passed: local defaults, international numbers, invalid inputs, extras, and display.',
)
