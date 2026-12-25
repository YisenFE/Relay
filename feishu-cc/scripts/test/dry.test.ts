import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeDuplicates, parseDryBaseline, readDuplicates, serializeDryBaseline } from '../src/dry.ts'
import { parseEdn } from '../src/edn.ts'
import { noMigration, type WorkspaceMigration } from '../src/migration.ts'
import { fixtureEdn } from './fixture.ts'

// dryer's output for the sample: sumOdd and sumEven are one candidate pair at similarity 1.0.
const DUPLICATES = readDuplicates(fixtureEdn('dry.edn'))
const PAIR = { left: 'src/sample.ts', right: 'src/sample.ts' }
const between = (left: string, right: string) =>
  DUPLICATES.map((d) => ({ ...d, left: { ...d.left, file: left }, right: { ...d.right, file: right } }))

test('dryer output reads back as scored pairs of spans', () => {
  assert.deepEqual(DUPLICATES, [
    {
      score: 1,
      left: { file: 'src/sample.ts', startLine: 24, endLine: 30 },
      right: { file: 'src/sample.ts', startLine: 32, endLine: 38 },
    },
  ])
})

test('a duplicate pair fails when the baseline does not list it', () => {
  assert.deepEqual(judgeDuplicates(DUPLICATES, parseDryBaseline(undefined), noMigration()), {
    worse: ['similarity 1.00: src/sample.ts:24-30 and src/sample.ts:32-38'],
    stale: [],
    tightened: { pairs: [] },
    migrated: [],
  })
  assert.deepEqual(judgeDuplicates([], parseDryBaseline(undefined), noMigration()).worse, [])
})

test('a baseline pair of files excuses one duplicate between them, in either order', () => {
  const pairs = [{ left: 'src/b.ts', right: 'src/a.ts' }]
  assert.deepEqual(
    judgeDuplicates(between('src/a.ts', 'src/b.ts'), parseDryBaseline(JSON.stringify({ pairs })), noMigration()),
    {
      worse: [],
      stale: [],
      tightened: { pairs },
      migrated: [],
    },
  )
})

test('a baseline pair with no duplicate left is stale and dropped', () => {
  const verdict = judgeDuplicates(
    DUPLICATES,
    parseDryBaseline(JSON.stringify({ pairs: [PAIR, { left: 'src/x.ts', right: 'src/y.ts' }] })),
    noMigration(),
  )
  assert.deepEqual(verdict.worse, [])
  assert.deepEqual(verdict.stale, ['src/x.ts and src/y.ts: no duplicate between them now'])
  assert.deepEqual(verdict.tightened, { pairs: [PAIR] })
})

test('a pair follows a file that moved; adopting records each pair', () => {
  const migration: WorkspaceMigration = {
    moves: [{ from: { file: 'src/a.ts' }, to: [{ file: 'src/c.ts' }] }],
    adopt: false,
    survivors: [],
  }
  const moved = judgeDuplicates(
    between('src/c.ts', 'src/b.ts'),
    parseDryBaseline(JSON.stringify({ pairs: [{ left: 'src/a.ts', right: 'src/b.ts' }] })),
    migration,
  )
  assert.deepEqual(moved.worse, [])
  assert.deepEqual(moved.tightened, { pairs: [{ left: 'src/c.ts', right: 'src/b.ts' }] })
  assert.deepEqual(moved.migrated, ['src/a.ts and src/b.ts -> src/c.ts and src/b.ts'])
  const unrelated = judgeDuplicates(
    between('src/d.ts', 'src/b.ts'),
    parseDryBaseline(JSON.stringify({ pairs: [{ left: 'src/a.ts', right: 'src/b.ts' }] })),
    migration,
  )
  assert.equal(unrelated.worse.length, 1)
  const adopted = judgeDuplicates(DUPLICATES, parseDryBaseline(undefined), { moves: [], adopt: true, survivors: [] })
  assert.deepEqual(adopted.tightened, { pairs: [PAIR] })
  assert.deepEqual(adopted.migrated, ['adopted: src/sample.ts and src/sample.ts'])
})

test('a tightened baseline serializes for its file, and an empty one means no file', () => {
  const other = { left: 'src/b.ts', right: 'src/a.ts' }
  assert.deepEqual(parseDryBaseline(serializeDryBaseline({ pairs: [PAIR, other] })), { pairs: [other, PAIR] })
  assert.equal(serializeDryBaseline({ pairs: [] }), undefined)
})

test('a baseline or snapshot in another shape is refused', () => {
  assert.throws(() => readDuplicates(parseEdn('{:candidates [{:score 1}]}')), /dry\.edn candidates\[0\]\.left\.file/)
  const span = (start: number, end: number): string =>
    `{:file "a" :start-line ${String(start)} :end-line ${String(end)}}`
  const candidate = (left: string): string => `{:candidates [{:score 1 :left ${left} :right ${span(1, 1)}}]}`
  assert.equal(readDuplicates(parseEdn(candidate(span(1, 1))))[0]?.left.startLine, 1)
  assert.throws(
    () => readDuplicates(parseEdn(candidate(span(0, 1)))),
    /left\.start-line: must be an integer of at least 1/,
  )
  assert.throws(
    () => readDuplicates(parseEdn(candidate(span(1, 0)))),
    /left\.end-line: must be an integer of at least 1/,
  )
  assert.throws(() => parseDryBaseline('{"pairs": "all"}'), /dry-baseline/)
  assert.throws(() => parseDryBaseline('[]'), /dry-baseline/)
})
