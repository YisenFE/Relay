import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  judgeCoverage,
  namedCalls,
  parseCoverageBaseline,
  readLcov,
  serializeCoverageBaseline,
} from '../src/coverage.ts'
import type { ScoredFunction } from '../src/functions.ts'
import { parseToolView } from '../src/measured.ts'
import { noMigration, type WorkspaceMigration } from '../src/migration.ts'
import { fixtureText } from './fixture.ts'

// Node's lcov and the tool view for the sample: unused is never called.
const LCOV = readLcov(fixtureText('lcov.info'))
const FUNCTIONS = (parseToolView(fixtureText('tool-view-sample.json')).get('scripts/fixtures/sample') ?? []).flatMap(
  (f) => f.functions,
)
const SOURCES = ['src/sample.ts']
const judge = (exempt: unknown[], lcov = LCOV, migration: WorkspaceMigration = noMigration()) =>
  judgeCoverage(lcov, SOURCES, FUNCTIONS, parseCoverageBaseline(JSON.stringify({ exempt })), migration)

test('lcov reads back as the functions of each file with their first line and call counts', () => {
  assert.deepEqual(LCOV.get('src/sample.ts')?.slice(0, 2), [
    { name: 'grade', line: 5, hits: 28 },
    { name: 'isAdult', line: 19, hits: 2 },
  ])
  assert.throws(() => readLcov('FNDA:1,f\n'), /lcov\.info/)
  assert.throws(() => readLcov('SF:a\nFN:1,f\nFNDA:x,f\nend_of_record\n'), /lcov\.info/)
  assert.throws(() => readLcov('SF:a\nFN:1,f\nFNDA:1,f\nFNDA:1,g\nend_of_record\n'), /lcov\.info/)
})

test('a function is named by its place: a scored one as crapper names it, any other by the scored one around it', () => {
  const at = (name: string, startLine: number, endLine: number): ScoredFunction => ({
    file: 'src/a.ts',
    name,
    startLine,
    endLine,
    startByte: startLine * 100,
    endByte: endLine * 100 + 99,
  })
  const functions = [at('Hub.open', 10, 30), at('helper', 40, 42)]
  const calls = [
    { name: 'open', line: 10, hits: 1 },
    { name: 'anonymous_17', line: 12, hits: 0 },
    { name: 'close', line: 14, hits: 1 },
    { name: 'anonymous_3', line: 20, hits: 1 },
    { name: 'anonymous_9', line: 50, hits: 0 },
    { name: '<instance_members_initializer>', line: 2, hits: 0 },
    { name: '<instance_members_initializer>', line: 5, hits: 0 },
    { name: 'helper', line: 40, hits: 1 },
  ]
  assert.deepEqual(
    namedCalls('src/a.ts', calls, functions).map((c) => c.name),
    [
      'Hub.open',
      'anonymous function 1 in Hub.open',
      'close in Hub.open',
      'anonymous function 2 in Hub.open',
      'anonymous function 1',
      '<instance_members_initializer>',
      '<instance_members_initializer> (#2)',
      'helper',
    ],
  )
})

test('a function the tests never call fails, and so does a source file no test loads', () => {
  const verdict = judgeCoverage(
    LCOV,
    [...SOURCES, 'src/lonely.ts'],
    FUNCTIONS,
    parseCoverageBaseline(undefined),
    noMigration(),
  )
  assert.deepEqual(verdict.worse, [
    'src/sample.ts unused: never called by the tests',
    'src/lonely.ts: not loaded by any test',
  ])
})

test('an exemption with a reason excuses a function or a whole file; one no longer needed is stale', () => {
  assert.deepEqual(judge([{ file: 'src/sample.ts', function: 'unused', reason: 'fixture' }]).worse, [])
  const verdict = judge([
    { file: 'src/sample.ts', function: 'unused', reason: 'fixture' },
    { file: 'src/sample.ts', function: 'grade', reason: 'no longer needed' },
    { file: 'src/gone.ts', reason: 'file gone' },
  ])
  assert.deepEqual(verdict.stale, [
    'src/sample.ts grade: covered now, drop its exemption',
    'src/gone.ts: covered now, drop its exemption',
  ])
  assert.deepEqual(verdict.tightened, { exempt: [{ file: 'src/sample.ts', function: 'unused', reason: 'fixture' }] })
})

test('an exemption does not move when a line is added above its function', () => {
  const shifted = readLcov(
    fixtureText('lcov.info').replaceAll(/^FN:(\d+),/gm, (_, line: string) => `FN:${String(Number(line) + 1)},`),
  )
  const moved = FUNCTIONS.map((f) => ({ ...f, startLine: f.startLine + 1, endLine: f.endLine + 1 }))
  const verdict = judgeCoverage(
    shifted,
    SOURCES,
    moved,
    parseCoverageBaseline(JSON.stringify({ exempt: [{ file: 'src/sample.ts', function: 'unused', reason: 'r' }] })),
    noMigration(),
  )
  assert.deepEqual([verdict.worse, verdict.stale], [[], []])
})

test('a migration moves an exemption, with its reason, to the function its code went to', () => {
  const migration: WorkspaceMigration = {
    moves: [{ from: { file: 'src/old.ts', function: 'spare' }, to: [{ file: 'src/sample.ts', function: 'unused' }] }],
    adopt: true,
    survivors: [],
  }
  const verdict = judge([{ file: 'src/old.ts', function: 'spare', reason: 'kept for M4' }], LCOV, migration)
  assert.deepEqual(verdict.tightened, {
    exempt: [{ file: 'src/sample.ts', function: 'unused', reason: 'kept for M4' }],
  })
  assert.deepEqual(verdict.migrated, ['src/old.ts spare -> src/sample.ts unused'])
  assert.deepEqual(judge([], LCOV, migration).worse, ['src/sample.ts unused: never called by the tests'])
})

test('a moved exemption of an inner function follows the function holding it; a whole-file one follows its file', () => {
  const inner = readLcov('SF:src/sample.ts\nFN:42,(anonymous_0)\nFNDA:0,(anonymous_0)\nend_of_record\n')
  const spare: WorkspaceMigration = {
    moves: [{ from: { file: 'src/old.ts', function: 'spare' }, to: [{ file: 'src/sample.ts', function: 'unused' }] }],
    adopt: false,
    survivors: [],
  }
  const followed = judge([{ file: 'src/old.ts', function: '(anonymous_0) in spare', reason: 'r' }], inner, spare)
  assert.deepEqual(followed.migrated, ['src/old.ts (anonymous_0) in spare -> src/sample.ts (anonymous_0) in unused'])
  const file: WorkspaceMigration = {
    moves: [{ from: { file: 'src/old.ts' }, to: [{ file: 'src/sample.ts' }] }],
    adopt: false,
    survivors: [],
  }
  const unloaded = new Map()
  assert.deepEqual(judge([{ file: 'src/old.ts', reason: 'r' }], unloaded, file).tightened, {
    exempt: [{ file: 'src/sample.ts', reason: 'r' }],
  })
  // A function's exemption never excuses a whole file that no test loads.
  assert.deepEqual(judge([{ file: 'src/old.ts', function: 'spare', reason: 'r' }], unloaded, file).worse, [
    'src/sample.ts: not loaded by any test',
  ])
})

test('the baseline round-trips sorted; an empty one is no file; an exemption needs a reason', () => {
  const exempt = [
    { file: 'src/b.ts', reason: 'r' },
    { file: 'src/a.ts', function: 'f', reason: 'r' },
  ]
  assert.deepEqual(parseCoverageBaseline(serializeCoverageBaseline({ exempt })).exempt, [exempt[1], exempt[0]])
  assert.equal(serializeCoverageBaseline({ exempt: [] }), undefined)
  assert.throws(
    () => parseCoverageBaseline('{"exempt": [{"file": "a", "reason": ""}]}'),
    /exempt\[0\]\.reason: must not be empty/,
  )
})
