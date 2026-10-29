/** Quick sanity check of the phone parser against real values from the source sheet. */
import { formatPhoneForDisplay, parseGhanaPhone } from '../src/lib/phone'

const cases = [
  '0599500003',
  '0268855759/0558126267',
  '+233244139107',
  '2.72651E+18',
  '0246 081847',
  '0246 081 847',
  '545301415',
  'Same as above',
  'N/A',
  '',
  '020 714 9703',
  '0244 629 559',
  '233244139107',
  '00233244139107',
  '054971058',
  '0233383450',
  '0272650977 / 0243429890',
  '0111111111',
]

for (const c of cases) {
  const r = parseGhanaPhone(c)
  const suffix = r.ok
    ? `${r.suspicious ? '  [suspicious prefix]' : ''}${
        r.extras.length ? `  extras=${r.extras.join(',')}` : ''
      }`
    : ''
  const out = r.ok
    ? `OK   ${r.e164}  "${formatPhoneForDisplay(r.e164)}"${suffix}`
    : `FAIL ${r.reason}`
  console.log(`${JSON.stringify(c).padEnd(26)} -> ${out}`)
}
