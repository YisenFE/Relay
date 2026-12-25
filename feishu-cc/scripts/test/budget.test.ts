import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BUDGET_VARIABLE,
  catalogShare,
  GATE_NICE,
  lowerPriority,
  processBudget,
  withConcurrency,
  withinBudget,
} from '../src/budget.ts'
import { parseGateConfig } from '../src/gate-config.ts'

const parse = (gate: unknown) => parseGateConfig(JSON.stringify(gate), 'packages/a/quality/gate.json')
const concurrency = (flags: readonly string[]) => flags.filter((f) => f.startsWith('--test-concurrency='))

test('the budget is half the cores, at least one, unless the variable names a number of processes up to the cores', () => {
  assert.equal(processBudget(undefined, 18), 9)
  assert.equal(processBudget(undefined, 7), 3)
  assert.equal(processBudget(undefined, 1), 1)
  assert.equal(processBudget('18', 18), 18)
  assert.equal(processBudget('4', 18), 4)
  assert.equal(processBudget('1', 18), 1)
  assert.equal(processBudget('1', 1), 1)
  // More than the cores never helps, and past 2^32 - 1 node's test runner stops with ERR_OUT_OF_RANGE.
  for (const bad of ['0', '-2', '1.5', 'all', '', '19', '4294967296', '99999999999999999999'])
    assert.equal(
      processBudget(bad, 18),
      `${BUDGET_VARIABLE}=${bad}: must be a whole number of test processes from 1 to 18, the cores of this machine`,
    )
  assert.equal(
    processBudget('2', 1),
    `${BUDGET_VARIABLE}=2: must be a whole number of test processes from 1 to 1, the cores of this machine`,
  )
})

test("within the budget, a workspace's mutants and its second look run at most that many test files at once", () => {
  // The kernel's settings: 4 workers, each mutant's tests 4 files at a time, 16 at once.
  const kernel = parse({
    mutator: {
      workers: 4,
      run: { flags: ['--test-concurrency=4'] },
      confirm: { flags: ['--test-timeout=1', '--test-concurrency=4'] },
    },
  })
  const nine = withinBudget(kernel, 9)
  assert.equal(nine.mutator.workers, 4) // workers kept, each run takes fewer files: a run's tail leaves its slots idle
  assert.deepEqual(concurrency(nine.mutator.run.flags), ['--test-concurrency=2'])
  assert.deepEqual(nine.mutator.confirm?.flags, ['--test-timeout=1', '--test-concurrency=2'])
  // More workers than the budget: one file each, as many workers as the budget.
  const many = withinBudget(parse({ mutator: { workers: 12 } }), 9)
  assert.equal(many.mutator.workers, 9)
  assert.deepEqual(concurrency(many.mutator.run.flags), ['--test-concurrency=1'])
  // Settings already within it are kept as they are.
  const small = withinBudget(parse({ mutator: { workers: 2 } }), 9)
  assert.equal(small.mutator.workers, 2)
  assert.deepEqual(concurrency(small.mutator.run.flags), ['--test-concurrency=1'])
  assert.deepEqual(withinBudget(kernel, 16).mutator, kernel.mutator)
})

test('within the budget, the test step runs at most that many test files at once, fewer when the workspace says so', () => {
  assert.deepEqual(concurrency(withinBudget(parse({}), 9).test.flags), ['--test-concurrency=9'])
  assert.deepEqual(concurrency(withinBudget(parse({ test: { flags: ['--test-concurrency=2'] } }), 9).test.flags), [
    '--test-concurrency=2',
  ])
  assert.deepEqual(concurrency(withinBudget(parse({ test: { flags: ['--test-concurrency=12'] } }), 9).test.flags), [
    '--test-concurrency=9',
  ])
  // Everything else of the config stays.
  const config = parse({
    node: ['--conditions=x'],
    catalog: true,
    test: { flags: ['--test-force-exit'], exclude: { 'test/a.test.ts': 'why' } },
  })
  const limited = withinBudget(config, 9)
  assert.deepEqual({ ...limited, test: config.test, mutator: config.mutator }, config)
  assert.deepEqual(limited.test.flags, ['--test-force-exit', '--test-concurrency=9'])
  assert.deepEqual(limited.test.exclude, config.test.exclude)
})

test("the catalog's copies share the budget: each mutant's tests take the budget's share of the copies, at least one file", () => {
  assert.equal(catalogShare(9, 4), 2)
  assert.equal(catalogShare(18, 4), 4)
  assert.equal(catalogShare(2, 2), 1)
  assert.equal(catalogShare(1, 1), 1)
  assert.equal(catalogShare(1, 4), 1)
})

test("a catalog mutant's node --test command gets the share as its concurrency; any other command is left as it is", () => {
  const run = ['node', '--conditions=x', '--test', '--test-timeout=30000', 'test/a.test.ts']
  assert.deepEqual(withConcurrency(run, 2), [
    'node',
    '--conditions=x',
    '--test-concurrency=2',
    '--test',
    '--test-timeout=30000',
    'test/a.test.ts',
  ])
  assert.deepEqual(withConcurrency(['/usr/local/bin/node', '--test', 'a.js'], 3), [
    '/usr/local/bin/node',
    '--test-concurrency=3',
    '--test',
    'a.js',
  ])
  // Its own concurrency, when smaller, stays; a larger one is lowered to the share.
  assert.deepEqual(withConcurrency(['node', '--test-concurrency=1', '--test', 'a.js'], 2), [
    'node',
    '--test-concurrency=1',
    '--test',
    'a.js',
  ])
  assert.deepEqual(withConcurrency(['node', '--test-concurrency=8', '--test', 'a.js'], 2), [
    'node',
    '--test-concurrency=2',
    '--test',
    'a.js',
  ])
  // Written apart, as node also reads it, it is lowered the same way.
  assert.deepEqual(withConcurrency(['node', '--test-concurrency', '8', '--test', 'a.js'], 2), [
    'node',
    '--test-concurrency=2',
    '--test',
    'a.js',
  ])
  assert.deepEqual(withConcurrency(['node', '--test', '--test-concurrency', '1', 'a.js'], 2), [
    'node',
    '--test-concurrency=1',
    '--test',
    'a.js',
  ])
  // node takes 0 as no limit: a value that is not a whole number from 1 gets the share, as does a flag with no value.
  for (const own of [
    ['--test-concurrency=0'],
    ['--test-concurrency', '0'],
    ['--test-concurrency=1.5'],
    ['--test-concurrency'],
  ])
    assert.deepEqual(
      withConcurrency(['node', '--test', 'a.js', ...own], 2),
      ['node', '--test-concurrency=2', '--test', 'a.js'],
      own.join(' '),
    )
  // node takes the last of several: so does the gate.
  assert.deepEqual(withConcurrency(['node', '--test-concurrency=1', '--test-concurrency', '8', '--test', 'a.js'], 2), [
    'node',
    '--test-concurrency=2',
    '--test',
    'a.js',
  ])
  assert.deepEqual(withConcurrency(['node', '--test-concurrency=8', '--test-concurrency=1', '--test', 'a.js'], 2), [
    'node',
    '--test-concurrency=1',
    '--test',
    'a.js',
  ])
  assert.deepEqual(withConcurrency(['node', 'build.js'], 2), ['node', 'build.js'])
  assert.deepEqual(withConcurrency(['npm', 'test', '--test'], 2), ['npm', 'test', '--test'])
  assert.deepEqual(withConcurrency(run, undefined), run)
})

test('the gate lowers its own priority, never raises it, and runs on when it cannot', () => {
  const calls: number[] = []
  const os = (now: number, refuse = false) => ({
    getPriority: () => now,
    setPriority: (p: number) => {
      if (refuse) throw new Error('EACCES')
      calls.push(p)
    },
  })
  const said: string[] = []
  const say = (line: string) => void said.push(line)
  lowerPriority(os(0), say)
  assert.deepEqual(calls, [GATE_NICE])
  lowerPriority(os(19), say) // already lower: raising it would need privileges
  lowerPriority(os(GATE_NICE), say)
  assert.deepEqual(calls, [GATE_NICE])
  assert.deepEqual(said, [])
  lowerPriority(os(0, true), say)
  assert.deepEqual(said, [`could not lower the gate's priority to ${String(GATE_NICE)} (EACCES); it runs at 0`])
})
