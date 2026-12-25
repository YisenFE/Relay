// npm run check end to end: the real entry points in scratch repositories, with the real tools where the behaviour
// under test is theirs (node's test runner, oxlint, the quality tools through scripts/tool-view.py).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseCatalogReport } from '../src/catalog.ts'
import { mutatorCommand, parseGateConfig } from '../src/gate-config.ts'
import { parseResult } from '../src/mutants.ts'
import { parseRecords } from '../src/tests.ts'

const REPO = fileURLToPath(new URL('../..', import.meta.url))
const roots: string[] = []
after(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

function scratch(name: string): string {
  const root = mkdtempSync(join(tmpdir(), `feishu-cc-${name}-`))
  roots.push(root)
  return root
}

function put(root: string, files: Record<string, string>): void {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
}

/** A repository with this check's sources, the installed tools, and one workspace whose source is `source`. */
function repository(source: string, extra: Record<string, string> = {}): string {
  const root = scratch('check')
  cpSync(join(REPO, 'scripts/src'), join(root, 'scripts/src'), { recursive: true, dereference: true })
  for (const file of ['scripts/tool-view.py', 'scripts/quality-tools.txt']) cpSync(join(REPO, file), join(root, file))
  symlinkSync(join(REPO, '.tools'), join(root, '.tools'))
  put(root, {
    'package.json': JSON.stringify({ type: 'module', workspaces: ['ws'] }),
    'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }),
    'ws/package.json': JSON.stringify({ type: 'module' }),
    'ws/src/index.ts': source,
    'ws/test/index.test.ts':
      "import { test } from 'node:test'\nimport { used } from '../src/index.ts'\ntest('used', () => { used() })\n",
    // The copied check and tools run the gate; they are not code of this repository.
    '.gitignore': 'node_modules/\ncoverage/\n.metrics/\n/scripts/\n/.tools\n',
    ...extra,
  })
  // The gate lists the files as git does.
  spawnSync('git', ['init', '-q'], { cwd: root })
  return root
}

function run(
  root: string,
  script: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = {},
): { status: number | null; output: string } {
  // Without NODE_TEST_CONTEXT, which this test process sets: a child node --test that inherits it runs no test files.
  const { NODE_TEST_CONTEXT: _, ...inherited } = process.env
  const result = spawnSync(process.execPath, [join(root, script), ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...inherited, ...env },
  })
  return { status: result.status, output: result.stdout + result.stderr }
}

const check = (root: string, ...args: string[]) => run(root, 'scripts/src/main/check.ts', args)

/** An empty notes file for mutator's test command, as the mutator step leaves it (mutator-step.ts). */
function notesIn(root: string): string {
  const notes = join(root, 'notes.log')
  writeFileSync(notes, '')
  return notes
}

const COVERED = 'export function used(): number {\n  return 1\n}\n'

/** A test file that fails the first time it runs in a worker of mutator, and passes after: a flaky test. */
const FLAKY =
  "import assert from 'node:assert'\nimport { existsSync, writeFileSync } from 'node:fs'\nimport { test } from 'node:test'\n" +
  "test('flaky', () => {\n  const marker = process.env['FLAKY_MARKER'] ?? ''\n" +
  "  if (!process.cwd().includes('/mutation-workers/') || existsSync(marker)) return\n" +
  "  writeFileSync(marker, '')\n  assert.fail('fails once')\n})\n"

test('a passing run exits 0 and prints the summary; the tool view is measured with the real tools', () => {
  const { status, output } = check(repository(COVERED), 'lockfile', 'coverage')
  assert.equal(status, 0, output)
  for (const name of ['lockfile', 'tools', 'measured', 'test', 'coverage'])
    assert.match(output, new RegExp(`pass {2}${name}`))
})

test('the mutator step runs real mutator, then the second look in copies, and judges a survivor', () => {
  const source = 'export function used(n: number): number {\n  return n > 1 ? 1 : 0\n}\n'
  const root = repository(source)
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'))
  // The test calls `used` but asserts nothing about the boundary, so `>` -> `>=` survives.
  const { status, output } = check(root, 'mutator')
  assert.equal(status, 1, output)
  assert.match(output, /mutator: ws: second look: 0 of \d+ survivors killed in a full copy/)
  assert.match(output, /mutator: survived: src\/index\.ts used > -> >= in `return n > 1 \? 1 : 0`/)
})

test("mutator's unmutated run that fails in its worker names its first failed test last, runs once more, and is noted", () => {
  const slow = Object.fromEntries(
    ['b', 'c', 'd', 'e', 'f', 'g', 'h'].map((n) => [
      `ws/test/${n}.test.ts`,
      `import { test } from 'node:test'\ntest('${n}', () => new Promise((resolve) => setTimeout(resolve, 300)))\n`,
    ]),
  )
  const root = repository(COVERED, {
    // Fails in every worker, and first: the runner then lists seven cancelled files, more than mutator's last 20 lines.
    'ws/test/a.test.ts':
      "import assert from 'node:assert'\nimport { test } from 'node:test'\n" +
      "test('fails in a worker', () => { assert.ok(!process.cwd().includes('/mutation-workers/'), 'only in a worker') })\n",
    ...slow,
  })
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'))
  const { status, output } = check(root, 'mutator')
  assert.equal(status, 1, output)
  const tail = output.slice(output.indexOf('Worker build failed for src/index.ts before any mutation'))
  assert.match(
    tail,
    /\nThe run's first failure:\ntest\/a\.test\.ts > fails in a worker\n {2}AssertionError \[ERR_ASSERTION\]: only in a worker\n/,
  )
  assert.match(output, /mutator: ws: mutator exited 2: the unmutated tests failed in its worker/)
  assert.match(
    output,
    /mutator: ws: the unmutated tests failed in mutator's worker, and ran again: test\/a\.test\.ts > fails in a worker: AssertionError \[ERR_ASSERTION\]: only in a worker\n.*mutator: ws: the unmutated tests failed again in mutator's worker: test\/a\.test\.ts > fails in a worker/s,
  )
})

test("mutator's unmutated run that fails once in its worker runs again, the step notes it, and mutator gives its verdict", () => {
  const root = repository(COVERED, {
    'ws/test/index.test.ts':
      "import assert from 'node:assert'\nimport { test } from 'node:test'\nimport { used } from '../src/index.ts'\ntest('used', () => assert.equal(used(), 1))\n",
    'ws/test/flaky.test.ts': FLAKY,
  })
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'))
  const { status, output } = run(root, 'scripts/src/main/check.ts', ['mutator'], {
    FLAKY_MARKER: join(scratch('flaky'), 'marker'),
  })
  assert.equal(status, 0, output)
  assert.match(
    output,
    /mutator: ws: the unmutated tests failed in mutator's worker, and ran again: test\/flaky\.test\.ts > flaky: AssertionError \[ERR_ASSERTION\]: fails once\n/,
  )
  assert.doesNotMatch(output, /failed again/)
})

test('a function no test calls fails the coverage step', () => {
  const { status, output } = check(
    repository(`${COVERED}export function forgotten(): number {\n  return 2\n}\n`),
    'coverage',
  )
  assert.equal(status, 1)
  assert.match(output, /coverage: src\/index\.ts forgotten: never called by the tests/)
  assert.match(output, /FAIL {2}coverage/)
})

test('code crapper does not score, a file under vendor/, or code outside src/ fails the measured step', () => {
  const blind = 'export class C {\n  check = (n: number): boolean => n > 0\n}\n'
  const files = { 'ws/src/shapes.ts': blind, 'ws/src/vendor/u.ts': COVERED, 'ws/hooks/register.ts': COVERED }
  const { status, output } = check(repository(COVERED, files), 'measured')
  assert.equal(status, 1)
  assert.match(output, /measured: ws: hooks\/register\.ts: code outside src\/ and test\/, which no gate measures/)
  assert.match(
    output,
    /measured: src\/shapes\.ts > -> >= in `check = \(n: number\): boolean => n > 0`: in no function crapper scores/,
  )
  assert.match(output, /measured: ws: src\/vendor\/u\.ts: crapper, mutator, dryer pass\(es\) over it/)
})

test('the tool views the gate tests read are what scripts/tool-view.py sees in the fixtures now', () => {
  for (const name of ['sample', 'blind']) {
    const viewed = spawnSync(
      join(REPO, '.tools/venv/bin/python'),
      ['-I', join(REPO, 'scripts/tool-view.py'), REPO, `scripts/fixtures/${name}`],
      { encoding: 'utf8' },
    )
    assert.equal(viewed.status, 0, viewed.stderr)
    const kept = readFileSync(join(REPO, `scripts/fixtures/out/tool-view-${name}.json`), 'utf8')
    // Compared as data: oxfmt lays the kept file out.
    assert.deepEqual(
      JSON.parse(viewed.stdout),
      JSON.parse(kept),
      `scripts/fixtures/out/tool-view-${name}.json is out of date: run scripts/fixtures/regenerate.sh`,
    )
  }
})

test("the gate's reporter records how each test ended; all tests todo and a broken assertion fail the test step", () => {
  const tests = [
    "import assert from 'node:assert'",
    "import { describe, test } from 'node:test'",
    "import { used } from '../src/index.ts'",
    "test('first', { todo: true }, () => { assert.equal(used(), 2) })",
    "test('second', { skip: 'later' }, () => {})",
    "test('third', (t) => { t.skip() })",
    "describe('empty', () => {})",
    "test('fifth', { expectFailure: true }, () => { assert.equal(1, 2) })",
  ].join('\n')
  const root = repository(COVERED, { 'ws/test/index.test.ts': tests })
  const { status, output } = check(root, 'test')
  assert.equal(status, 1)
  assert.match(output, /test: ws: no test passed/)
  assert.match(output, /test: ws: test\/index\.test\.ts > first: todo, so its result does not count/)
  assert.match(output, /test: ws: test\/index\.test\.ts > second: skipped/)
  assert.match(output, /test: ws: test\/index\.test\.ts > third: skipped/)
  assert.match(output, /test: ws: test\/index\.test\.ts > empty: a suite that defines no tests/)
  assert.match(output, /test: ws: test\/index\.test\.ts > fifth: expected to fail, so its result does not count/)
  const records = parseRecords(readFileSync(join(root, 'ws/coverage/tests.jsonl'), 'utf8'), 'tests.jsonl')
  assert.deepEqual(
    records.map((r) => [r.path.join(' > '), r.status]),
    [
      ['first', 'todo'],
      ['second', 'skipped'],
      ['third', 'skipped'],
      ['empty', 'passed'],
      ['fifth', 'expected to fail'],
    ],
  )
})

test('a skip pattern in gate.json flags is refused before any step runs', () => {
  const root = repository(COVERED, {
    'ws/quality/gate.json': JSON.stringify({ test: { flags: ['--test-skip-pattern=used'] } }),
  })
  const { status, output } = check(root, 'lockfile')
  assert.equal(status, 1)
  assert.doesNotMatch(output, /at .*\.ts:\d+/)
  assert.match(output, /ws\/quality\/gate\.json test\.flags: --test-skip-pattern=used: the gate passes only/)
})

test('lint: a disable comment, a nested config and a loosening override all fail; a stricter override applies', () => {
  const root = repository(COVERED)
  symlinkSync(join(REPO, 'node_modules'), join(root, 'node_modules'))
  const plugin = [
    'export default {',
    "  meta: { name: 'local' },",
    '  rules: { "no-hash-private": { create: (context) => ({ PropertyDefinition(node) { if (node.key.type === "PrivateIdentifier") context.report({ node, message: "no #" }) } }) } },',
    '}',
  ].join('\n')
  const config = (overrides: object[]) =>
    JSON.stringify({
      plugins: ['eslint', 'typescript'],
      categories: { correctness: 'error' },
      rules: { 'typescript/no-explicit-any': 'error' },
      ignorePatterns: ['**/coverage/**', '**/.metrics/**'],
      overrides,
    })
  const stricter = {
    files: ['ws/src/**/*.ts'],
    jsPlugins: ['./lint/plugin.mjs'],
    rules: {
      'local/no-hash-private': 'error',
      'eslint/no-restricted-imports': ['error', { patterns: [{ regex: '^node:', message: 'no Node here' }] }],
      'eslint/no-restricted-globals': ['error', 'process'],
    },
  }
  put(root, {
    'tsconfig.json': JSON.stringify({
      compilerOptions: { strict: true, module: 'nodenext', noEmit: true, allowImportingTsExtensions: true },
      include: ['ws/**/*.ts'],
    }),
    'lint/plugin.mjs': plugin,
    '.oxlintrc.json': config([stricter]),
    'ws/src/node.ts':
      "import { readFileSync } from 'node:fs'\nexport class K {\n  #x = 1\n  read(): string {\n    return readFileSync(process.cwd(), 'utf8') + String(this.#x)\n  }\n}\n",
    // Joined at run time, so that this file holds no disable comment of its own.
    'ws/src/any.ts': `${['//', 'oxlint-disable-next-line', 'typescript/no-explicit-any'].join(' ')}\nexport const loose: any = 1\n`,
  })
  const first = check(root, 'lint')
  assert.equal(first.status, 1)
  assert.match(first.output, /lint: src\/any\.ts:1 gate\(disable-comment\)/)
  assert.match(first.output, /lint: src\/node\.ts:1 eslint\(no-restricted-imports\)/)
  assert.match(first.output, /lint: src\/node\.ts:\d+ eslint\(no-restricted-globals\)/)
  assert.match(first.output, /lint: src\/node\.ts:\d+ local\(no-hash-private\)/)
  put(root, { 'ws/.oxlintrc.json': JSON.stringify({ rules: { 'typescript/no-explicit-any': 'off' } }) })
  assert.match(check(root, 'lint').output, /lint: ws\/\.oxlintrc\.json: oxlint runs with --disable-nested-config/)
  rmSync(join(root, 'ws/.oxlintrc.json'))
  put(root, { '.oxlintrc.json': config([{ files: ['ws/**'], rules: { 'typescript/no-explicit-any': 'off' } }]) })
  assert.match(
    check(root, 'lint').output,
    /the override for ws\/\*\* re-sets typescript\/no-explicit-any, which the root sets/,
  )
  // A second override that names the same rule another way: oxlint resolves both names to one, and the later wins.
  const undo = { files: ['ws/src/node.ts'], rules: { 'no-restricted-globals': ['error', 'never'] } }
  put(root, { '.oxlintrc.json': config([stricter, undo]) })
  assert.match(check(root, 'lint').output, /the override for ws\/src\/node\.ts sets no-restricted-globals again/)
})

test('tools installed from another manifest, or not at all, fail with the reinstall command', () => {
  const root = scratch('tools')
  cpSync(join(REPO, 'scripts/src'), join(root, 'scripts/src'), { recursive: true })
  put(root, {
    'package.json': JSON.stringify({ type: 'module', workspaces: ['ws'] }),
    'scripts/quality-tools.txt': 'git crapper 0000 https://example.com/crapper\n',
    '.tools/manifest.sha256': 'not this manifest\n',
  })
  const { status, output } = check(root, 'tools')
  assert.equal(status, 1)
  assert.match(output, /npm run tools:install/)
})

test('installing the tools on a platform without pins stops with what to do, and writes nothing', () => {
  const root = scratch('install')
  cpSync(join(REPO, 'scripts/install-tools.sh'), join(root, 'scripts/install-tools.sh'))
  cpSync(join(REPO, 'scripts/quality-tools.txt'), join(root, 'scripts/quality-tools.txt'))
  put(root, { 'bin/uname': '#!/bin/sh\n[ "$1" = -s ] && echo Linux || echo x86_64\n' })
  spawnSync('chmod', ['+x', join(root, 'bin/uname')])
  const result = spawnSync('sh', [join(root, 'scripts/install-tools.sh')], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(root, 'bin')}:${process.env['PATH'] ?? ''}` },
  })
  assert.equal(result.status, 1)
  assert.match(
    result.stderr,
    /^install-tools: the quality tools are pinned only for Apple silicon macOS .* this machine is Linux x86_64\. .*pin uv's archive for this platform/,
  )
  assert.ok(!existsSync(join(root, '.tools')))
})

test('an unknown step exits 1 and names the steps', () => {
  const { status, output } = check(repository(COVERED), 'lnt')
  assert.equal(status, 1)
  assert.match(output, /unknown step lnt; the steps are lockfile, tools, typecheck/)
})

test('npm run lockfile:public points the lockfile at the public registry, after which the lockfile step passes', () => {
  const root = repository(COVERED)
  const mirrored = {
    lockfileVersion: 3,
    packages: { 'node_modules/a': { resolved: 'https://mirror.example/a/-/a-1.0.0.tgz' } },
  }
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify(mirrored, null, 2))
  assert.equal(check(root, 'lockfile').status, 1)
  const rewrite = run(root, 'scripts/src/main/lockfile.ts', [])
  assert.equal(rewrite.status, 0)
  assert.match(rewrite.output, /rewritten to the public registry/)
  assert.equal(check(root, 'lockfile').status, 0)
})

/** A git repository holding these sources and a workspace ws/ whose test pins `limit`, plus the given files. */
function mutable(extra: Record<string, string>): string {
  const root = repository(COVERED, {
    'ws/src/a.ts': 'export const limit = 10\n',
    'ws/test/index.test.ts':
      "import assert from 'node:assert'\nimport { test } from 'node:test'\nimport { limit } from '../src/a.ts'\ntest('limit', () => assert.equal(limit, 10))\n",
    ...extra,
  })
  mkdirSync(join(root, 'node_modules'))
  return root
}

const job = (root: string, work: object) => {
  const path = join(root, 'job.json')
  writeFileSync(path, JSON.stringify({ ...work, root, workspace: 'ws', out: join(root, 'out.json') }))
  return path
}

test('main/copies.ts runs a plan of mutants in copies of the workspace and writes the result', () => {
  const root = mutable({})
  const command = { argv: [process.execPath, '--test', 'test/index.test.ts'], timeoutMs: 60_000 }
  const mutants = [
    { id: 'eleven', files: [{ path: 'src/a.ts', text: 'export const limit = 11\n' }], command, retryWhenKilled: true },
  ]
  const { status, output } = run(root, 'scripts/src/main/copies.ts', [
    job(root, { kind: 'mutants', plan: { copies: 1, mutants } }),
  ])
  assert.equal(status, 0, output)
  assert.match(output, /## eleven: tests failed/)
  assert.deepEqual(
    parseResult(readFileSync(join(root, 'out.json'), 'utf8')).outcomes.map((o) => [o.id, o.run.status]),
    [['eleven', 'failed']],
  )
})

test("main/copies.ts plans or runs a workspace's mutations.mjs and writes the report", () => {
  const command = JSON.stringify([process.execPath, '--test', 'test/index.test.ts'])
  const root = mutable({
    'ws/mutations.mjs': `export default [{ id: 'nine', file: 'src/a.ts', find: '10', replace: '9', run: ${command} }]\n`,
  })
  const ran = run(root, 'scripts/src/main/copies.ts', [job(root, { kind: 'catalog', copies: 1, run: true })])
  assert.equal(ran.status, 0, ran.output)
  assert.deepEqual(
    parseCatalogReport(readFileSync(join(root, 'out.json'), 'utf8')).result.outcomes.map((o) => [o.id, o.run.status]),
    [['nine', 'failed']],
  )
  const planned = run(root, 'scripts/src/main/copies.ts', [job(root, { kind: 'catalog', copies: 1, run: false })])
  assert.equal(planned.status, 0, planned.output)
  assert.deepEqual(parseCatalogReport(readFileSync(join(root, 'out.json'), 'utf8')).result, {
    baselines: [],
    outcomes: [],
  })
})

test('a stopped runner kills the commands still running and deletes its copies', async () => {
  const root = mutable({})
  const temp = scratch('runner-tmp')
  const marker = join(root, 'pid')
  const sleeper = `require('fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setTimeout(() => {}, 60_000)`
  const command = { argv: [process.execPath, '-e', sleeper], timeoutMs: 60_000 }
  const mutants = [
    { id: 'slow', files: [{ path: 'src/a.ts', text: 'export const limit = 12\n' }], command, retryWhenKilled: false },
  ]
  const path = job(root, { kind: 'mutants', plan: { copies: 1, mutants } })
  const { NODE_TEST_CONTEXT: _, ...env } = process.env
  const runner = spawn(process.execPath, [join(root, 'scripts/src/main/copies.ts'), path], {
    env: { ...env, TMPDIR: temp },
    stdio: 'ignore',
  })
  const deadline = Date.now() + 20_000
  while (!existsSync(marker) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.ok(existsSync(marker), 'the command never started')
  const exited = new Promise((resolve) => runner.on('exit', resolve))
  runner.kill('SIGINT')
  await exited
  const pid = Number(readFileSync(marker, 'utf8'))
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  assert.deepEqual(readdirSync(temp), [])
})

test("mutator's test command runs the tests and ends with their status even when the watchdog does not start", () => {
  // A watchdog that fails to start costs only its cleanup: the mutant's verdict is the tests' alone, so a passing
  // run must not be counted a kill.
  const root = repository(COVERED, {
    'ws/test/fails.test.ts': "import { test } from 'node:test'\ntest('fails', () => { throw new Error('no') })\n",
  })
  const scripts = {
    hook: join(root, 'scripts/src/main/real-dependencies.ts'),
    watchdog: join(root, 'no-such-watchdog.ts'),
    firstFailure: join(root, 'scripts/src/main/first-failure.ts'),
    afterFailure: join(root, 'scripts/src/main/after-failure.ts'),
  }
  const status = (file: string): number | null => {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env
    const line = mutatorCommand(parseGateConfig(undefined, 'gate.json'), [file], scripts, notesIn(root))
    return spawnSync('sh', ['-c', line], { cwd: join(root, 'ws'), encoding: 'utf8', env }).status
  }
  assert.equal(status('test/index.test.ts'), 0)
  assert.notEqual(status('test/fails.test.ts'), 0)
})

test("mutator's test command ends at its first failed test, even in a file that would never end, and only then", async () => {
  const pids = join(scratch('pids'), 'pids')
  const root = repository(COVERED, {
    // Fails, then keeps a server open: without the preload this file, and the run, would never end.
    'ws/test/hangs.test.ts':
      "import assert from 'node:assert'\nimport { appendFileSync } from 'node:fs'\nimport { createServer } from 'node:net'\nimport { test } from 'node:test'\n" +
      `test('fails, holding a server', () => { appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n'); createServer().listen(0); assert.fail('no') })\n`,
    'ws/test/slow.test.ts':
      "import { test } from 'node:test'\ntest('slow', () => new Promise((resolve) => setTimeout(resolve, 30_000)))\n",
    // A process a test starts with the same flags and environment, and a worker thread, each exiting non-zero on purpose.
    'ws/test/child.test.ts':
      "import assert from 'node:assert'\nimport { spawnSync } from 'node:child_process'\nimport { test } from 'node:test'\n" +
      "test('child', () => { assert.equal(spawnSync(process.execPath, [...process.execArgv, '-e', 'process.exit(3)']).status, 3) })\n",
    'ws/test/thread.ts': 'process.exitCode = 4\n',
    'ws/test/worker.test.ts':
      "import assert from 'node:assert'\nimport { test } from 'node:test'\nimport { Worker } from 'node:worker_threads'\n" +
      "test('worker', async () => {\n  const exited = new Promise((resolve) => new Worker(new URL('./thread.ts', import.meta.url)).on('exit', resolve))\n" +
      '  assert.equal(await exited, 4)\n  await new Promise((resolve) => setTimeout(resolve, 200))\n})\n',
  })
  const scripts = {
    hook: join(root, 'scripts/src/main/real-dependencies.ts'),
    watchdog: join(root, 'scripts/src/main/watchdog.ts'),
    firstFailure: join(root, 'scripts/src/main/first-failure.ts'),
    afterFailure: join(root, 'scripts/src/main/after-failure.ts'),
  }
  const config = parseGateConfig(JSON.stringify({ mutator: { run: { flags: ['--test-concurrency=2'] } } }), 'gate.json')
  const timed = (files: string[]): { status: number | null; seconds: number; output: string } => {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env
    const started = performance.now()
    const result = spawnSync('sh', ['-c', mutatorCommand(config, files, scripts, notesIn(root))], {
      cwd: join(root, 'ws'),
      encoding: 'utf8',
      env,
      timeout: 60_000,
    })
    return {
      status: result.status,
      seconds: (performance.now() - started) / 1000,
      output: result.stdout + result.stderr,
    }
  }
  const failed = timed(['test/hangs.test.ts', 'test/slow.test.ts'])
  assert.notEqual(failed.status, 0, failed.output)
  assert.match(failed.output, /Interrupted while running/)
  assert.ok(failed.seconds < 20, `${String(failed.seconds)} s`)
  // Outside a worker no mutant ran, so it ran twice (after-failure.ts); the first run's file that never ends stayed
  // through the second, and the watchdog ends both once the command has.
  const files = readFileSync(pids, 'utf8').trim().split('\n').map(Number)
  assert.equal(files.length, 2, failed.output)
  const running = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }
  // The watchdog looks every 250 ms; under load that can take longer.
  const deadline = Date.now() + 10_000
  while (files.some(running) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
  assert.deepEqual(files.filter(running), [])
  const passed = timed(['test/child.test.ts', 'test/worker.test.ts', 'test/index.test.ts'])
  assert.equal(passed.status, 0, passed.output)
})

test("mutator's test command runs a failed run again only when its worker holds no mutant, and notes it", () => {
  const root = repository(COVERED, { 'real/ws/test/flaky.test.ts': FLAKY, 'real/ws/src/a.ts': 'export const a = 1\n' })
  const scripts = {
    hook: join(root, 'scripts/src/main/real-dependencies.ts'),
    watchdog: join(root, 'scripts/src/main/watchdog.ts'),
    firstFailure: join(root, 'scripts/src/main/first-failure.ts'),
    afterFailure: join(root, 'scripts/src/main/after-failure.ts'),
  }
  // mutator's worker: the file under test copied, the rest linked to the real tree (workers.py).
  const worker = (run: string, copy: string): string => {
    const dir = join(root, 'real/ws/target/mutation-workers', run, 'worker-0')
    put(dir, { 'src/a.ts': copy })
    symlinkSync(join(root, 'real/ws/test'), join(dir, 'test'))
    return dir
  }
  const runIn = (cwd: string, marker: string): { status: number | null; output: string; notes: string } => {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env
    const notes = notesIn(root)
    const command = mutatorCommand(parseGateConfig(undefined, 'gate.json'), ['test/flaky.test.ts'], scripts, notes)
    const result = spawnSync('sh', ['-c', command], { cwd, encoding: 'utf8', env: { ...env, FLAKY_MARKER: marker } })
    return { status: result.status, output: result.stdout + result.stderr, notes: readFileSync(notes, 'utf8') }
  }
  const unmutated = runIn(worker('run-1', 'export const a = 1\n'), join(root, 'marker-1'))
  assert.equal(unmutated.status, 0, unmutated.output)
  assert.match(
    unmutated.output,
    /The run's first failure:\ntest\/flaky\.test\.ts > flaky\n {2}AssertionError \[ERR_ASSERTION\]: fails once/,
  )
  assert.equal(
    unmutated.notes,
    "the unmutated tests failed in mutator's worker, and ran again: test/flaky.test.ts > flaky: AssertionError [ERR_ASSERTION]: fails once\n",
  )
  // The same failure with a mutant in the worker: the run's verdict is its own, a kill.
  const mutant = runIn(worker('run-2', 'export const a = 10\n'), join(root, 'marker-2'))
  assert.notEqual(mutant.status, 0, mutant.output)
  assert.match(mutant.output, /The run's first failure:\ntest\/flaky\.test\.ts > flaky\n/)
  assert.doesNotMatch(mutant.output, /running the tests once more/)
  assert.equal(mutant.notes, '')
})

test("mutator's test command loads the worker's copy through a linked test, and a sibling workspace's .ts", () => {
  const root = repository(COVERED, {
    'real/ws/src/a.ts': 'export const limit = 10\n',
    'real/ws/test/a.test.ts':
      "import assert from 'node:assert'\nimport { test } from 'node:test'\nimport { name } from 'dep'\n" +
      "import { limit } from '../src/a.ts'\ntest('copy and dependency', () => assert.deepEqual([limit, name], [11, 'dep']))\n",
    'real/dep/package.json': JSON.stringify({ name: 'dep', type: 'module', exports: './index.ts' }),
    'real/dep/index.ts': "export const name: string = 'dep'\n",
    // mutator's worker: the mutated file and the configs copied, everything else linked to the real tree.
    'worker/ws/src/a.ts': 'export const limit = 11\n',
    'worker/ws/package.json': JSON.stringify({ type: 'module' }),
  })
  symlinkSync(join(root, 'real/ws/test'), join(root, 'worker/ws/test'))
  mkdirSync(join(root, 'worker/node_modules'))
  symlinkSync(join(root, 'real/dep'), join(root, 'worker/node_modules/dep'))
  const hook = join(root, 'scripts/src/main/real-dependencies.ts')
  const scripts = {
    hook,
    watchdog: join(root, 'scripts/src/main/watchdog.ts'),
    firstFailure: join(root, 'scripts/src/main/first-failure.ts'),
    afterFailure: join(root, 'scripts/src/main/after-failure.ts'),
  }
  const command = mutatorCommand(parseGateConfig(undefined, 'gate.json'), ['test/a.test.ts'], scripts, notesIn(root))
  const shell = (line: string): { status: number | null; output: string } => {
    const { NODE_TEST_CONTEXT: _, ...env } = process.env
    const result = spawnSync('sh', ['-c', line], { cwd: join(root, 'worker/ws'), encoding: 'utf8', env })
    return { status: result.status, output: result.stdout + result.stderr }
  }
  const hooked = shell(command)
  assert.equal(hooked.status, 0, hooked.output)
  const bare = shell(command.replace(`--import=${hook} `, ''))
  assert.notEqual(bare.status, 0)
  assert.match(bare.output, /ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING/)
})
