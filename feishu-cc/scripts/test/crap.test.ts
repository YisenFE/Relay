import assert from 'node:assert/strict'
import { test } from 'node:test'
import { judgeCrap, parseCrapBaseline, readCrap, serializeCrapBaseline } from '../src/crap.ts'
import { parseEdn } from '../src/edn.ts'
import { parseToolView } from '../src/measured.ts'
import { noMigration, parseMigration } from '../src/migration.ts'
import { fixtureEdn, fixtureText } from './fixture.ts'

// crapper's output for the sample: grade scores exactly 10.0, everything else is under the limit.
const FUNCTIONS = (parseToolView(fixtureText('tool-view-sample.json')).get('scripts/fixtures/sample') ?? []).flatMap(
  (f) => f.functions,
)
const ENTRIES = readCrap(fixtureEdn('crap.edn'), FUNCTIONS)
const GRADE = { file: 'src/sample.ts', function: 'grade', crap: 10 }
const baseline = (functions: unknown[]) => parseCrapBaseline(JSON.stringify({ functions }))

test('crapper output reads back with the file and the function as the gate names them, and the score', () => {
  assert.deepEqual(ENTRIES[0], GRADE)
  assert.deepEqual(
    ENTRIES.find((entry) => entry.function.endsWith('next')),
    { file: 'src/sample.ts', function: 'Counter.next', crap: 1 },
  )
  assert.equal(ENTRIES.length, 6)
})

test('a run without coverage has no scores, and is refused rather than judged; so is a function in no file', () => {
  assert.throws(() => readCrap(fixtureEdn('crap-no-coverage.edn'), FUNCTIONS), /crap\.edn entries\[0\]\.crap/)
  assert.throws(() => readCrap(fixtureEdn('crap.edn'), []), /sample grade is in no file the tool view lists/)
})

test('a function name two files share is read for the file its namespace names', () => {
  const fn = (file: string) => ({ ...FUNCTIONS[0], file, name: 'f' }) as (typeof FUNCTIONS)[number]
  const edn = parseEdn('{:entries [{:namespace "b" :name "f" :crap 2.0}]}')
  assert.deepEqual(readCrap(edn, [fn('src/a.ts'), fn('src/b.ts')]), [{ file: 'src/b.ts', function: 'f', crap: 2 }])
})

test('a function at CRAP 10 fails when the baseline does not list it', () => {
  const verdict = judgeCrap(ENTRIES, parseCrapBaseline(undefined), noMigration())
  assert.deepEqual(verdict.worse, ['src/sample.ts grade: CRAP 10.0, limit is under 10'])
  assert.deepEqual(verdict.stale, [])
})

test('a listed function may keep its recorded score', () => {
  assert.deepEqual(judgeCrap(ENTRIES, baseline([GRADE]), noMigration()), {
    worse: [],
    stale: [],
    tightened: { functions: [GRADE] },
    migrated: [],
  })
})

test('a score above the recorded one is worse; one below it is stale and tightens the baseline', () => {
  assert.deepEqual(judgeCrap(ENTRIES, baseline([{ ...GRADE, crap: 9.5 }]), noMigration()).worse, [
    'src/sample.ts grade: CRAP 10.0, baseline is 9.5',
  ])
  const better = judgeCrap(ENTRIES, baseline([{ ...GRADE, crap: 12 }]), noMigration())
  assert.deepEqual(better.worse, [])
  assert.deepEqual(better.stale, ['src/sample.ts grade: CRAP 10.0, better than its baseline 12'])
  assert.deepEqual(better.tightened.functions, [GRADE])
})

test('an entry whose function is now under the limit, gone, or in another file, is stale and dropped', () => {
  const verdict = judgeCrap(
    ENTRIES,
    baseline([
      GRADE,
      { file: 'src/sample.ts', function: 'isAdult', crap: 11 },
      { file: 'src/other.ts', function: 'grade', crap: 10 },
    ]),
    noMigration(),
  )
  assert.deepEqual(verdict.worse, [])
  assert.deepEqual(verdict.stale, [
    'src/sample.ts isAdult: under CRAP 10 now, drop it from the baseline',
    'src/other.ts grade: under CRAP 10 now, drop it from the baseline',
  ])
})

const MIGRATION = (adopt: boolean) =>
  parseMigration(
    JSON.stringify({
      moves: [{ from: 'w/src/old.ts#Runtime.validate', to: ['w/src/sample.ts#grade'] }],
      adopt: adopt ? ['w'] : [],
    }),
    'm',
    ['w'],
  ).get('w') ?? noMigration()

test('a migration pairs an entry with the function its code went to, if the score did not rise', () => {
  const old = { file: 'src/old.ts', function: 'Runtime.validate', crap: 54 }
  const moved = judgeCrap(ENTRIES, baseline([old]), MIGRATION(false))
  assert.deepEqual(moved.worse, [])
  assert.deepEqual(moved.tightened.functions, [GRADE])
  assert.deepEqual(moved.migrated, ['src/old.ts Runtime.validate (54) -> src/sample.ts grade (10.0)'])
  assert.deepEqual(judgeCrap(ENTRIES, baseline([{ ...old, crap: 10 }]), MIGRATION(false)).worse, [])
  const risen = judgeCrap(ENTRIES, baseline([{ ...old, crap: 9.9 }]), MIGRATION(false))
  assert.deepEqual(risen.worse, ['src/sample.ts grade: CRAP 10.0, limit is under 10'])
})

test('adopting records every function over the limit, and lists each', () => {
  const adopted = judgeCrap(ENTRIES, parseCrapBaseline(undefined), MIGRATION(true))
  assert.deepEqual(adopted, {
    worse: [],
    stale: [],
    tightened: { functions: [GRADE] },
    migrated: ['adopted: src/sample.ts grade CRAP 10.0'],
  })
})

test('a tightened baseline serializes sorted for its file, and an empty one means no file', () => {
  const two = { functions: [{ file: 'src/b.ts', function: 'f', crap: 11 }, GRADE] }
  assert.deepEqual(parseCrapBaseline(serializeCrapBaseline(two)).functions, [two.functions[0], GRADE])
  assert.equal(serializeCrapBaseline({ functions: [] }), undefined)
})

test('a baseline or snapshot in another shape is refused', () => {
  assert.throws(() => readCrap(parseEdn('[]'), FUNCTIONS), /crap\.edn entries: must be a vector/)
  assert.throws(
    () => parseCrapBaseline('{"functions": [{"function": "f"}]}'),
    /crap-baseline\.json functions\[0\]\.file/,
  )
  assert.throws(
    () => parseCrapBaseline('{"functions": [{"file": "a", "function": "f", "crap": "high"}]}'),
    /crap: must be a number/,
  )
  assert.throws(
    () => parseCrapBaseline('{"functions": [{"namespace": "m", "name": "f", "crap": 1}]}'),
    /"namespace", "name": not a key/,
  )
  assert.throws(() => parseCrapBaseline('null'), /crap-baseline/)
})
