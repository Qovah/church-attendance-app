import assert from 'node:assert/strict'
import { toCsv } from '../src/lib/csv'

assert.equal(
  toCsv([
    ['Name', 'Cell'],
    ['Ama, Grace', 'Choir "A"'],
    [null, 'Line 1\nLine 2'],
  ]),
  '\uFEFF"Name","Cell"\r\n"Ama, Grace","Choir ""A"""\r\n"","Line 1\nLine 2"\r\n',
)
for (const value of ['=1+1', '+233240000000', '-1+1', '@SUM(A1)', '  =1', '\t1']) {
  assert.equal(toCsv([[value]]), `\uFEFF"'${value}"\r\n`)
}
assert.equal(toCsv([['Name', 'Cell']]), '\uFEFF"Name","Cell"\r\n')
assert.equal(toCsv([['Éléonore', 'Kwame']]), '\uFEFF"Éléonore","Kwame"\r\n')
console.info('CSV quoting, Unicode, empty values and formula protection passed.')
