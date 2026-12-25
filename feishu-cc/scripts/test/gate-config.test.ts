import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mutatorCommand, nodeTestArgs, parseGateConfig, testFiles, skipProblems } from '../src/gate-config.ts'

const SOURCE = 'packages/a/quality/gate.json'
const escaped = (text: string): string => text.replaceAll(/[\\^$.*+?()[\]{}|]/g, '\\$&')
const parse = (config: unknown): ReturnType<typeof parseGateConfig> => parseGateConfig(JSON.stringify(config), SOURCE)

const KERNEL = {
  typecheck: 'test/tsconfig.json',
  node: ['--conditions=dreamux-source'],
  catalog: true,
  test: {
    exclude: { 'test/tarball.test.ts': 'packs and installs' },
    skip: { 'R11e heap': 'heap under coverage' },
    uncounted: { 'test/k.test.ts > R8a': 'fails on purpose' },
  },
  mutator: {
    workers: 3,
    run: { flags: ['--test-force-exit'], exclude: { 'test/types.test.ts': 'tsc cannot see the worker' } },
    confirm: { flags: ['--test-timeout=30000'], exclude: { 'test/tarball.test.ts': 'packaging only' } },
  },
}

test('a workspace without quality/gate.json gets the defaults: no catalog, four mutants at a time, one test file each', () => {
  const config = parseGateConfig(undefined, SOURCE)
  assert.deepEqual(config.typecheck, [{ project: '.' }])
  assert.deepEqual(config.node, [])
  assert.equal(config.catalog, false)
  assert.deepEqual(config.outside, new Map())
  const empty = { flags: [], exclude: new Map(), skip: new Map() }
  assert.deepEqual(config.test, { ...empty, uncounted: new Map() })
  assert.deepEqual(config.mutator, {
    workers: 4,
    run: { ...empty, flags: ['--test-concurrency=1'] },
    confirm: undefined,
  })
})

test("a mutant's run and confirm run one test file at a time unless the workspace sets a concurrency", () => {
  const config = parse({
    mutator: { run: { flags: ['--test-force-exit'] }, confirm: { flags: ['--test-concurrency=3'] } },
  })
  assert.deepEqual(config.mutator.run.flags, ['--test-force-exit', '--test-concurrency=1'])
  assert.deepEqual(config.mutator.confirm?.flags, ['--test-concurrency=3'])
  assert.deepEqual(parse({ test: {} }).test.flags, [])
})

test('code outside src/ and test/ is listed by path with a reason, and never a path the gates measure', () => {
  assert.deepEqual(parse({ outside: { 'hooks/': 'wiring only' } }).outside, new Map([['hooks/', 'wiring only']]))
  for (const [path, problem] of [
    ['src/vendor/', 'is under src/ or test/'],
    ['test', 'is under src/ or test/'],
    ['../kernel/', 'must be a path inside the workspace'],
    ['/etc/', 'must be a path inside the workspace'],
    ['./dev/', 'must be a path inside the workspace'],
  ] as const) {
    assert.throws(
      () => parse({ outside: { [path]: 'r' } }),
      new RegExp(`outside\\.${escaped(path)}: ${escaped(problem)}`),
      path,
    )
  }
  assert.throws(() => parse({ outside: { 'dev/': ' ' } }), /outside\.dev\/: must not be empty/)
})

test('every field reads back, each left-out and uncounted test with its reason', () => {
  const config = parse(KERNEL)
  assert.deepEqual(config.typecheck, [{ project: 'test/tsconfig.json' }])
  // Several tsc projects: a workspace whose files do not all type-check under one set of options.
  assert.deepEqual(parse({ typecheck: ['build.json'] }).typecheck, [{ project: 'build.json' }])
  assert.deepEqual(parse({ typecheck: ['.', 'tsconfig.claude-code.json'] }).typecheck, [
    { project: '.' },
    { project: 'tsconfig.claude-code.json' },
  ])
  // A project that needs a file the repository does not hold, such as declarations a local tool writes.
  const needing = { project: 'tsconfig.cc.json', needs: '.cc/types/index.d.ts', reason: 'written by npm run types' }
  assert.deepEqual(parse({ typecheck: ['.', needing] }).typecheck, [{ project: '.' }, needing])
  assert.deepEqual(config.node, ['--conditions=dreamux-source'])
  assert.equal(config.catalog, true)
  assert.deepEqual(config.test.exclude, new Map([['test/tarball.test.ts', 'packs and installs']]))
  assert.deepEqual(config.test.skip, new Map([['R11e heap', 'heap under coverage']]))
  assert.deepEqual(config.test.uncounted, new Map([['test/k.test.ts > R8a', 'fails on purpose']]))
  assert.equal(config.mutator.workers, 3)
  assert.deepEqual(config.mutator.run.flags, ['--test-force-exit', '--test-concurrency=1'])
  assert.deepEqual(config.mutator.confirm?.exclude, new Map([['test/tarball.test.ts', 'packaging only']]))
})

test('a malformed config is refused, naming the workspace file and the key', () => {
  for (const [bad, where] of [
    [[], 'must be an object'],
    [{ typecheck: '' }, 'typecheck: must not be empty'],
    [{ typecheck: 1 }, 'typecheck: must be a string, or an array of them'],
    [{ typecheck: [] }, 'typecheck: must name at least one tsc project'],
    [{ typecheck: ['.', ' '] }, 'typecheck[1]: must not be empty'],
    [{ typecheck: ['a.json', 'a.json'] }, 'typecheck[1]: a.json is listed twice'],
    [{ typecheck: ['a.json', { project: 'a.json', needs: 'x', reason: 'y' }] }, 'typecheck[1]: a.json is listed twice'],
    [{ typecheck: [{ project: 'a.json' }] }, 'typecheck[0].needs: must be a string'],
    [{ typecheck: [{ project: 'a.json', needs: 'x' }] }, 'typecheck[0].reason: must be a string'],
    [{ typecheck: [{ project: 'a.json', needs: 'x', reason: ' ' }] }, 'typecheck[0].reason: must not be empty'],
    [{ typecheck: [{ project: 'a.json', needs: 'x', reason: 'y', when: 1 }] }, 'typecheck[0]: "when": not a key'],
    [{ typecheck: [1] }, 'typecheck[0]: must be a string, or an object with project, needs and reason'],
    [{ typecheck: [null] }, 'typecheck[0]: must be a string, or an object with project, needs and reason'],
    [{ typecheck: [['a.json']] }, 'typecheck[0]: must be a string, or an object with project, needs and reason'],
    [{ node: '--conditions=x' }, 'node: must be an array'],
    [{ node: [1] }, 'node[0]: must be a string'],
    [{ catalog: 'yes' }, 'catalog: must be true or false'],
    [{ test: { exclude: { 'test/a.test.ts': '' } } }, 'test.exclude.test/a.test.ts: must not be empty'],
    [{ test: { skip: ['R11e'] } }, 'test.skip: must be an object'],
    [{ mutator: { workers: 0 } }, 'mutator.workers: must be an integer of at least 1'],
    [{ mutator: { workers: 1.5 } }, 'mutator.workers'],
    [{ mutator: { confirm: 1 } }, 'mutator.confirm: must be an object'],
  ] as const) {
    assert.throws(() => parse(bad), new RegExp(`^Error: ${escaped(SOURCE)}.*${escaped(where)}`), JSON.stringify(bad))
  }
  assert.throws(() => parseGateConfig('{', SOURCE), /packages\/a\/quality\/gate\.json: is not JSON/)
})

test('a misspelt key fails wherever it is nested, naming the keys the gate reads there', () => {
  assert.throws(() => parse({ tests: {} }), /gate\.json: "tests": not a key the gate reads \(it reads typecheck, node/)
  assert.throws(
    () => parse({ mutator: { wokers: 2 } }),
    /gate\.json mutator: "wokers": not a key .*workers, run, confirm/,
  )
  assert.throws(() => parse({ mutator: { run: { exclud: {} } } }), /gate\.json mutator\.run: "exclud"/)
  assert.throws(() => parse({ mutator: { confirm: { confrim: {} } } }), /gate\.json mutator\.confirm: "confrim"/)
  assert.throws(() => parse({ mutator: { run: { uncounted: {} } } }), /mutator\.run: "uncounted"/)
})

test('a node flag that selects, reruns or reports tests is refused, in node and in every run', () => {
  for (const flag of [
    '--test-skip-pattern=R11e',
    '--test-name-pattern=x',
    '--test-only',
    '--test-shard=1/2',
    '--test-rerun-failures=f',
    '--test-reporter=dot',
    '--test-coverage-exclude=src/**',
    '--experimental-test-tag-filter=a',
    '--test-timeout',
  ]) {
    assert.throws(() => parse({ node: [flag] }), /node: .* the gate passes only --conditions/, flag)
    assert.throws(() => parse({ test: { flags: [flag] } }), /test\.flags/, flag)
    assert.throws(() => parse({ mutator: { run: { flags: [flag] } } }), /mutator\.run\.flags/, flag)
  }
  const allowed = ['--conditions=dreamux-source', '--test-timeout=30000', '--test-concurrency=4', '--test-force-exit']
  assert.deepEqual(parse({ node: allowed }).node, allowed)
})

test('a --test-concurrency below 1 is refused: node takes 0 as no limit, which would leave the budget behind', () => {
  for (const flag of [
    '--test-concurrency=0',
    '--test-concurrency=00',
    '--test-concurrency=07',
    '--test-concurrency=-1',
  ]) {
    assert.throws(
      () => parse({ test: { flags: [flag] } }),
      /test\.flags: .* --test-concurrency=<n> \(at least 1\)/,
      flag,
    )
    assert.throws(() => parse({ mutator: { confirm: { flags: [flag] } } }), /mutator\.confirm\.flags/, flag)
  }
  assert.deepEqual(parse({ test: { flags: ['--test-concurrency=10'] } }).test.flags, ['--test-concurrency=10'])
})

test('the test files are the matches minus the excluded ones; excluding a file that is not there is an error', () => {
  const run = parse({ test: { exclude: { 'test/b.test.ts': 'r', 'test/gone.test.ts': 'r' } } }).test
  assert.deepEqual(testFiles(['test/a.test.ts', 'test/b.test.ts'], run), {
    files: ['test/a.test.ts'],
    findings: ['excludes test/gone.test.ts, which does not exist'],
  })
})

test('node gets the workspace flags, then the run flags, then each skip as an exact name, then --test', () => {
  const config = parse({
    node: ['--conditions=src'],
    test: { flags: ['--test-force-exit'], skip: { 'R11e (heap) a.b': 'r' } },
  })
  assert.deepEqual(nodeTestArgs(config, config.test, ['test/a.test.ts']), [
    '--conditions=src',
    '--test-force-exit',
    '--test-skip-pattern=^R11e \\(heap\\) a\\.b$',
    '--test',
    'test/a.test.ts',
  ])
})

test('a skip names exactly one test, declared once and never as a suite, quoted in any of the three ways', () => {
  const run = parse({
    test: {
      skip: { 'R11e heap': 'r', 'R12 gone': 'r', 'R13 back': 'r', 'a suite': 'r', twice: 'r', 'R14 (only)': 'r' },
    },
  }).test
  const sources = [
    "test('R11e heap', () => {})\ndescribe('a suite', () => {})\nit('twice', () => {})",
    "test(`R13 back`)\ntest.skip('twice', () => {})\ntest('R14 (only)', { timeout: 1 }, () => {})",
  ]
  assert.deepEqual(skipProblems(run, sources), [
    'names "R12 gone", which no test file declares',
    'names "a suite", a suite: node would drop all its tests; skip each by name, with its reason',
    'names "twice", which 2 tests declare: node would drop them all',
  ])
})

test("mutator's test command starts the run's watchdog, runs the tests named to them, and after a failure prints it and may run them again", () => {
  const config = parse({ mutator: { run: { skip: { "it's slow": 'r' } } } })
  const scripts = {
    hook: '/repo/hook.ts',
    watchdog: '/my repo/watchdog.ts',
    firstFailure: '/repo/first.ts',
    afterFailure: '/repo/after.ts',
  }
  const tests =
    "sh -c 'FEISHU_CC_TEST_RUNNER=$$ exec \"$@\"' sh node --preserve-symlinks --preserve-symlinks-main --import=/repo/hook.ts --import=/repo/first.ts --test-concurrency=1 '--test-skip-pattern=^it'\\''s slow$' --test 'test/a b.test.ts'"
  assert.equal(
    mutatorCommand(config, ['test/a b.test.ts'], scripts, '/ws/target/notes log'),
    [
      "node '/my repo/watchdog.ts' start $$ $PPID",
      'failure="${TMPDIR:-/tmp}/feishu-cc-first-failure-$$"',
      'rm -f "$failure"',
      'export FEISHU_CC_FIRST_FAILURE="$failure"',
      `run_tests() { ${tests}; }`,
      'run_tests || { node /repo/after.ts first $? "$failure" \'/ws/target/notes log\' && { run_tests || node /repo/after.ts again $? "$failure" \'/ws/target/notes log\'; }; }',
    ].join('; '),
  )
})
