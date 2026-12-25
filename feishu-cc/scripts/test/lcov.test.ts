import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mergeLcov } from '../src/lcov.ts'

// Two records for one file, as Node writes them when a test imports src/a.ts a second time under another URL
// (?copy=b): the second load ran `g` and line 3, and V8 numbered its branch blocks afresh.
const TWICE = [
  'TN:',
  'SF:src/a.ts',
  'FN:1,f',
  'FN:5,g',
  'FNDA:2,f',
  'FNDA:0,g',
  'FNF:2',
  'FNH:1',
  'BRDA:2,0,0,2',
  'BRDA:2,0,1,0',
  'BRDA:6,1,0,0',
  'BRF:3',
  'BRH:1',
  'DA:1,2',
  'DA:3,0',
  'LF:2',
  'LH:1',
  'end_of_record',
  'TN:',
  'SF:src/b.ts',
  'FN:1,h',
  'FNDA:1,h',
  'FNF:1',
  'FNH:1',
  'BRF:0',
  'BRH:0',
  'DA:1,1',
  'LF:1',
  'LH:1',
  'end_of_record',
  'TN:',
  'SF:src/a.ts',
  'FN:5,g',
  'FNDA:1,g',
  'FNF:1',
  'FNH:1',
  'BRDA:9,0,0,1',
  'BRF:1',
  'BRH:1',
  'DA:1,0',
  'DA:3,4',
  'LF:2',
  'LH:1',
  'end_of_record',
  '',
].join('\n')

test('records of one file merge: function and line hits add up, branches come from the fullest record', () => {
  assert.equal(
    mergeLcov(TWICE),
    [
      'TN:',
      'SF:src/a.ts',
      'FN:1,f',
      'FN:5,g',
      'FNDA:2,f',
      'FNDA:1,g',
      'FNF:2',
      'FNH:2',
      'BRDA:2,0,0,2',
      'BRDA:2,0,1,0',
      'BRDA:6,1,0,0',
      'BRF:3',
      'BRH:1',
      'DA:1,2',
      'DA:3,4',
      'LF:2',
      'LH:2',
      'end_of_record',
      'TN:',
      'SF:src/b.ts',
      'FN:1,h',
      'FNDA:1,h',
      'FNF:1',
      'FNH:1',
      'BRF:0',
      'BRH:0',
      'DA:1,1',
      'LF:1',
      'LH:1',
      'end_of_record',
      '',
    ].join('\n'),
  )
})

test('two functions of one name stay two: a merge never lets one hide that the other was not called', () => {
  const record = (hits: string) => `SF:src/a.ts\nFN:3,use\nFN:9,use\nFNDA:${hits},use\nFNDA:0,use\nend_of_record\n`
  const merged = mergeLcov(record('1') + record('2'))
  assert.match(merged, /FN:3,use\nFN:9,use\nFNDA:3,use\nFNDA:0,use\nFNF:2\nFNH:1\n/)
})

test('a branch never taken may be written as "-", and counts as not hit', () => {
  const lcov = 'SF:src/a.ts\nBRDA:1,0,0,-\nBRDA:1,0,1,3\nend_of_record\n'
  assert.match(mergeLcov(lcov), /BRDA:1,0,0,0\nBRDA:1,0,1,3\nBRF:2\nBRH:1\n/)
})

test('lines come out in order, and of two branch records of one size the first is kept', () => {
  const first = 'SF:src/a.ts\nBRDA:1,0,0,1\nDA:5,1\nend_of_record\n'
  const second = 'SF:src/a.ts\nBRDA:9,0,0,0\nDA:2,1\nend_of_record\n'
  assert.match(mergeLcov(first + second), /BRDA:1,0,0,1\nBRF:1\nBRH:1\nDA:2,1\nDA:5,1\n/)
})

test('FNDA lines that do not follow the FN lines are refused', () => {
  assert.throws(() => mergeLcov('SF:src/a.ts\nFN:1,f\nFN:2,g\nFNDA:1,g\nFNDA:1,f\nend_of_record\n'), /lcov/)
  assert.throws(() => mergeLcov('SF:src/a.ts\nFN:1,f\nend_of_record\n'), /lcov/)
})

test('a report with no records stays empty, and a line outside a record is refused', () => {
  assert.equal(mergeLcov(''), '')
  assert.equal(mergeLcov('TN:\n'), '')
  assert.throws(() => mergeLcov('FNDA:1,f\n'), /lcov/)
})
