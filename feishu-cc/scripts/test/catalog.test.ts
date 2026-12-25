import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  judgeCatalog,
  parseCatalog,
  parseCatalogReport,
  parseSurvivors,
  planCatalog,
  serializeSurvivors,
  type CatalogReport,
} from '../src/catalog.ts'
import { timeLimit, type Outcome, type Run } from '../src/mutants.ts'

const RUN = ['node', '--test', 'test/a.test.ts']
const SOURCE = 'export const limit = 10\nexport const name = "a"\n'
const read = (file: string): string | undefined => (file === 'src/a.ts' ? SOURCE : undefined)
const none = parseSurvivors(undefined)

test('a catalog entry reads back in either form, with its own time limit or none', () => {
  const catalog = parseCatalog([
    { id: 'one', note: 'n', file: 'src/a.ts', find: '10', replace: '1', run: RUN },
    { id: 'two', edits: [{ file: 'src/a.ts', find: '10', replace: '2' }], run: RUN, timeoutMs: 5 },
  ])
  assert.deepEqual(catalog, [
    { id: 'one', note: 'n', edits: [{ file: 'src/a.ts', find: '10', replace: '1' }], run: RUN, timeoutMs: undefined },
    { id: 'two', note: '', edits: [{ file: 'src/a.ts', find: '10', replace: '2' }], run: RUN, timeoutMs: 5 },
  ])
})

test('a time limit of 1 ms is a time limit', () => {
  assert.equal(parseCatalog([{ id: 'x', file: 'a', find: 'f', replace: 'r', run: RUN, timeoutMs: 1 }])[0]?.timeoutMs, 1)
})

test('a later edit sees what an earlier one left, even an emptied file', () => {
  const emptied = parseCatalog([
    {
      id: 'x',
      edits: [
        { file: 'src/b.ts', find: 'limit', replace: '' },
        { file: 'src/b.ts', find: 'limit', replace: 'x' },
      ],
      run: RUN,
    },
  ])
  const { problems } = planCatalog(emptied, (file) => (file === 'src/b.ts' ? 'limit' : undefined), none)
  assert.deepEqual(problems, ['x: its find text occurs 0 times in src/b.ts, not once'])
})

test('a catalog that is not a list of mutants with a run argv is refused', () => {
  for (const bad of [
    {},
    [1],
    [{ id: 'x', file: 'a', find: 'f', replace: 'r' }],
    [{ id: 'x', file: 'a', find: 'f', replace: 'r', run: [] }],
    [{ id: 'x', file: 'a', find: 'f', replace: 'r', tests: ['a.test.ts'] }],
    [{ id: 'x', file: 'a', find: 'f', replace: 'r', run: RUN, typecheck: true }],
    [{ id: 'x', edits: [], run: RUN }],
    [{ id: 'x', edits: [1], run: RUN }],
    [{ id: 1, file: 'a', find: 'f', replace: 'r', run: RUN }],
    [{ id: 'x', file: 'a', find: 'f', replace: 'r', run: RUN, timeoutMs: 0 }],
  ]) {
    assert.throws(() => parseCatalog(bad), /mutations\.mjs/, JSON.stringify(bad))
  }
})

test('each mutant carries the full mutated text of its files; edits apply in order, $ patterns stay literal', () => {
  const catalog = parseCatalog([
    {
      id: 'two-edits',
      edits: [
        { file: 'src/a.ts', find: 'limit = 10', replace: 'limit = $&' },
        { file: 'src/a.ts', find: 'limit = $&', replace: 'limit = 11' },
      ],
      run: RUN,
    },
  ])
  const { mutants, problems } = planCatalog(catalog, read, parseSurvivors('{"two-edits": "kept"}'))
  assert.deepEqual(problems, [])
  assert.deepEqual(mutants, [
    {
      id: 'two-edits',
      files: [{ path: 'src/a.ts', text: SOURCE.replace('10', '11') }],
      command: { argv: RUN, timeoutMs: 300_000, timesUnmutated: 60 },
      retryWhenKilled: true,
    },
  ])
})

test("a mutant's time limit is 60 times its unmutated run, at least 300 s, unless its entry sets one", () => {
  const catalog = parseCatalog([
    { id: 'derived', file: 'src/a.ts', find: '10', replace: '1', run: RUN },
    { id: 'own', file: 'src/a.ts', find: '10', replace: '2', run: RUN, timeoutMs: 5 },
  ])
  const [derived, own] = planCatalog(catalog, read, none).mutants.map((m) => m.command)
  assert.ok(derived !== undefined && own !== undefined)
  assert.deepEqual(own, { argv: RUN, timeoutMs: 5 })
  assert.deepEqual(derived, { argv: RUN, timeoutMs: 300_000, timesUnmutated: 60 })
  // LC-failed-retried's numbers: killed after 425 s, against 12 s unmutated.
  assert.deepEqual(
    [12_000, 1_000, undefined].map((unmutated) => [timeLimit(derived, unmutated), timeLimit(own, unmutated)]),
    [
      [720_000, 5],
      [300_000, 5],
      [300_000, 5],
    ],
  )
})

test('a find text that is gone or occurs twice, a missing file, a path outside and a repeated id are problems', () => {
  const entry = (id: string, file: string, find: string) => ({ id, file, find, replace: 'x', run: RUN })
  const catalog = parseCatalog([
    entry('gone', 'src/a.ts', 'limit = 9'),
    entry('twice', 'src/a.ts', 'export const'),
    entry('missing', 'src/b.ts', 'x'),
    entry('outside', '../other/src/a.ts', 'x'),
    entry('ok', 'src/a.ts', 'limit'),
    entry('ok', 'src/a.ts', 'name'),
  ])
  const { mutants, problems } = planCatalog(catalog, read, none)
  assert.deepEqual(problems, [
    'ok: the id is used twice',
    'gone: its find text occurs 0 times in src/a.ts, not once',
    'twice: its find text occurs 2 times in src/a.ts, not once',
    'missing: src/b.ts does not exist',
    'outside: ../other/src/a.ts is outside the workspace',
  ])
  assert.equal(mutants.length, 2)
  assert.deepEqual(
    planCatalog(parseCatalog([entry('s', 'src/a.ts', 'limit')]), read, parseSurvivors('{"s": "r", "gone": "r"}'))
      .problems,
    ['gone: listed in survivors.json, but there is no such mutant'],
  )
})

function report(outcomes: [string, boolean, boolean?][], extra: Partial<CatalogReport> = {}): CatalogReport {
  const run = (killed: boolean, timedOut: boolean): Run =>
    timedOut
      ? { status: 'timed out', why: [] }
      : killed
        ? { status: 'failed', why: [], failing: [] }
        : { status: 'passed' }
  const ran: Outcome[] = outcomes.map(([id, killed, timedOut = false]) => ({ id, run: run(killed, timedOut) }))
  return {
    problems: [],
    mutants: outcomes.map(([id]) => ({ id, note: `note of ${id}` })),
    result: { baselines: [{ argv: RUN, run: { status: 'passed' } }], outcomes: ran },
    ...extra,
  }
}

test('the survivors must be exactly the listed ones', () => {
  const survivors = parseSurvivors('{"s": "equivalent"}')
  assert.deepEqual(
    judgeCatalog(
      report([
        ['k', true],
        ['s', false],
      ]),
      survivors,
    ),
    {
      worse: [],
      stale: [],
      tightened: survivors,
      migrated: [],
    },
  )
  const verdict = judgeCatalog(
    report([
      ['k', false],
      ['s', true],
    ]),
    survivors,
  )
  assert.deepEqual(verdict.worse, ['k survived: note of k'])
  assert.deepEqual(verdict.stale, ['s: killed now, drop it from survivors.json'])
  assert.deepEqual(verdict.tightened, { allowed: new Map() })
})

test('with one mutant run, a listed one killed is stale and leaves the list', () => {
  const verdict = judgeCatalog(report([['s', true]]), parseSurvivors('{"s": "r"}'))
  assert.deepEqual(verdict.stale, ['s: killed now, drop it from survivors.json'])
  assert.deepEqual(verdict.tightened, { allowed: new Map() })
})

test('a listed mutant timing out twice is not known, so worse; an unlisted one timing out is killed', () => {
  const survivors = parseSurvivors('{"s": "r"}')
  const verdict = judgeCatalog(
    report([
      ['s', true, true],
      ['u', true, true],
    ]),
    survivors,
  )
  assert.deepEqual(verdict.worse, ['s: timed out twice, so whether it survives is not known; run it alone'])
  assert.deepEqual(verdict.tightened, { allowed: new Map([['s', 'r']]) })
})

test('problems and a red baseline fail the step; the survivors list is then kept as it is', () => {
  const survivors = parseSurvivors('{"s": "r"}')
  const red = report([], {
    mutants: [{ id: 's', note: '' }],
    result: { baselines: [{ argv: RUN, run: { status: 'failed', why: ['✖ t'], failing: [] } }], outcomes: [] },
  })
  const verdict = judgeCatalog(red, survivors)
  assert.deepEqual(verdict.worse, [
    'the unmutated run is red: ✖ t, so no mutant ran (each would count as killed): node --test test/a.test.ts',
  ])
  assert.deepEqual(verdict.tightened, survivors)
  const hung = report([], {
    result: { baselines: [{ argv: RUN, run: { status: 'timed out', why: [] } }], outcomes: [] },
  })
  assert.match(judgeCatalog(hung, none).worse[0] ?? '', /timed out twice/)
  const broken = report([], { problems: ['x: its find text occurs 0 times in src/a.ts, not once'] })
  assert.deepEqual(judgeCatalog(broken, none).worse, ['x: its find text occurs 0 times in src/a.ts, not once'])
})

test('survivors.json round-trips in its upstream shape; an empty list is no file; a reason is required', () => {
  const text = '{\n  "a": "why a",\n  "b": "why b"\n}\n'
  assert.equal(serializeSurvivors(parseSurvivors(text)), text)
  assert.equal(serializeSurvivors(parseSurvivors(undefined)), undefined)
  for (const bad of ['[]', '{"a": ""}', '{"a": "  "}', '{"a": 1}']) {
    assert.throws(() => parseSurvivors(bad), /survivors\.json/, bad)
  }
})

test("the runner's report is checked where the step reads it", () => {
  const ran = report([['k', true]])
  assert.deepEqual(parseCatalogReport(JSON.stringify(ran)), ran)
  for (const bad of [
    {},
    { problems: [1], mutants: [], result: ran.result },
    { problems: [], mutants: [1], result: {} },
    { problems: 'x', mutants: [], result: ran.result },
    { problems: [], mutants: 'x', result: ran.result },
  ]) {
    assert.throws(() => parseCatalogReport(JSON.stringify(bad)), /catalog report|mutant result/, JSON.stringify(bad))
  }
})

test("a listed mutant that did not run, being out of --changed's scope, stays on the list and is no finding", () => {
  const ran = report([['k', true]])
  const verdict = judgeCatalog(
    { ...ran, mutants: [...ran.mutants, { id: 's', note: 'note of s' }] },
    parseSurvivors('{"s": "r", "k": "r"}'),
  )
  assert.deepEqual(verdict.worse, [])
  assert.deepEqual(verdict.stale, ['k: killed now, drop it from survivors.json'])
  assert.deepEqual(verdict.tightened, { allowed: new Map([['s', 'r']]) })
})
