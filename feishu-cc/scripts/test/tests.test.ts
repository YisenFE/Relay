import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  failures,
  jsonLines,
  parseRecords,
  Recorder,
  testGaps,
  testName,
  type TestEvent,
  type TestRecord,
} from '../src/tests.ts'

const CWD = '/repo/ws'
const event = (type: string, name: string, nesting: number, more: Partial<TestEvent['data']> = {}): TestEvent => ({
  type,
  data: { name, nesting, file: `${CWD}/test/a.test.ts`, details: { type: 'test' }, ...more },
})
const suite = { details: { type: 'suite' } }

test('a test is recorded with its file, the names of the suites around it and how it ended', () => {
  const recorder = new Recorder(CWD)
  const events = [
    event('test:pass', 'plain', 0),
    event('test:pass', 'inner', 1),
    event('test:fail', 'late', 2, {
      details: { type: 'test', error: { failureType: 'cancelledByParent', message: 'cancelled' } },
    }),
    event('test:pass', 'middle', 1, suite),
    event('test:pass', 'outer', 0, suite),
    event('test:fail', 'marked', 0, {
      todo: true,
      details: { type: 'test', error: { cause: new Error('boom\nmore') } },
    }),
    event('test:pass', 'skipped', 0, { skip: 'later' }),
    event('test:pass', 'flagged', 0, { skip: true }),
    event('test:pass', 'inverted', 0, { expectFailure: true }),
    event('test:fail', 'broken', 0, { details: { type: 'test', error: { cause: 'plain text' } } }),
    event('test:diagnostic', 'tests 9', 0),
  ]
  const records = events.flatMap((e) => recorder.add(e))
  assert.deepEqual(records, [
    { file: 'test/a.test.ts', path: ['plain'], type: 'test', status: 'passed' },
    { file: 'test/a.test.ts', path: ['outer'], type: 'suite', status: 'passed' },
    { file: 'test/a.test.ts', path: ['outer', 'inner'], type: 'test', status: 'passed' },
    { file: 'test/a.test.ts', path: ['outer', 'middle'], type: 'suite', status: 'passed' },
    {
      file: 'test/a.test.ts',
      path: ['outer', 'middle', 'late'],
      type: 'test',
      status: 'cancelled',
      error: 'cancelled',
    },
    { file: 'test/a.test.ts', path: ['marked'], type: 'test', status: 'todo', error: 'boom' },
    { file: 'test/a.test.ts', path: ['skipped'], type: 'test', status: 'skipped' },
    { file: 'test/a.test.ts', path: ['flagged'], type: 'test', status: 'skipped' },
    { file: 'test/a.test.ts', path: ['inverted'], type: 'test', status: 'expected to fail' },
    { file: 'test/a.test.ts', path: ['broken'], type: 'test', status: 'failed', error: 'plain text' },
  ])
  assert.equal(testName(records[4] as TestRecord), 'test/a.test.ts > outer > middle > late')
})

const record = (
  path: string[],
  status: TestRecord['status'] = 'passed',
  type: TestRecord['type'] = 'test',
  file = 'test/a.test.ts',
): TestRecord => ({ file, path, type, status })

test('every test whose result does not count needs its name and reason in test.uncounted', () => {
  const records = [
    record(['ok']),
    record(['t'], 'todo'),
    record(['s', 'x'], 'skipped'),
    record(['s'], 'passed', 'suite'),
    record(['c'], 'cancelled'),
    record(['e'], 'expected to fail'),
    record(['f'], 'failed'),
  ]
  assert.deepEqual(testGaps(records, new Map()), [
    'test/a.test.ts > t: todo, so its result does not count; fix it, or name it in test.uncounted of quality/gate.json with the reason',
    'test/a.test.ts > s > x: skipped, so its result does not count; fix it, or name it in test.uncounted of quality/gate.json with the reason',
    'test/a.test.ts > c: cancelled, so its result does not count; fix it, or name it in test.uncounted of quality/gate.json with the reason',
    'test/a.test.ts > e: expected to fail, so its result does not count; fix it, or name it in test.uncounted of quality/gate.json with the reason',
  ])
  const named = new Map([
    ['test/a.test.ts > t', 'r'],
    ['test/a.test.ts > s > x', 'r'],
    ['test/a.test.ts > c', 'r'],
    ['test/a.test.ts > e', 'r'],
  ])
  assert.deepEqual(testGaps(records, named), [])
  assert.deepEqual(testGaps([record(['ok'])], new Map([['test/a.test.ts > gone', 'r']])), [
    'quality/gate.json test.uncounted names test/a.test.ts > gone, which is not skipped, todo, expected to fail or cancelled now',
  ])
})

test('no passing test, a file that defines none, and a suite that defines none are gaps', () => {
  assert.deepEqual(testGaps([record(['t'], 'todo')], new Map([['test/a.test.ts > t', 'r']])), ['no test passed'])
  const records = [
    record(['ok']),
    record(['test/e.test.ts'], 'passed', 'test', 'test/e.test.ts'),
    record(['empty'], 'passed', 'suite'),
    record(['full'], 'passed', 'suite'),
    record(['full', 'in']),
  ]
  assert.deepEqual(testGaps(records, new Map()), [
    'test/e.test.ts defines no tests',
    'test/a.test.ts > empty: a suite that defines no tests',
  ])
})

test('a failed run says which test files failed, and how', () => {
  const records = [
    record(['ok']),
    { ...record(['bad']), status: 'failed' as const, error: 'expected 1' },
    { ...record(['worse'], 'failed', 'test', 'test/b.test.ts') },
  ]
  assert.deepEqual(failures(records), {
    files: ['test/a.test.ts', 'test/b.test.ts'],
    why: ['✖ test/a.test.ts > bad: expected 1', '✖ test/b.test.ts > worse'],
  })
})

test('the reporter lines read back; a line in another shape is refused', () => {
  const records = [record(['a']), { ...record(['b'], 'failed'), error: 'e' }]
  assert.equal(jsonLines([]), '')
  assert.deepEqual(
    parseRecords(`${jsonLines(records.slice(0, 1))}\n${jsonLines(records.slice(1))}`, 'tests.jsonl'),
    records,
  )
  assert.throws(
    () => parseRecords('{"file":"a","path":[],"type":"case","status":"passed"}', 'tests.jsonl'),
    /tests\.jsonl \[0\]\.type: must be one of test, suite/,
  )
  assert.throws(() => parseRecords('nope', 'tests.jsonl'), /is not JSON/)
})
