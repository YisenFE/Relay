import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { selectSteps } from '../src/check.ts'
import type { Context } from '../src/context.ts'
import { mutatorCommand, parseGateConfig } from '../src/gate-config.ts'
import { mergeLcov } from '../src/lcov.ts'
import { noMigration, type WorkspaceMigration } from '../src/migration.ts'
import { readPlan, type Mutant, type Run } from '../src/mutants.ts'
import { uncountedRun } from '../src/mutator-step.ts'
import { Where } from '../src/parse.ts'
import type { WorkspaceScope } from '../src/scope.ts'
import { STEPS } from '../src/steps.ts'
import { FakeEffects, type Call, type Handler } from './fake-effects.ts'
import { fixtureText } from './fixture.ts'

const ROOT = '/repo'
const WS = 'packages/a'
const DIR = join(ROOT, WS)
const HOOK = join(ROOT, 'scripts/src/main/real-dependencies.ts')
const REPORTER = join(ROOT, 'scripts/src/main/gate-reporter.ts')
const COPIES = join(ROOT, 'scripts/src/main/copies.ts')
const MUTATOR = join(ROOT, 'scripts/src/main/mutator.ts')
const WATCHDOG = join(ROOT, 'scripts/src/main/watchdog.ts')
const FIRST_FAILURE = join(ROOT, 'scripts/src/main/first-failure.ts')
const AFTER_FAILURE = join(ROOT, 'scripts/src/main/after-failure.ts')
const NOTES = join(DIR, 'target/unmutated-failures.log')

function context(
  effects: FakeEffects,
  options: {
    rewrite?: boolean
    gate?: unknown
    migration?: WorkspaceMigration
    budget?: number
    scope?: WorkspaceScope
  } = {},
): Context {
  const config = parseGateConfig(
    options.gate === undefined ? undefined : JSON.stringify(options.gate),
    `${WS}/quality/gate.json`,
  )
  return {
    root: ROOT,
    workspaces: [{ path: WS, dir: DIR, config }],
    rewrite: options.rewrite ?? false,
    migration: new Map([[WS, options.migration ?? noMigration()]]),
    effects,
    writes: new Map(),
    skipped: [],
    ...(options.budget === undefined ? {} : { budget: options.budget }),
    ...(options.scope === undefined
      ? {}
      : { scope: { base: 'b', baseChanged: false, workspaces: new Map([[WS, options.scope]]) } }),
  }
}

function step(name: string): (ctx: Context) => boolean {
  const found = STEPS.find((s) => s.name === name)
  if (found === undefined) throw new Error(`no step ${name}`)
  return found.run
}

/** A workspace with the sample's source and one test file. */
function workspace(effects: FakeEffects): FakeEffects {
  effects.put(DIR, 'src/sample.ts', SAMPLE_SOURCE)
  effects.put(DIR, 'test/index.test.ts', '')
  return effects
}

const SAMPLE_SOURCE = readFileSync(new URL('../fixtures/sample/src/sample.ts', import.meta.url), 'utf8')
/** The tool view of the sample, as if it were the workspace packages/a. */
const VIEW = fixtureText('tool-view-sample.json').replaceAll('scripts/fixtures/sample', WS)

/** The gate's own entry points that a step runs with node, by the name their answers go under. */
const ENTRIES = new Map([
  [COPIES, 'copies'],
  [MUTATOR, 'mutator'],
])

/** The name a call's answer goes under: its program's base name, `git <subcommand>`, or the gate's entry point. */
function program(call: Call): string {
  const name = call.command.split('/').at(-1) ?? ''
  if (name === 'git') return `git ${call.args.find((a) => /^[a-z][a-z-]*$/.test(a)) ?? ''}`
  if (name === 'node') return ENTRIES.get(call.args[0] ?? '') ?? name
  return name
}

/** Answers each command by its program; `answers` maps a name (see `program`) to a handler, `*` any other. */
function machine(answers: Record<string, Handler>): Handler {
  return (call, files) => {
    const answer = answers[program(call)] ?? answers['*']
    return answer === undefined ? 0 : answer(call, files)
  }
}

test('the steps, in gate order, with their levels and the steps whose results they read', () => {
  assert.deepEqual(
    STEPS.map((s) => [s.name, s.level, s.needs]),
    [
      ['lockfile', 'fast', []],
      ['tools', 'fast', []],
      ['typecheck', 'fast', []],
      ['lint', 'fast', []],
      ['format', 'fast', []],
      ['measured', 'fast', ['tools']],
      ['catalog-plan', 'fast', []],
      ['test', 'fast', []],
      ['coverage', 'fast', ['test', 'measured']],
      ['crapper', 'fast', ['tools', 'test', 'measured']],
      ['dryer', 'fast', ['tools']],
      ['mutator', 'full', ['tools', 'test', 'measured']],
      ['catalog', 'full', []],
    ],
  )
  const names = (full: boolean) => {
    const chosen = selectSteps(STEPS, [], full)
    return typeof chosen === 'string' ? chosen : chosen.map((s) => s.name)
  }
  assert.deepEqual(
    names(true),
    STEPS.map((s) => s.name),
  )
  assert.deepEqual(
    names(false),
    STEPS.filter((s) => s.name !== 'mutator' && s.name !== 'catalog').map((s) => s.name),
  )
})

test('lockfile: passes with public URLs only, fails naming any other host, and fails without a lockfile', () => {
  const lock = (url: string) =>
    JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/a': { resolved: url } } })
  const clean = new FakeEffects()
  clean.put(ROOT, 'package-lock.json', lock('https://registry.npmjs.org/a/-/a-1.0.0.tgz'))
  assert.equal(step('lockfile')(context(clean)), true)
  const foreign = new FakeEffects()
  foreign.put(ROOT, 'package-lock.json', lock('https://mirror.example/a/-/a-1.0.0.tgz'))
  assert.equal(step('lockfile')(context(foreign)), false)
  assert.match(foreign.output, /lockfile: https:\/\/mirror\.example\/a\/-\/a-1\.0\.0\.tgz/)
  const missing = new FakeEffects()
  assert.equal(step('lockfile')(context(missing)), false)
  assert.match(missing.output, /no package-lock\.json/)
})

test('tools: passes when the installed tools came from this manifest, and asks for a reinstall otherwise', () => {
  const manifest = 'git crapper 0123 https://example.com/crapper\n'
  const hash = createHash('sha256').update(manifest).digest('hex')
  const installed = new FakeEffects()
  installed.put(ROOT, 'scripts/quality-tools.txt', manifest)
  installed.put(ROOT, '.tools/manifest.sha256', `${hash}\n`)
  assert.equal(step('tools')(context(installed)), true)
  const changed = new FakeEffects()
  changed.put(ROOT, 'scripts/quality-tools.txt', manifest.replace('0123', '0000'))
  changed.put(ROOT, '.tools/manifest.sha256', `${hash}\n`)
  assert.equal(step('tools')(context(changed)), false)
  assert.match(changed.output, /npm run tools:install/)
  const noManifest = new FakeEffects()
  noManifest.put(ROOT, '.tools/manifest.sha256', `${hash}\n`)
  assert.equal(step('tools')(context(noManifest)), false)
  assert.match(noManifest.output, /no scripts\/quality-tools\.txt/)
  const neverInstalled = new FakeEffects()
  neverInstalled.put(ROOT, 'scripts/quality-tools.txt', manifest)
  assert.equal(step('tools')(context(neverInstalled)), false)
  assert.match(neverInstalled.output, /npm run tools:install/)
})

test('typecheck and format pass exactly when their command exits 0; a workspace may name its tsc project', () => {
  for (const [name, command, args] of [
    ['typecheck', 'tsc', ['-p', DIR]],
    ['format', 'oxfmt', ['--check']],
  ] as const) {
    const ok = new FakeEffects(() => 0)
    assert.equal(step(name)(context(ok)), true, name)
    assert.deepEqual(ok.calls[0], { command: join(ROOT, 'node_modules/.bin', command), args, cwd: ROOT })
    for (const exit of [1, null]) assert.equal(step(name)(context(new FakeEffects(() => exit))), false, name)
  }
  const own = new FakeEffects(() => 0)
  assert.equal(step('typecheck')(context(own, { gate: { typecheck: 'test/tsconfig.json' } })), true)
  assert.deepEqual(own.calls[0]?.args, ['-p', join(DIR, 'test/tsconfig.json')])
})

test('typecheck: a workspace with several tsc projects passes when each does, and every one runs', () => {
  const gate = { typecheck: ['.', 'tsconfig.claude-code.json'] }
  const both = new FakeEffects(() => 0)
  assert.equal(step('typecheck')(context(both, { gate })), true)
  assert.deepEqual(
    both.calls.map((call) => call.args),
    [
      ['-p', DIR],
      ['-p', join(DIR, 'tsconfig.claude-code.json')],
    ],
  )
  // The first project failing does not hide what the second reports.
  for (const failing of [DIR, join(DIR, 'tsconfig.claude-code.json')]) {
    const one = new FakeEffects((call) => (call.args[1] === failing ? 2 : 0))
    assert.equal(step('typecheck')(context(one, { gate })), false, failing)
    assert.equal(one.calls.length, 2)
  }
})

test('typecheck: a project that needs a file not on disk is skipped, saying which file and why, and kept for the record; one whose file is there runs', () => {
  const needing = { project: 'tsconfig.cc.json', needs: '.cc/types/index.d.ts', reason: 'written by npm run types' }
  const gate = { typecheck: ['.', needing] }
  const missing = new FakeEffects(() => 0)
  const skipping = context(missing, { gate })
  assert.equal(step('typecheck')(skipping), true)
  assert.deepEqual(skipping.skipped, [{ workspace: WS, project: 'tsconfig.cc.json', needs: '.cc/types/index.d.ts' }])
  assert.deepEqual(
    missing.calls.map((call) => call.args),
    [['-p', DIR]],
  )
  assert.match(
    missing.output,
    /typecheck: packages\/a\/tsconfig\.cc\.json skipped: \.cc\/types\/index\.d\.ts is not there \(written by npm run types\)/,
  )
  const there = new FakeEffects((call) => (call.args[1] === join(DIR, 'tsconfig.cc.json') ? 2 : 0))
  there.put(DIR, '.cc/types/index.d.ts', '')
  const running = context(there, { gate })
  assert.equal(step('typecheck')(running), false)
  assert.equal(there.calls.length, 2)
  assert.doesNotMatch(there.output, /skipped/)
  assert.deepEqual(running.skipped, [])
})

// --- lint -------------------------------------------------------------------------------------------------------------

const ROOT_CONFIG = { rules: { complexity: ['deny', { max: 9 }] }, ignorePatterns: ['docs/**', '**/target/**'] }

/** git lists the files the map holds; oxlint prints `config` and reports one diagnostic per [file, rule]. */
function lintMachine(diagnostics: [string, string][], config: object = ROOT_CONFIG): Handler {
  const report = {
    diagnostics: diagnostics.map(([filename, code]) => ({ message: 'm', code, filename, labels: [] })),
    number_of_files: 2,
  }
  return machine({
    'git ls-files': (call, files) => ({
      status: 0,
      stdout: [...files.keys()]
        .filter((key) => key.startsWith(`${call.cwd}/`))
        .map((key) => key.slice(call.cwd.length + 1))
        .join('\0'),
    }),
    oxlint: (call) =>
      call.args.includes('--print-config')
        ? { status: 0, stdout: JSON.stringify(config) }
        : { status: diagnostics.length > 0 ? 1 : 0, stdout: JSON.stringify(report) },
  })
}

test('lint: checks the root config, then runs oxlint once, type-aware, without nested configs, as JSON', () => {
  const effects = new FakeEffects(lintMachine([]))
  assert.equal(step('lint')(context(effects)), true)
  assert.deepEqual(
    effects.calls.filter((c) => c.command.endsWith('oxlint')).map((c) => c.args),
    [['--print-config'], ['--type-aware', '--disable-nested-config', '--format', 'json']],
  )
})

test("lint: a workspace's findings are judged against its baseline, by paths relative to it; a rewrite waits", () => {
  const effects = new FakeEffects(lintMachine([[`${WS}/src/a.ts`, 'r']]))
  assert.equal(step('lint')(context(effects)), false)
  assert.match(effects.output, /lint: src\/a\.ts r: m/)
  effects.put(
    DIR,
    'quality/lint-baseline.json',
    JSON.stringify({ findings: [{ file: 'src/a.ts', rule: 'r', count: 2 }] }),
  )
  assert.equal(step('lint')(context(effects)), false)
  assert.match(effects.output, /src\/a\.ts r: 1 finding, better than its baseline 2 \(npm run baselines tightens it\)/)
  const rewrite = context(effects, { rewrite: true })
  assert.equal(step('lint')(rewrite), true)
  assert.deepEqual(JSON.parse(rewrite.writes.get(join(DIR, 'quality/lint-baseline.json')) ?? ''), {
    findings: [{ file: 'src/a.ts', rule: 'r', count: 1 }],
  })
  assert.deepEqual(JSON.parse(effects.read(join(DIR, 'quality/lint-baseline.json')) ?? ''), {
    findings: [{ file: 'src/a.ts', rule: 'r', count: 2 }],
  })
})

// Joined at run time, so that this file holds no disable comment of its own.
const DISABLE = ['//', 'oxlint-disable-next-line', 'typescript/no-explicit-any'].join(' ')

test('lint: a disable comment is a finding the baseline must allow, in any lintable file of a workspace', () => {
  const effects = new FakeEffects(lintMachine([]))
  effects.put(DIR, 'src/a.ts', `${DISABLE}\nconst x: any = 1\n`)
  effects.put(DIR, 'mutations.mjs', `${DISABLE}\n`)
  effects.put(DIR, 'docs.md', `${DISABLE}\n`)
  effects.put(ROOT, 'docs/old.ts', `${DISABLE}\n`)
  assert.equal(step('lint')(context(effects)), false)
  assert.match(
    effects.output,
    /lint: src\/a\.ts:1 gate\(disable-comment\): `oxlint-disable-next-line typescript\/no-explicit-any` turns lint off/,
  )
  assert.match(effects.output, /lint: mutations\.mjs:1 gate\(disable-comment\)/)
  assert.doesNotMatch(effects.output, /docs/)
  effects.put(
    DIR,
    'quality/lint-baseline.json',
    JSON.stringify({
      findings: [
        { file: 'mutations.mjs', rule: 'gate(disable-comment)', count: 1 },
        { file: 'src/a.ts', rule: 'gate(disable-comment)', count: 1 },
      ],
    }),
  )
  assert.equal(step('lint')(context(effects)), true)
})

test('lint: a nested config, a loosening override or an ignored source fails before oxlint runs', () => {
  const nested = new FakeEffects(lintMachine([]))
  nested.put(DIR, '.oxlintrc.json', '{}')
  assert.equal(step('lint')(context(nested)), false)
  assert.match(nested.output, /lint: packages\/a\/\.oxlintrc\.json: oxlint runs with --disable-nested-config/)
  assert.equal(nested.calls.filter((c) => c.args.includes('--type-aware')).length, 0)
  const loose = new FakeEffects(
    lintMachine([], { ...ROOT_CONFIG, overrides: [{ files: ['packages/a/**'], rules: { complexity: 'allow' } }] }),
  )
  assert.equal(step('lint')(context(loose)), false)
  assert.match(loose.output, /the override for packages\/a\/\*\* re-sets complexity/)
  const ignored = new FakeEffects(lintMachine([]))
  ignored.put(DIR, 'src/target/x.ts', '')
  assert.equal(step('lint')(context(ignored)), false)
  assert.match(
    ignored.output,
    /packages\/a\/src\/target\/x\.ts: ignorePatterns in \.oxlintrc\.json keep oxlint from it/,
  )
})

test('lint: a finding outside every workspace is never excused, and a report that is not JSON fails', () => {
  const outside = new FakeEffects(lintMachine([['tools/x.ts', 'r']]))
  assert.equal(step('lint')(context(outside)), false)
  assert.match(outside.output, /lint: tools\/x\.ts r: m/)
  const crashed = new FakeEffects(
    machine({
      'git ls-files': () => ({ status: 0, stdout: '' }),
      oxlint: (call) => ({ status: 2, stdout: call.args.includes('--print-config') ? '{}' : 'config error' }),
    }),
  )
  assert.equal(step('lint')(context(crashed)), false)
  assert.match(crashed.output, /lint: the oxlint report: is not JSON/)
})

// --- measured -------------------------------------------------------------------------------------------------------

function viewMachine(view: string, more: Record<string, Handler> = {}): Handler {
  return machine({ python: () => ({ status: 0, stdout: view }), ...more })
}

const COUNT_FIELD = {
  file: 'src/sample.ts',
  what: '0 -> 1',
  line: 'private count = 0',
  reason: 'a field initializer of the fixture',
}

test('measured: asks the tool view once for every workspace, keeps it, and passes when all it reports is excused', () => {
  const effects = workspace(new FakeEffects(viewMachine(VIEW)))
  assert.equal(step('measured')(context(effects)), false)
  assert.match(effects.output, /measured: src\/sample\.ts 0 -> 1 in `private count = 0`: in no function crapper scores/)
  effects.put(DIR, 'quality/unmeasured-baseline.json', JSON.stringify({ unmeasured: [COUNT_FIELD] }))
  assert.equal(step('measured')(context(effects)), true)
  assert.deepEqual(effects.calls[0], {
    command: join(ROOT, '.tools/venv/bin/python'),
    args: ['-I', join(ROOT, 'scripts/tool-view.py'), ROOT, WS],
    cwd: ROOT,
  })
  assert.equal(effects.read(join(ROOT, '.metrics/tool-view.json')), VIEW)
})

const BLIND_VIEW = fixtureText('tool-view-blind.json').replaceAll('scripts/fixtures/blind', WS)
const BLIND_SOURCE = readFileSync(new URL('../fixtures/blind/src/shapes.ts', import.meta.url), 'utf8')

test('measured: a file a tool skips, a script that is not .ts, and code outside every scored function fail', () => {
  const effects = new FakeEffects(viewMachine(BLIND_VIEW))
  effects.put(DIR, 'src/shapes.ts', BLIND_SOURCE)
  effects.put(DIR, 'test/helper.mjs', '')
  assert.equal(step('measured')(context(effects)), false)
  assert.match(
    effects.output,
    /measured: packages\/a: src\/vendor\/util\.ts: crapper, mutator, dryer pass\(es\) over it/,
  )
  assert.match(
    effects.output,
    /measured: packages\/a: test\/helper\.mjs: type checking and the coverage gate read only \.ts/,
  )
  effects.remove(join(DIR, 'test/helper.mjs'))
  const view = JSON.parse(BLIND_VIEW) as { workspaces: { files: { path: string }[] }[] }
  for (const ws of view.workspaces) ws.files = ws.files.filter((f) => f.path === 'src/shapes.ts')
  const shapesOnly = new FakeEffects(viewMachine(JSON.stringify(view)))
  shapesOnly.put(DIR, 'src/shapes.ts', BLIND_SOURCE)
  assert.equal(step('measured')(context(shapesOnly)), false)
  assert.match(
    shapesOnly.output,
    /measured: src\/shapes\.ts > -> >= in `check = \(n: number\): boolean => \(n > 0 \? n === 1 : false\)`: in no function crapper scores/,
  )
})

/** git lists the files the map holds under the root. */
const listing: Handler = (_, files) => ({
  status: 0,
  stdout: [...files.keys()]
    .filter((key) => key.startsWith(`${ROOT}/`))
    .map((key) => key.slice(ROOT.length + 1))
    .join('\0'),
})

test('measured: code outside src/ and test/ fails unless gate.json lists its path with a reason; a listed path must hold code', () => {
  const layout = () => {
    const effects = new FakeEffects(viewMachine(VIEW, { 'git ls-files': listing }))
    effects.put(DIR, 'src/sample.ts', SAMPLE_SOURCE)
    effects.put(DIR, 'quality/unmeasured-baseline.json', JSON.stringify({ unmeasured: [COUNT_FIELD] }))
    for (const file of [
      'hooks/register.ts',
      'e2e/run.test.ts',
      'dev/serve.mjs',
      'lint/plugin.mjs',
      'types/api.test-d.ts',
      'mutations.mjs',
      'README.md',
    ]) {
      effects.put(DIR, file, '')
    }
    return effects
  }
  const unlisted = layout()
  assert.equal(step('measured')(context(unlisted)), false)
  for (const file of [
    'hooks/register.ts',
    'e2e/run.test.ts',
    'dev/serve.mjs',
    'lint/plugin.mjs',
    'types/api.test-d.ts',
    'mutations.mjs',
  ]) {
    assert.match(
      unlisted.output,
      new RegExp(
        `measured: packages/a: ${file.replaceAll('.', '\\.')}: code outside src/ and test/, which no gate measures`,
      ),
    )
  }
  assert.doesNotMatch(unlisted.output, /README/)
  const outside = {
    'hooks/register.ts': 'wiring only',
    'e2e/': 'needs a browser',
    'dev/': 'dev server',
    'lint/': 'the lint plugin',
    'types/': 'type tests',
  }
  assert.equal(step('measured')(context(layout(), { gate: { catalog: true, outside } })), true)
  const stale = layout()
  assert.equal(
    step('measured')(context(stale, { gate: { catalog: true, outside: { ...outside, 'scripts/': 'gone' } } })),
    false,
  )
  assert.match(
    stale.output,
    /measured: packages\/a: quality\/gate\.json outside lists scripts\/, which holds no code; drop it/,
  )
  const noGit = layout()
  const failing = new FakeEffects(viewMachine(VIEW, { 'git ls-files': () => 128 }))
  for (const [key, value] of noGit.files) failing.files.set(key, value)
  assert.equal(step('measured')(context(failing, { gate: { catalog: true, outside } })), false)
  assert.match(failing.output, /git ls-files failed/)
})

test('measured: a package under packages/ that is not a workspace fails, and so does a failed tool view', () => {
  const effects = new FakeEffects(viewMachine(VIEW))
  effects.put(DIR, 'src/sample.ts', SAMPLE_SOURCE)
  effects.put(DIR, 'quality/unmeasured-baseline.json', JSON.stringify({ unmeasured: [COUNT_FIELD] }))
  effects.put(ROOT, 'packages/b/package.json', '{}')
  assert.equal(step('measured')(context(effects)), false)
  assert.match(effects.output, /measured: packages\/b has a package\.json but is not a workspace/)
  const failed = new FakeEffects(machine({ python: () => ({ status: 1, stdout: '' }) }))
  assert.equal(step('measured')(context(failed)), false)
  assert.match(failed.output, /scripts\/tool-view\.py exited 1/)
})

// --- catalog-plan and catalog ---------------------------------------------------------------------------------------

/** main/copies.ts: writes `answer` (a function of the job) to the job's out. */
function copies(answer: (job: Record<string, unknown>) => object): Handler {
  return (call, files) => {
    const job = JSON.parse(files.get(call.args[1] ?? '') ?? '{}') as Record<string, unknown>
    files.set(String(job['out']), JSON.stringify(answer(job)))
    return 0
  }
}

const PASSED: Run = { status: 'passed' }
const report = (outcomes: [string, boolean][], problems: string[] = []) => ({
  problems,
  mutants: outcomes.map(([id]) => ({ id, note: `note ${id}` })),
  result: {
    baselines: outcomes.length === 0 ? [] : [{ argv: ['node'], run: PASSED }],
    outcomes: outcomes.map(([id, killed]) => ({
      id,
      run: killed ? { status: 'failed', why: [], failing: [] } : PASSED,
    })),
  },
})

test('catalog-plan: a catalog exists exactly when gate.json says so', () => {
  const stray = workspace(new FakeEffects())
  stray.put(DIR, 'survivors.json', '{}')
  assert.equal(step('catalog-plan')(context(stray)), false)
  assert.match(
    stray.output,
    /packages\/a has survivors\.json, but its quality\/gate\.json does not set "catalog": true/,
  )
  const gone = workspace(new FakeEffects())
  assert.equal(step('catalog-plan')(context(gone, { gate: { catalog: true } })), false)
  assert.match(gone.output, /quality\/gate\.json sets "catalog": true, but there is no mutations\.mjs/)
  assert.equal(step('catalog-plan')(context(workspace(new FakeEffects()))), true)
})

test('catalog-plan: plans the catalog in a process of its own without running it; a problem fails', () => {
  const effects = workspace(
    new FakeEffects(
      machine({
        copies: copies(() => report([['a', false]], ['b: its find text occurs 0 times in src/a.ts, not once'])),
      }),
    ),
  )
  effects.put(DIR, 'mutations.mjs', 'export default []')
  assert.equal(step('catalog-plan')(context(effects, { gate: { catalog: true } })), false)
  assert.match(effects.output, /catalog-plan: packages\/a: b: its find text occurs 0 times/)
  const job = JSON.parse(effects.read(join(DIR, '.metrics/catalog-job.json')) ?? '') as Record<string, unknown>
  assert.deepEqual(job, {
    kind: 'catalog',
    copies: 1,
    run: false,
    root: ROOT,
    workspace: WS,
    out: join(DIR, '.metrics/catalog-result.json'),
  })
  assert.deepEqual(effects.calls[0], {
    command: process.execPath,
    args: [COPIES, join(DIR, '.metrics/catalog-job.json')],
    cwd: ROOT,
  })
  const fine = workspace(new FakeEffects(machine({ copies: copies(() => report([['a', false]])) })))
  fine.put(DIR, 'mutations.mjs', 'export default []')
  assert.equal(step('catalog-plan')(context(fine, { gate: { catalog: true } })), true)
  assert.match(fine.output, /catalog-plan: packages\/a: 1 mutants, each find text found once/)
  const silent = workspace(new FakeEffects(() => 0))
  silent.put(DIR, 'mutations.mjs', 'export default []')
  assert.equal(step('catalog-plan')(context(silent, { gate: { catalog: true } })), false)
  assert.match(silent.output, /node wrote no result/)
})

test('catalog: runs the catalog with as many copies as the workspace runs mutants, judged against survivors.json', () => {
  const effects = workspace(
    new FakeEffects(
      machine({
        copies: copies(() =>
          report([
            ['k', true],
            ['s', false],
          ]),
        ),
      }),
    ),
  )
  effects.put(DIR, 'mutations.mjs', 'export default []')
  const gate = { catalog: true, mutator: { workers: 3 } }
  assert.equal(step('catalog')(context(effects, { gate })), false)
  assert.match(effects.output, /catalog: s survived: note s/)
  const job = JSON.parse(effects.read(join(DIR, '.metrics/catalog-job.json')) ?? '') as Record<string, unknown>
  assert.deepEqual([job['copies'], job['run'], job['concurrency']], [3, true, undefined])
  // Within a budget of test processes, each copy's tests take its share.
  assert.equal(step('catalog')(context(effects, { gate, budget: 7 })), false)
  const shared = JSON.parse(effects.read(join(DIR, '.metrics/catalog-job.json')) ?? '') as Record<string, unknown>
  assert.deepEqual([shared['copies'], shared['concurrency']], [3, 2])
  effects.put(DIR, 'survivors.json', JSON.stringify({ s: 'equivalent', k: 'was equivalent' }))
  assert.equal(step('catalog')(context(effects, { gate })), false)
  assert.match(effects.output, /catalog: k: killed now, drop it from survivors\.json \(npm run baselines tightens it\)/)
  const rewrite = context(effects, { gate, rewrite: true })
  assert.equal(step('catalog')(rewrite), true)
  assert.deepEqual(JSON.parse(rewrite.writes.get(join(DIR, 'survivors.json')) ?? ''), { s: 'equivalent' })
  const none = workspace(new FakeEffects())
  assert.equal(step('catalog')(context(none)), true)
  assert.match(none.output, /catalog: packages\/a: no catalog \(its quality\/gate\.json does not set "catalog": true\)/)
  const silent = workspace(new FakeEffects(() => 0))
  silent.put(DIR, 'mutations.mjs', 'export default []')
  assert.equal(step('catalog')(context(silent, { gate })), false)
  assert.match(silent.output, /catalog: \.: node wrote no result/)
})

// --- test, coverage, crapper, dryer ---------------------------------------------------------------------------------

const LOADED_TWICE =
  'SF:src/index.ts\nFNDA:0,f\nFN:1,f\nend_of_record\nSF:src/index.ts\nFN:1,f\nFNDA:1,f\nend_of_record\n'

/** Answers the test command the way node --test does with the gate's reporters: lcov and one JSON line per test. */
function nodeTest(records: object[], exit = 0): Handler {
  return (call, files) => {
    files.set(join(call.cwd, 'coverage/tests.jsonl'), records.map((r) => JSON.stringify(r)).join('\n'))
    files.set(join(call.cwd, 'coverage/node.lcov'), LOADED_TWICE)
    return exit
  }
}

const passing = (name: string, status = 'passed') => ({
  file: 'test/index.test.ts',
  path: [name],
  type: 'test',
  status,
})

test('test: runs node --test with coverage, the spec, lcov and gate reporters, in an emptied coverage directory', () => {
  const effects = workspace(new FakeEffects(nodeTest([passing('a')])))
  effects.put(DIR, 'coverage/lcov.info', 'stale')
  assert.equal(step('test')(context(effects)), true)
  assert.deepEqual(effects.emptied, [join(DIR, 'coverage')])
  const call = effects.calls[0]
  assert.equal(call?.command, process.execPath)
  assert.equal(call.cwd, DIR)
  for (const arg of [
    '--experimental-test-coverage',
    '--test-coverage-include=src/**',
    `--test-reporter=${REPORTER}`,
    '--test-reporter-destination=coverage/tests.jsonl',
  ]) {
    assert.ok(call.args.includes(arg), arg)
  }
  assert.equal(call.args.at(-1), 'test/index.test.ts')
  assert.equal(effects.read(join(DIR, 'coverage/lcov.info')), mergeLcov(LOADED_TWICE))
})

test('test: a test marked todo or skip, or cancelled, fails unless test.uncounted names it with a reason', () => {
  const records = [passing('a'), passing('later', 'todo'), passing('off', 'skipped')]
  const effects = workspace(new FakeEffects(nodeTest(records)))
  assert.equal(step('test')(context(effects)), false)
  assert.match(effects.output, /test: packages\/a: test\/index\.test\.ts > later: todo, so its result does not count/)
  assert.match(effects.output, /test: packages\/a: test\/index\.test\.ts > off: skipped/)
  const uncounted = { 'test/index.test.ts > later': 'fails on purpose', 'test/index.test.ts > off': 'needs a network' }
  assert.equal(
    step('test')(context(workspace(new FakeEffects(nodeTest(records))), { gate: { test: { uncounted } } })),
    true,
  )
  const allTodo = workspace(new FakeEffects(nodeTest([passing('a', 'todo')])))
  assert.equal(
    step('test')(context(allTodo, { gate: { test: { uncounted: { 'test/index.test.ts > a': 'r' } } } })),
    false,
  )
  assert.match(allTodo.output, /packages\/a: no test passed/)
})

test("test: gate.json's skips go to node as exact names, each must name a declared test, and files are left out", () => {
  const effects = workspace(new FakeEffects(nodeTest([passing('a')])))
  effects.put(DIR, 'test/index.test.ts', "test('R11e heap', () => {})")
  effects.put(DIR, 'test/slow.test.ts', '')
  const gate = {
    node: ['--conditions=src'],
    test: { exclude: { 'test/slow.test.ts': 'packs' }, skip: { 'R11e heap': 'heap' } },
  }
  assert.equal(step('test')(context(effects, { gate })), true)
  const args = effects.calls[0]?.args ?? []
  assert.deepEqual(args.slice(0, 3), ['--conditions=src', '--test-skip-pattern=^R11e heap$', '--test'])
  assert.ok(!args.includes('test/slow.test.ts'))
  const stale = workspace(new FakeEffects(nodeTest([passing('a')])))
  assert.equal(step('test')(context(stale, { gate: { test: { skip: { 'R11e heap': 'heap' } } } })), false)
  assert.match(stale.output, /quality\/gate\.json test\.skip names "R11e heap", which no test file declares/)
  assert.equal(stale.calls.length, 0)
})

test('test: fails when the tests fail, when no test file exists, when an exclusion matches nothing, and without records', () => {
  assert.equal(step('test')(context(workspace(new FakeEffects(nodeTest([passing('a')], 1))))), false)
  const noFiles = new FakeEffects(nodeTest([]))
  noFiles.put(DIR, 'src/index.ts', '')
  assert.equal(step('test')(context(noFiles)), false)
  assert.match(noFiles.output, /packages\/a: no test file matches test\/\*\*\/\*\.test\.ts/)
  const gone = workspace(new FakeEffects(nodeTest([])))
  assert.equal(step('test')(context(gone, { gate: { test: { exclude: { 'test/gone.test.ts': 'r' } } } })), false)
  assert.match(gone.output, /packages\/a: quality\/gate\.json excludes test\/gone\.test\.ts, which does not exist/)
  const noReport = workspace(new FakeEffects(() => 0))
  assert.equal(step('test')(context(noReport)), false)
  assert.match(noReport.output, /the test reporter wrote nothing/)
})

test('coverage: every function called, named by the tool view, against the baseline; no report or view fails', () => {
  const effects = new FakeEffects()
  effects.put(DIR, 'src/sample.ts', SAMPLE_SOURCE)
  effects.put(DIR, 'coverage/lcov.info', fixtureText('lcov.info'))
  effects.put(ROOT, '.metrics/tool-view.json', VIEW)
  assert.equal(step('coverage')(context(effects)), false)
  assert.match(effects.output, /coverage: src\/sample\.ts unused: never called by the tests/)
  effects.put(
    DIR,
    'quality/coverage-baseline.json',
    JSON.stringify({ exempt: [{ file: 'src/sample.ts', function: 'unused', reason: 'fixture' }] }),
  )
  assert.equal(step('coverage')(context(effects)), true)
  effects.remove(join(ROOT, '.metrics/tool-view.json'))
  assert.equal(step('coverage')(context(effects)), false)
  assert.match(effects.output, /coverage: packages\/a: no tool view; the measured step writes it/)
  const noReport = new FakeEffects()
  assert.equal(step('coverage')(context(noReport)), false)
  assert.match(noReport.output, /packages\/a: no coverage report/)
})

test('a rewrite refuses when anything is worse, and otherwise holds the tightened file until the run ends', () => {
  const effects = new FakeEffects()
  effects.put(DIR, 'src/sample.ts', SAMPLE_SOURCE)
  effects.put(DIR, 'coverage/lcov.info', fixtureText('lcov.info'))
  effects.put(ROOT, '.metrics/tool-view.json', VIEW)
  const refused = context(effects, { rewrite: true })
  assert.equal(step('coverage')(refused), false)
  assert.match(effects.output, /not rewriting packages\/a\/quality\/coverage-baseline\.json: the results got worse/)
  assert.equal(refused.writes.size, 0)
  effects.put(DIR, 'coverage/lcov.info', fixtureText('lcov.info').replace('FNDA:0,unused', 'FNDA:1,unused'))
  effects.put(
    DIR,
    'quality/coverage-baseline.json',
    JSON.stringify({ exempt: [{ file: 'src/sample.ts', function: 'unused', reason: 'r' }] }),
  )
  const tightened = context(effects, { rewrite: true })
  assert.equal(step('coverage')(tightened), true)
  assert.deepEqual([...tightened.writes], [[join(DIR, 'quality/coverage-baseline.json'), undefined]])
  assert.match(
    effects.output,
    /coverage: dropped from packages\/a\/quality\/coverage-baseline\.json: src\/sample\.ts unused: covered now/,
  )
})

/** Answers a tool the way it writes its result. */
function tool(results: Record<string, string>, exit: number | null = 0): Handler {
  return (call, files) => {
    for (const [path, text] of Object.entries(results)) files.set(join(call.cwd, path), text)
    return exit
  }
}

test('crapper: removes the previous result, runs on src with the existing coverage, and judges what it wrote', () => {
  const effects = workspace(new FakeEffects(tool({ '.metrics/crap.edn': fixtureText('crap.edn') })))
  effects.put(ROOT, '.metrics/tool-view.json', VIEW)
  assert.equal(step('crapper')(context(effects)), false)
  assert.deepEqual(effects.calls[0], {
    command: join(ROOT, '.tools/bin/crapper'),
    args: ['--use-existing-coverage', 'src'],
    cwd: DIR,
  })
  assert.match(effects.output, /crapper: src\/sample\.ts grade: CRAP 10\.0, limit is under 10/)
  effects.put(
    DIR,
    'quality/crap-baseline.json',
    JSON.stringify({ functions: [{ file: 'src/sample.ts', function: 'grade', crap: 10 }] }),
  )
  assert.equal(step('crapper')(context(effects)), true)
})

test('crapper: a result left from an earlier run is not judged, and a workspace without sources fails', () => {
  const silent = workspace(new FakeEffects(() => 0))
  silent.put(ROOT, '.metrics/tool-view.json', VIEW)
  silent.put(DIR, '.metrics/crap.edn', '{:entries []}')
  assert.equal(step('crapper')(context(silent)), false)
  assert.match(silent.output, /packages\/a: crapper wrote no result/)
  const crashed = workspace(new FakeEffects(tool({ '.metrics/crap.edn': fixtureText('crap.edn') }, 2)))
  crashed.put(ROOT, '.metrics/tool-view.json', VIEW)
  assert.equal(step('crapper')(context(crashed)), false)
  assert.match(crashed.output, /packages\/a: crapper exited 2/)
  const empty = new FakeEffects(tool({ '.metrics/crap.edn': '{:entries []}' }))
  empty.put(ROOT, '.metrics/tool-view.json', VIEW)
  empty.put(DIR, 'test/a.test.ts', '')
  assert.equal(step('crapper')(context(empty)), false)
  assert.match(empty.output, /packages\/a: no source files under src\//)
  assert.equal(empty.calls.length, 0)
})

test('dryer: runs once over every workspace src at the threshold, from fresh output', () => {
  const effects = new FakeEffects(tool({ '.metrics/dry.edn': fixtureText('dry.edn') }))
  assert.equal(step('dryer')(context(effects)), false)
  assert.deepEqual(effects.calls[0], {
    command: join(ROOT, '.tools/bin/dryer'),
    args: ['--threshold', '0.8', `${WS}/src`],
    cwd: ROOT,
  })
  assert.match(effects.output, /dryer: similarity 1\.00: src\/sample\.ts:24-30 and src\/sample\.ts:32-38/)
  const silent = new FakeEffects(() => 0)
  silent.put(ROOT, '.metrics/dry.edn', '{:candidates []}')
  assert.equal(step('dryer')(context(silent)), false)
  assert.match(silent.output, /dryer wrote no result/)
  assert.equal(step('dryer')(context(new FakeEffects(tool({ '.metrics/dry.edn': '{:candidates []}' })))), true)
})

// --- mutator --------------------------------------------------------------------------------------------------------

const ISADULT_ID = JSON.stringify(['src/sample.ts', 721, 723, '>=', '>'])
const ISADULT_ENTRY = { file: 'src/sample.ts', function: 'isAdult', from: '>=', to: '>', line: 'return age >= 18' }
const SUMODD_ENTRY = { file: 'src/sample.ts', function: 'sumOdd', from: '0', to: '1', line: 'let total = 0' }

/** mutator writes the sample's snapshots; main/copies.ts answers each mutant of the second look with `runs`. */
function mutatorMachine(runs: (mutant: Mutant) => Run = () => PASSED, exit: number | null = 3): Handler {
  return machine({
    mutator: tool(
      {
        '.metrics/mutate/sample.edn': fixtureText('sample.edn'),
        '.metrics/mutate/sample.Counter.edn': fixtureText('sample.Counter.edn'),
      },
      exit,
    ),
    copies: copies((job) => {
      const plan = readPlan(job['plan'], new Where('plan'))
      return {
        baselines: [{ argv: ['node'], run: PASSED }],
        outcomes: plan.mutants.map((m) => ({ id: m.id, run: runs(m) })),
      }
    }),
  })
}

function plannedMutants(effects: FakeEffects): Mutant[] {
  const job = JSON.parse(effects.read(join(DIR, '.metrics/mutants-job.json')) ?? '{}') as Record<string, unknown>
  return [...readPlan(job['plan'], new Where('plan')).mutants]
}

test('mutator: every mutant from scratch in four workers by default, one test file at a time, with preserved symlinks', () => {
  const effects = workspace(new FakeEffects(mutatorMachine()))
  effects.put(DIR, '.metrics/mutate/deleted.edn', '{:outcomes {} :forms []}')
  effects.put(DIR, 'target/mutation-workers/run-ended/worker-0/src/sample.ts', 'a mutant of a run that was ended')
  assert.equal(step('mutator')(context(effects)), false)
  const [call] = effects.calls
  assert.ok(call)
  assert.equal(call.command, process.execPath)
  assert.deepEqual(call.args, [
    MUTATOR,
    join(ROOT, '.tools/bin/mutator'),
    '--mutate-all',
    '--use-existing-coverage',
    '--max-workers',
    '4',
    '--test-command',
    mutatorCommand(
      parseGateConfig(undefined, 'gate.json'),
      ['test/index.test.ts'],
      { hook: HOOK, watchdog: WATCHDOG, firstFailure: FIRST_FAILURE, afterFailure: AFTER_FAILURE },
      NOTES,
    ),
    'src',
  ])
  assert.equal(effects.read(join(DIR, '.metrics/mutate/deleted.edn')), undefined)
  assert.equal(effects.read(join(DIR, 'target/mutation-workers/run-ended/worker-0/src/sample.ts')), undefined)
  assert.match(effects.output, /mutator: survived: src\/sample\.ts isAdult >= -> > in `return age >= 18`/)
  assert.match(effects.output, /mutator: uncovered: src\/sample\.ts defn\/unused, 1 site\(s\)/)
})

test('mutator: the second look runs as many canaries as workers, each a plain run of the worker tests with the reporter', () => {
  const effects = workspace(new FakeEffects(mutatorMachine()))
  step('mutator')(context(effects, { gate: { mutator: { workers: 2, run: { flags: ['--test-force-exit'] } } } }))
  assert.equal(effects.calls[0]?.args[5], '2')
  const mutants = plannedMutants(effects)
  assert.deepEqual(
    mutants.map((m) => m.id),
    ['canary 1', 'canary 2'],
  )
  assert.deepEqual(mutants[0]?.command, {
    argv: [
      process.execPath,
      '--test-force-exit',
      '--test-concurrency=1',
      '--test',
      `--test-reporter=${REPORTER}`,
      '--test-reporter-destination=.gate-events.jsonl',
      'test/index.test.ts',
    ],
    timeoutMs: 600_000,
    events: '.gate-events.jsonl',
  })
  assert.equal(
    (JSON.parse(effects.read(join(DIR, '.metrics/mutants-job.json')) ?? '{}') as { plan: { copies: number } }).plan
      .copies,
    2,
  )
})

test('mutator: a red canary means no verdict', () => {
  const effects = workspace(
    new FakeEffects(
      mutatorMachine((m) =>
        m.id === 'canary 3' ? { status: 'failed', why: ['✖ flaky'], failing: ['test/index.test.ts'] } : PASSED,
      ),
    ),
  )
  effects.put(DIR, 'quality/mutation-baseline.json', JSON.stringify({ survivors: [ISADULT_ENTRY] }))
  assert.equal(step('mutator')(context(effects)), false)
  assert.match(effects.output, /mutator: packages\/a: the unmutated tests failed 1 of 4 runs at once \(✖ flaky\)/)
})

/** The worker leaves out test/types.test.ts, which confirm runs. */
const CONFIRM = { mutator: { run: { exclude: { 'test/types.test.ts': 'tsc' } }, confirm: {} } }

test('mutator confirm: a survivor killed in a full copy by a test the worker did not run is no survivor', () => {
  const kill = (m: Mutant): Run =>
    m.id === ISADULT_ID ? { status: 'failed', why: ['✖ types'], failing: ['test/types.test.ts'] } : PASSED
  const effects = workspace(new FakeEffects(mutatorMachine(kill)))
  effects.put(DIR, 'test/slow.test.ts', '')
  effects.put(DIR, 'test/types.test.ts', '')
  const gate = {
    mutator: { run: { exclude: { 'test/types.test.ts': 'tsc' } }, confirm: { exclude: { 'test/slow.test.ts': 'r' } } },
  }
  assert.equal(step('mutator')(context(effects, { gate })), false)
  const confirm = plannedMutants(effects).find((m) => m.id === ISADULT_ID)
  assert.deepEqual(confirm?.files, [
    { path: 'src/sample.ts', text: `${SAMPLE_SOURCE.slice(0, 721)}>${SAMPLE_SOURCE.slice(723)}` },
  ])
  // Only the confirm tests the worker did not run: a failure in the others would count for nothing.
  assert.deepEqual(confirm.command.argv.slice(-2), [
    '--test-reporter-destination=.gate-events.jsonl',
    'test/types.test.ts',
  ])
  assert.match(effects.output, /second look: 1 of 1 survivors killed in a full copy/)
  assert.doesNotMatch(effects.output, /survived: src\/sample\.ts/)
})

test('mutator confirm: with no test the worker did not run, a survivor runs no more and stays', () => {
  const effects = workspace(new FakeEffects(mutatorMachine()))
  effects.put(DIR, 'test/slow.test.ts', '')
  const gate = { mutator: { confirm: { exclude: { 'test/slow.test.ts': 'r' } } } }
  assert.equal(step('mutator')(context(effects, { gate })), false)
  assert.equal(
    plannedMutants(effects).some((m) => m.id === ISADULT_ID),
    false,
  )
  assert.match(effects.output, /second look: 0 of 1 survivors killed in a full copy/)
  assert.match(effects.output, /survived: src\/sample\.ts isAdult/)
})

test('mutator confirm: a kill only in tests the worker passed keeps the survivor; a run timing out twice is undecided', () => {
  const load = workspace(
    new FakeEffects(
      mutatorMachine((m) =>
        m.id === ISADULT_ID ? { status: 'failed', why: [], failing: ['test/index.test.ts'] } : PASSED,
      ),
    ),
  )
  load.put(DIR, 'test/types.test.ts', '')
  assert.equal(step('mutator')(context(load, { gate: CONFIRM })), false)
  assert.match(load.output, /only in tests mutator's worker passed \(test\/index\.test\.ts\); kept/)
  assert.match(load.output, /survived: src\/sample\.ts isAdult/)
  const slow = workspace(
    new FakeEffects(mutatorMachine((m) => (m.id === ISADULT_ID ? { status: 'timed out', why: [] } : PASSED))),
  )
  slow.put(DIR, 'test/types.test.ts', '')
  assert.equal(step('mutator')(context(slow, { gate: CONFIRM })), false)
  assert.match(
    slow.output,
    /isAdult .*: timed out twice in a full copy, so whether it survives is not known; run it alone/,
  )
})

test('mutator confirm: a recheck runs every confirm test, those the worker ran included', () => {
  const effects = workspace(new FakeEffects(mutatorMachine()))
  effects.put(DIR, 'test/types.test.ts', '')
  effects.put(DIR, 'quality/mutation-baseline.json', JSON.stringify({ survivors: [ISADULT_ENTRY, SUMODD_ENTRY] }))
  step('mutator')(context(effects, { gate: CONFIRM }))
  const recheck = plannedMutants(effects).find((m) => m.files[0]?.text.includes('let total = 1') === true)
  assert.deepEqual(recheck?.command.argv.slice(-2), ['test/index.test.ts', 'test/types.test.ts'])
})

test('mutator: a test test.uncounted names that the worker would run stops the step before mutator runs', () => {
  const name = 'test/index.test.ts > a todo'
  const effects = workspace(new FakeEffects(mutatorMachine()))
  assert.equal(step('mutator')(context(effects, { gate: { test: { uncounted: { [name]: 'todo' } } } })), false)
  assert.deepEqual(effects.calls, [])
  assert.match(
    effects.output,
    /mutator: packages\/a: mutator\.run runs test\/index\.test\.ts > a todo, which test\.uncounted names: a todo test that fails would end every run of mutator's test command, the unmutated one too; exclude its file from mutator\.run or skip it there by name/,
  )
})

test('mutator: an uncounted test in a file the worker leaves out, or skipped there by name, is no problem', () => {
  const config = (gate: unknown) => parseGateConfig(JSON.stringify(gate), 'gate.json')
  const uncounted = { 'test/a.test.ts > suite > a todo': 'todo', 'test/b.test.ts > other': 'todo' }
  assert.deepEqual(uncountedRun(config({ test: { uncounted } }), ['test/c.test.ts', 'test/a.test.tsx']), [])
  const skipped = config({ test: { uncounted }, mutator: { run: { skip: { 'a todo': 'todo' } } } })
  assert.deepEqual(uncountedRun(skipped, ['test/a.test.ts']), [])
  assert.equal(uncountedRun(skipped, ['test/a.test.ts', 'test/b.test.ts']).length, 1)
  assert.match(
    uncountedRun(config({ test: { uncounted } }), ['test/a.test.ts'])[0] ?? '',
    /^mutator\.run runs test\/a\.test\.ts > suite > a todo,/,
  )
})

test('mutator: a baseline survivor mutator killed is rechecked; it is stale only when the recheck kills it too', () => {
  const sumOddZero = (m: Mutant): boolean => m.files[0]?.text.includes('let total = 1') === true
  const revived = workspace(new FakeEffects(mutatorMachine()))
  revived.put(DIR, 'quality/mutation-baseline.json', JSON.stringify({ survivors: [ISADULT_ENTRY, SUMODD_ENTRY] }))
  revived.put(DIR, 'quality/coverage-baseline.json', '')
  const judged = context(revived)
  assert.equal(step('mutator')(judged), false)
  assert.ok(plannedMutants(revived).some(sumOddZero))
  assert.match(revived.output, /sumOdd 0 -> 1 in `let total = 0`: killed by mutator, but it passed its recheck/)
  assert.doesNotMatch(revived.output, /drop it from the baseline/)
  const killed = workspace(
    new FakeEffects(
      mutatorMachine((m) => (sumOddZero(m) ? { status: 'failed', why: [], failing: ['test/index.test.ts'] } : PASSED)),
    ),
  )
  killed.put(DIR, 'quality/mutation-baseline.json', JSON.stringify({ survivors: [ISADULT_ENTRY, SUMODD_ENTRY] }))
  assert.equal(step('mutator')(context(killed)), false)
  assert.match(killed.output, /sumOdd 0 -> 1 in `let total = 0`: killed now, drop it from the baseline/)
  // An entry for a line the source no longer has: no mutant to recheck, and the finding says the code is gone.
  const gone = workspace(new FakeEffects(mutatorMachine()))
  const removed = { ...SUMODD_ENTRY, line: 'let sum = 0' }
  gone.put(DIR, 'quality/mutation-baseline.json', JSON.stringify({ survivors: [ISADULT_ENTRY, removed] }))
  assert.equal(step('mutator')(context(gone)), false)
  assert.equal(plannedMutants(gone).some(sumOddZero), false)
  assert.match(
    gone.output,
    /sumOdd 0 -> 1 in `let sum = 0`: gone, no mutant of this run has this name \(its code was removed or changed\); drop it from the baseline \(npm run baselines tightens it\)/,
  )
})

test('mutator: a kill a migration lists as new is rechecked: one that passes is listed with its labels, else it fails', () => {
  const sumOddZero = (m: Mutant): boolean => m.files[0]?.text.includes('let total = 1') === true
  const migration: WorkspaceMigration = {
    ...noMigration(),
    adopt: true,
    survivors: [
      { where: 'm.json survivors[0]', new: { ...SUMODD_ENTRY, nth: 1 }, labels: { class: 'equivalent', note: 'n' } },
    ],
  }
  const revived = workspace(new FakeEffects(mutatorMachine()))
  assert.equal(step('mutator')(context(revived, { rewrite: true, migration })), false)
  assert.ok(plannedMutants(revived).some(sumOddZero))
  assert.match(revived.output, /sumOdd 0 -> 1 in `let total = 0`: killed by mutator, but it passed its recheck/)
  assert.match(
    revived.output,
    /new: src\/sample\.ts sumOdd 0 -> 1 in `let total = 0`: class none -> "equivalent"; note none -> "n" \(m\.json survivors\[0\]\)/,
  )
  const killed = workspace(
    new FakeEffects(
      mutatorMachine((m) => (sumOddZero(m) ? { status: 'failed', why: [], failing: ['test/index.test.ts'] } : PASSED)),
    ),
  )
  assert.equal(step('mutator')(context(killed, { rewrite: true, migration })), false)
  assert.match(
    killed.output,
    /m\.json survivors\[0\]\.new: src\/sample\.ts sumOdd 0 -> 1 in `let total = 0` is killed, by mutator and again in its recheck/,
  )
})

test('mutator: a migration relabels an entry in a rewrite; one naming no entry fails before any mutant runs', () => {
  const says = (line: string): WorkspaceMigration => ({
    ...noMigration(),
    survivors: [
      { where: 'm.json survivors[0]', entry: { ...ISADULT_ENTRY, line, nth: 1 }, labels: { class: 'equivalent' } },
    ],
  })
  const recorded = JSON.stringify({ survivors: [{ ...ISADULT_ENTRY, class: 'dead' }] })
  const relabelled = workspace(new FakeEffects(mutatorMachine()))
  relabelled.put(DIR, 'quality/mutation-baseline.json', recorded)
  // The sample's uncovered site fails the step either way; what the migration did is listed before that.
  assert.equal(step('mutator')(context(relabelled, { rewrite: true, migration: says(ISADULT_ENTRY.line) })), false)
  assert.match(
    relabelled.output,
    /mutator migrated in packages\/a\/quality\/mutation-baseline\.json: relabelled: src\/sample\.ts isAdult >= -> > in `return age >= 18`: class "dead" -> "equivalent" \(m\.json survivors\[0\]\)/,
  )
  const unknown = workspace(new FakeEffects(mutatorMachine()))
  unknown.put(DIR, 'quality/mutation-baseline.json', recorded)
  assert.equal(step('mutator')(context(unknown, { rewrite: true, migration: says('return age > 18') })), false)
  assert.match(
    unknown.output,
    /mutator: m\.json survivors\[0\]\.entry: quality\/mutation-baseline\.json has no entry src\/sample\.ts isAdult >= -> > in `return age > 18`/,
  )
  assert.equal(unknown.calls.length, 0)
})

test('mutator: exit 0 and 3 are verdicts to judge; any other exit fails without one; no sources fails first', () => {
  const red = workspace(new FakeEffects(mutatorMachine(() => PASSED, 2)))
  assert.equal(step('mutator')(context(red)), false)
  assert.match(red.output, /mutator: packages\/a: mutator exited 2: the unmutated tests failed in its worker/)
  for (const exit of [1, null]) {
    const crashed = workspace(new FakeEffects(mutatorMachine(() => PASSED, exit)))
    assert.equal(step('mutator')(context(crashed)), false, String(exit))
    assert.match(
      crashed.output,
      /mutator: packages\/a: mutator (crashed \(exit 1\)|was killed by a signal): a fault of the tool, not a mutation result/,
    )
    assert.doesNotMatch(crashed.output, /survived/)
  }
  const suite = workspace(new FakeEffects(mutatorMachine()))
  suite.put(DIR, 'test/index.test.ts', "describe('slow ones', () => {})")
  assert.equal(step('mutator')(context(suite, { gate: { mutator: { run: { skip: { 'slow ones': 'r' } } } } })), false)
  assert.match(suite.output, /packages\/a: quality\/gate\.json mutator\.run\.skip names "slow ones", a suite/)
  assert.equal(suite.calls.length, 0)
  const untested = new FakeEffects(mutatorMachine())
  untested.put(DIR, 'src/sample.ts', SAMPLE_SOURCE)
  assert.equal(step('mutator')(context(untested)), false)
  assert.match(untested.output, /packages\/a: no test file matches/)
  assert.equal(untested.calls.length, 0)
  const empty = new FakeEffects(mutatorMachine())
  empty.put(DIR, 'test/a.test.ts', '')
  assert.equal(step('mutator')(context(empty)), false)
  assert.match(empty.output, /packages\/a: no source files under src\//)
  assert.equal(empty.calls.length, 0)
})

test('mutator: what the test command noted of unmutated runs that failed is logged whatever the verdict, and deleted', () => {
  const noted = (exit: number): FakeEffects => {
    const effects = workspace(
      new FakeEffects(
        machine({
          mutator: (call, files) => {
            // The step leaves the notes empty for the command, which appends to them.
            assert.equal(files.get(NOTES), '')
            files.set(NOTES, 'failed once: test/a.test.ts > flaky\n\nfailed again: test/a.test.ts > flaky\n')
            return tool({}, exit)(call, files)
          },
        }),
      ),
    )
    effects.put(DIR, 'target/unmutated-failures.log', 'left by a run that was ended\n')
    step('mutator')(context(effects))
    return effects
  }
  for (const exit of [2, 0]) {
    const effects = noted(exit)
    assert.match(
      effects.output,
      / {2}mutator: packages\/a: failed once: test\/a\.test\.ts > flaky\n {2}mutator: packages\/a: failed again: test\/a\.test\.ts > flaky\n/,
    )
    assert.doesNotMatch(effects.output, /left by a run that was ended/)
    assert.equal(effects.read(NOTES), undefined)
  }
  // Notes the command could not keep (deleted under it) are no notes.
  const gone = workspace(
    new FakeEffects(
      machine({
        mutator: (call, files) => {
          files.delete(NOTES)
          return tool({}, 2)(call, files)
        },
      }),
    ),
  )
  assert.equal(step('mutator')(context(gone)), false)
  assert.match(gone.output, /mutator exited 2/)
})

test('mutator: moved source bytes give no verdict', () => {
  const moved = workspace(new FakeEffects(mutatorMachine()))
  moved.put(DIR, 'src/sample.ts', `// a new first line\n${SAMPLE_SOURCE}`)
  assert.equal(step('mutator')(context(moved)), false)
  assert.match(moved.output, /packages\/a: src\/sample\.ts .*: the source changed since mutator read it/)
})

test('a migration adopts findings into a baseline only where none exists, and lists what it paired', () => {
  const adopt: WorkspaceMigration = { moves: [], adopt: true, survivors: [] }
  const first = workspace(new FakeEffects(tool({ '.metrics/crap.edn': fixtureText('crap.edn') })))
  first.put(ROOT, '.metrics/tool-view.json', VIEW)
  const firstRun = context(first, { rewrite: true, migration: adopt })
  assert.equal(step('crapper')(firstRun), true)
  assert.match(
    first.output,
    /crapper migrated in packages\/a\/quality\/crap-baseline\.json: adopted: src\/sample\.ts grade CRAP 10\.0/,
  )
  assert.deepEqual(JSON.parse(firstRun.writes.get(join(DIR, 'quality/crap-baseline.json')) ?? ''), {
    functions: [{ file: 'src/sample.ts', function: 'grade', crap: 10 }],
  })
  first.put(
    DIR,
    'quality/crap-baseline.json',
    JSON.stringify({ functions: [{ file: 'src/sample.ts', function: 'isAdult', crap: 11 }] }),
  )
  assert.equal(step('crapper')(context(first, { rewrite: true, migration: adopt })), false)
  assert.match(first.output, /not rewriting packages\/a\/quality\/crap-baseline\.json/)
})

// --- --changed --------------------------------------------------------------------------------------------------------

const scoped = (...files: string[]): WorkspaceScope => ({ whole: undefined, files: new Set(files) })
const OTHER_ENTRY = { file: 'src/other.ts', function: 'f', from: '<', to: '<=', line: 'return a < b' }

test('mutator --changed: mutates the changed sources only, and judges only the entries for files in scope', () => {
  const effects = workspace(new FakeEffects(mutatorMachine()))
  effects.put(DIR, 'src/other.ts', 'export function f(a: number, b: number) {\n  return a < b\n}\n')
  effects.put(DIR, 'quality/mutation-baseline.json', JSON.stringify({ survivors: [ISADULT_ENTRY, OTHER_ENTRY] }))
  // The sample leaves a site uncovered, so the step fails; but on the changed file's findings alone.
  assert.equal(step('mutator')(context(effects, { scope: scoped('src/sample.ts', 'test/index.test.ts') })), false)
  const [call] = effects.calls
  assert.ok(call)
  assert.equal(call.args.at(-1), 'src/sample.ts')
  assert.equal(call.args.includes('src'), false)
  assert.match(effects.output, /uncovered: src\/sample\.ts/)
  // The entry for src/other.ts, which did not run, is not stale (its code is not gone).
  assert.doesNotMatch(effects.output, /other\.ts/)
  // The whole workspace in scope gives mutator src, as without --changed.
  const whole = workspace(new FakeEffects(mutatorMachine()))
  step('mutator')(context(whole, { scope: { whole: 'its quality/gate.json changed', files: new Set() } }))
  assert.equal(whole.calls[0]?.args.at(-1), 'src')
})

test("mutator --changed: with no source in scope no mutant runs; a deleted file's entries are gone, the rest kept", () => {
  const effects = workspace(new FakeEffects(mutatorMachine()))
  const deleted = { ...OTHER_ENTRY, file: 'src/deleted.ts' }
  effects.put(DIR, 'quality/mutation-baseline.json', JSON.stringify({ survivors: [ISADULT_ENTRY, deleted] }))
  assert.equal(step('mutator')(context(effects, { scope: scoped('test/index.test.ts') })), true)
  assert.deepEqual(effects.calls, [])
  assert.match(effects.output, /mutator: packages\/a: no source file in scope, so no mutant runs/)
  const gone = context(effects, { rewrite: true, scope: scoped('src/deleted.ts') })
  assert.equal(step('mutator')(gone), true)
  assert.deepEqual(effects.calls, [])
  assert.match(effects.output, /dropped from .*src\/deleted\.ts f < -> <= in `return a < b`: gone/)
  const written = JSON.parse(gone.writes.get(join(DIR, 'quality/mutation-baseline.json')) ?? '{}') as {
    survivors: unknown[]
  }
  assert.deepEqual(written.survivors, [ISADULT_ENTRY])
})

test('mutator --changed: the files a migration moves name are mutated and their entries judged, changed or not', () => {
  const effects = workspace(new FakeEffects(mutatorMachine()))
  effects.put(DIR, 'quality/mutation-baseline.json', JSON.stringify({ survivors: [OTHER_ENTRY] }))
  const migration: WorkspaceMigration = {
    ...noMigration(),
    moves: [{ from: { file: 'src/other.ts' }, to: [{ file: 'src/sample.ts' }] }],
  }
  assert.equal(step('mutator')(context(effects, { migration, scope: scoped('test/index.test.ts') })), false)
  // The file the move names is mutated too, though it did not change.
  assert.equal(effects.calls[0]?.args.at(-1), 'src/sample.ts')
  assert.match(effects.output, /src\/other\.ts f < -> <= in `return a < b`: gone/)
})

test('catalog --changed: the job names the files in scope, or none when the catalog itself changed', () => {
  const effects = workspace(new FakeEffects(machine({ copies: copies(() => report([])) })))
  effects.put(DIR, 'mutations.mjs', 'export default []')
  const gate = { catalog: true }
  const job = (): Record<string, unknown> =>
    JSON.parse(effects.read(join(DIR, '.metrics/catalog-job.json')) ?? '') as Record<string, unknown>
  assert.equal(step('catalog')(context(effects, { gate, scope: scoped('src/sample.ts') })), true)
  assert.deepEqual(job()['only'], ['src/sample.ts'])
  assert.equal(step('catalog')(context(effects, { gate, scope: scoped('src/sample.ts', 'mutations.mjs') })), true)
  assert.equal(job()['only'], undefined)
})
