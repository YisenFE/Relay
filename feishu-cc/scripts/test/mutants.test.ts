import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseResult,
  readPlan,
  runPlan,
  timeLimit,
  type Bench,
  type Command,
  type Mutant,
  type Run,
} from '../src/mutants.ts'
import { Where } from '../src/parse.ts'

const TESTS: Command = { argv: ['node', '--test'], timeoutMs: 1000 }
const PACK: Command = { argv: ['node', '--test', 'pack'], timeoutMs: 1000, events: '.e' }
const PASSED: Run = { status: 'passed' }
const killed = (why = '✖ a test'): Run => ({ status: 'failed', why: [why], failing: ['test/a.test.ts'] })
const SLOW: Run = { status: 'timed out', why: ['timed out'] }

/**
 * Each copy is a map of written files; `answer` decides each run from the files written into its copy. Each run takes
 * `takesMs` of the bench's clock.
 */
class FakeBench implements Bench {
  readonly copies = new Map<string, Map<string, string>>()
  readonly runs: { copy: string; argv: string; files: string[]; timeoutMs: number }[] = []
  readonly lines: string[] = []
  private readonly answer: (files: Map<string, string>, command: Command, nth: number) => Run
  private readonly takesMs: (files: Map<string, string>, nth: number) => number
  private clock = 0

  constructor(
    answer: (files: Map<string, string>, command: Command, nth: number) => Run,
    takesMs: (files: Map<string, string>, nth: number) => number = () => 1,
  ) {
    this.answer = answer
    this.takesMs = takesMs
  }

  copy(index: number): Promise<string> {
    const name = `copy${String(index)}`
    this.copies.set(name, new Map())
    return Promise.resolve(name)
  }

  reset(copy: string): Promise<void> {
    this.copies.get(copy)?.clear()
    return Promise.resolve()
  }

  write(copy: string, path: string, text: string): Promise<void> {
    this.copies.get(copy)?.set(path, text)
    return Promise.resolve()
  }

  async exec(copy: string, command: Command): Promise<Run> {
    const files = this.copies.get(copy) ?? new Map<string, string>()
    const key = [...files.values()].join()
    const nth = this.runs.filter((r) => r.files.join() === key && r.argv === command.argv.join(' ')).length
    this.runs.push({ copy, argv: command.argv.join(' '), files: [...files.values()], timeoutMs: command.timeoutMs })
    await Promise.resolve()
    this.clock += this.takesMs(files, nth)
    return this.answer(files, command, nth)
  }

  now(): number {
    return this.clock
  }

  log(line: string): void {
    this.lines.push(line)
  }
}

const mutant = (id: string, retryWhenKilled = false, command = TESTS): Mutant => ({
  id,
  files: [{ path: 'src/a.ts', text: id }],
  command,
  retryWhenKilled,
})

/** Kills every mutant whose text starts with 'k'. */
const killsK = (files: Map<string, string>): Run =>
  files.get('src/a.ts')?.startsWith('k') === true ? killed() : PASSED

test('each command runs once unmutated, then every mutant in a fresh copy; a failing command kills it', async () => {
  const bench = new FakeBench(killsK)
  const result = await runPlan({ copies: 1, mutants: [mutant('k1'), mutant('s1', false, PACK)] }, bench)
  assert.deepEqual(result, {
    baselines: [
      { argv: TESTS.argv, run: PASSED },
      { argv: PACK.argv, run: PASSED },
    ],
    outcomes: [
      { id: 'k1', run: killed() },
      { id: 's1', run: PASSED },
    ],
  })
  assert.deepEqual(
    bench.runs.map((r) => r.files),
    [[], [], ['k1'], ['s1']],
  )
  assert.deepEqual(
    bench.runs.map((r) => r.timeoutMs),
    [1000, 1000, 1000, 1000],
  )
  assert.ok(bench.lines.includes('## k1: tests failed'))
  assert.ok(bench.lines.includes('## s1: tests passed'))
})

test('a baseline red twice stops the run before any mutant, since every mutant would count as killed', async () => {
  const bench = new FakeBench((files) => (files.size === 0 ? killed('✖ broken') : PASSED))
  const result = await runPlan({ copies: 2, mutants: [mutant('a'), mutant('b')] }, bench)
  assert.deepEqual(result.outcomes, [])
  assert.deepEqual(result.baselines, [{ argv: TESTS.argv, run: killed('✖ broken') }])
  assert.deepEqual(
    bench.runs.map((r) => r.files),
    [[], []],
  )
  assert.deepEqual(bench.lines, [
    '[baseline] failed once, runs again: ✖ broken (node --test)',
    '[baseline] RED twice: node --test',
  ])
})

test('an unmutated run that fails once runs again, says so, and the mutants run when the second passes', async () => {
  const bench = new FakeBench((files, _, nth) =>
    files.size === 0 && nth === 0 ? killed('✖ under load') : killsK(files),
  )
  const result = await runPlan({ copies: 1, mutants: [mutant('k1'), mutant('s1')] }, bench)
  assert.deepEqual(result, {
    baselines: [{ argv: TESTS.argv, run: PASSED }],
    outcomes: [
      { id: 'k1', run: killed() },
      { id: 's1', run: PASSED },
    ],
  })
  assert.deepEqual(
    bench.runs.map((r) => r.files),
    [[], [], ['k1'], ['s1']],
  )
  assert.deepEqual(bench.lines.slice(0, 2), [
    '[baseline] failed once, runs again: ✖ under load (node --test)',
    '[baseline] green, each mutant may take 1 s: node --test',
  ])
})

test('mutants share the copies, one at a time each, and come out in plan order', async () => {
  const bench = new FakeBench(killsK)
  const ids = ['k1', 's1', 'k2', 's2', 's3']
  const result = await runPlan({ copies: 3, mutants: ids.map((id) => mutant(id)) }, bench)
  assert.deepEqual(
    result.outcomes.map((o) => o.id),
    ids,
  )
  assert.deepEqual([...bench.copies.keys()], ['copy0', 'copy1', 'copy2'])
  assert.equal(new Set(bench.runs.slice(1).map((r) => r.copy)).size, 3)
})

test('no more copies than mutants, at least one, and none at all for an empty plan', async () => {
  const one = new FakeBench(killsK)
  await runPlan({ copies: 8, mutants: [mutant('a')] }, one)
  assert.deepEqual([...one.copies.keys()], ['copy0'])
  const zero = new FakeBench(killsK)
  await runPlan({ copies: 0, mutants: [mutant('a')] }, zero)
  assert.deepEqual([...zero.copies.keys()], ['copy0'])
  const none = new FakeBench(killsK)
  assert.deepEqual(await runPlan({ copies: 4, mutants: [] }, none), { baselines: [], outcomes: [] })
  assert.equal(none.copies.size, 0)
})

test('a run cut off at its limit runs once more; timing out twice is its own outcome, and says so', async () => {
  const once = new FakeBench((files, _, nth) => (files.size > 0 && nth === 0 ? SLOW : PASSED))
  assert.deepEqual((await runPlan({ copies: 1, mutants: [mutant('a')] }, once)).outcomes, [{ id: 'a', run: PASSED }])
  const twice = new FakeBench((files) => (files.size > 0 ? SLOW : PASSED))
  assert.deepEqual((await runPlan({ copies: 1, mutants: [mutant('a')] }, twice)).outcomes, [{ id: 'a', run: SLOW }])
  assert.ok(twice.lines.includes('## a: timed out twice'))
  const baseline = new FakeBench((files, _, nth) => (files.size === 0 && nth === 0 ? SLOW : PASSED))
  assert.equal((await runPlan({ copies: 1, mutants: [mutant('a')] }, baseline)).outcomes.length, 1)
})

test('a killed mutant that is expected to survive runs once more; any other kill stands at once', async () => {
  const flaky = (files: Map<string, string>, _: Command, nth: number): Run =>
    files.size > 0 && nth === 0 ? killed() : PASSED
  const listed = new FakeBench(flaky)
  assert.deepEqual((await runPlan({ copies: 1, mutants: [mutant('a', true)] }, listed)).outcomes[0]?.run, PASSED)
  const unlisted = new FakeBench(flaky)
  assert.deepEqual((await runPlan({ copies: 1, mutants: [mutant('a')] }, unlisted)).outcomes[0]?.run, killed())
  assert.equal(unlisted.runs.length, 2)
})

test("the time limit is the command's own, or a multiple of the unmutated run's time when that is longer", () => {
  const scaled = (timeoutMs: number, timesUnmutated: number): Command => ({ ...TESTS, timeoutMs, timesUnmutated })
  const cases: [Command, number | undefined, number][] = [
    [TESTS, 50_000, 1000], // a fixed limit stays whatever the unmutated run took
    [scaled(1000, 60), undefined, 1000], // no unmutated time yet: the unmutated run itself, and the first time
    [scaled(1000, 60), 12_000, 720_000],
    [scaled(300_000, 60), 1000, 300_000], // the multiple below the floor
    [scaled(1000, 3), 333.4, 1001], // rounded up to the millisecond
    [scaled(1000, 60), 0, 1000],
  ]
  for (const [command, unmutated, limit] of cases)
    assert.equal(timeLimit(command, unmutated), limit, JSON.stringify({ command, unmutated }))
})

test("each mutant's limit comes from the unmutated run of its own command; the unmutated runs keep the fixed one", async () => {
  const slow: Command = { ...TESTS, timeoutMs: 100, timesUnmutated: 10 }
  const quick: Command = { ...PACK, timeoutMs: 100, timesUnmutated: 10 }
  // Unmutated: the first command's run takes 120, the others 5; a mutant's run takes 1.
  const bench = new FakeBench(killsK, (files) => (files.size > 0 ? 1 : bench.runs.length === 1 ? 120 : 5))
  await runPlan({ copies: 1, mutants: [mutant('a', false, slow), mutant('b', false, quick), mutant('c')] }, bench)
  assert.deepEqual(
    bench.runs.map((r) => [r.files.join(), r.timeoutMs]),
    [
      ['', 100],
      ['', 100],
      ['', 1000],
      ['a', 1200],
      ['b', 100],
      ['c', 1000],
    ],
  )
  assert.ok(bench.lines.includes('[baseline] green, each mutant may take 2 s: node --test'), bench.lines.join('\n'))
})

test('an unmutated run that timed out once sets the limit by the run that counted', async () => {
  const command: Command = { ...TESTS, timeoutMs: 100, timesUnmutated: 10 }
  const bench = new FakeBench(
    (files, _, nth) => (files.size === 0 && nth === 0 ? SLOW : PASSED),
    (files, nth) => (files.size === 0 && nth === 0 ? 100 : 20),
  )
  await runPlan({ copies: 1, mutants: [mutant('a', false, command)] }, bench)
  assert.deepEqual(
    bench.runs.map((r) => r.timeoutMs),
    [100, 100, 200],
  )
})

test('a plan and a result cross the process boundary as JSON and are checked where they are read', () => {
  const where = new Where('the mutant plan')
  const scaled = { ...TESTS, timesUnmutated: 60 }
  const plan = { copies: 2, mutants: [mutant('a', true), mutant('b', false, PACK), mutant('c', false, scaled)] }
  assert.deepEqual(readPlan(JSON.parse(JSON.stringify(plan)), where), plan)
  const result = {
    baselines: [{ argv: TESTS.argv, run: PASSED }],
    outcomes: [
      { id: 'a', run: killed() },
      { id: 'b', run: SLOW },
    ],
  }
  assert.deepEqual(parseResult(JSON.stringify(result)), result)
  for (const bad of [
    { copies: 0, mutants: [] },
    { copies: 1.5, mutants: [] },
    { copies: 1, mutants: {} },
    { copies: 1, mutants: [{ ...mutant('a'), retryWhenKilled: 'yes' }] },
    { copies: 1, mutants: [{ ...mutant('a'), files: [{ path: 1, text: '' }] }] },
    { copies: 1, mutants: [{ ...mutant('a'), command: { argv: [1], timeoutMs: 1 } }] },
    { copies: 1, mutants: [{ ...mutant('a'), command: { argv: ['node'], timeoutMs: 0 } }] },
    { copies: 1, mutants: [{ ...mutant('a'), command: { argv: ['node'], timeoutMs: 1, timesUnmutated: 0 } }] },
    [],
  ]) {
    assert.throws(() => readPlan(bad, where), /the mutant plan/, JSON.stringify(bad))
  }
  for (const bad of [
    { baselines: [{ argv: [], run: { status: 'ok' } }], outcomes: [] },
    { baselines: [], outcomes: [{ id: 'a', run: { status: 'failed', why: [1], failing: [] } }] },
    { baselines: [], outcomes: [{ id: 'a', run: { status: 'failed', why: [] } }] },
    { baselines: [] },
  ]) {
    assert.throws(() => parseResult(JSON.stringify(bad)), /the mutant result/, JSON.stringify(bad))
  }
})
