import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseArguments, parseRootManifest, runCheck, selectSteps } from '../src/check.ts'
import type { Context } from '../src/context.ts'
import { withinBudget } from '../src/budget.ts'
import { parseGateConfig } from '../src/gate-config.ts'
import type { Step } from '../src/steps.ts'
import { FakeEffects, type Handler } from './fake-effects.ts'
import { fakeGit } from './fake-git.ts'

const ROOT = '/repo'

function recording(passing: Record<string, boolean>, seen: string[], contexts: Context[] = []): Step[] {
  const names = ['lockfile', 'tools', 'test', 'coverage', 'crapper']
  const needs: Record<string, string[]> = { coverage: ['test'], crapper: ['test', 'tools'] }
  return names.map((name) => ({
    name,
    needs: needs[name] ?? [],
    level: name === 'crapper' ? 'full' : 'fast',
    run: (ctx: Context) => {
      seen.push(name)
      contexts.push(ctx)
      if (name === 'coverage') ctx.writes.set(join(ROOT, 'packages/a/quality/coverage-baseline.json'), 'tightened\n')
      if (name === 'test') ctx.writes.set(join(ROOT, 'packages/a/quality/gone.json'), undefined)
      return passing[name] ?? true
    },
  }))
}

function repo(handler?: Handler): FakeEffects {
  const effects = new FakeEffects(handler)
  effects.put(ROOT, 'package.json', JSON.stringify({ workspaces: ['packages/a', 'scripts'] }))
  return effects
}

/** A clock that advances 250 ms per reading. */
function clock(): () => number {
  let now = 0
  return () => (now += 250)
}

test('the root manifest must list at least one workspace, as paths', () => {
  assert.deepEqual(parseRootManifest(JSON.stringify({ workspaces: ['packages/a'] })), ['packages/a'])
  for (const [text, message] of [
    [undefined, 'package.json: is missing'],
    ['{"workspaces": []}', 'package.json workspaces: lists none, so the gate would check nothing'],
    ['[]', 'package.json: must be an object'],
    ['{}', 'package.json workspaces: must be an array'],
    ['{"workspaces": [1]}', 'package.json workspaces[0]: must be a string'],
  ] as const) {
    assert.throws(() => parseRootManifest(text), { message }, String(text))
  }
})

test('the command line: steps, --full, --rewrite-baselines, --changed, and --migrate only with a rewrite', () => {
  assert.deepEqual(parseArguments(['lint', '--full']), {
    steps: ['lint'],
    full: true,
    rewrite: false,
    migrate: undefined,
    changed: false,
  })
  assert.deepEqual(parseArguments(['--rewrite-baselines', '--migrate=m.json']), {
    steps: [],
    full: false,
    rewrite: true,
    migrate: 'm.json',
    changed: false,
  })
  assert.equal(
    parseArguments(['--migrate=m.json']),
    '--migrate only goes with --rewrite-baselines: a migration rewrites the baselines',
  )
  assert.equal(
    parseArguments(['--rewrite-baselines', '--migrate=a', '--migrate=b']),
    '--migrate is given more than once',
  )
  assert.equal(parseArguments(['--fast']), 'unknown option --fast')
  assert.deepEqual(parseArguments(['mutator', '--changed']), {
    steps: ['mutator'],
    full: false,
    rewrite: false,
    migrate: undefined,
    changed: true,
  })
})

test('no step named means the fast check, or every step with --full; a step brings the steps it needs, in gate order', () => {
  const steps = recording({}, [])
  const names = (asked: string[], full = false) => {
    const chosen = selectSteps(steps, asked, full)
    return typeof chosen === 'string' ? chosen : chosen.map((s) => s.name)
  }
  assert.deepEqual(names([]), ['lockfile', 'tools', 'test', 'coverage'])
  assert.deepEqual(names([], true), ['lockfile', 'tools', 'test', 'coverage', 'crapper'])
  assert.deepEqual(names(['crapper']), ['tools', 'test', 'crapper'])
  assert.deepEqual(names(['coverage', 'lockfile']), ['lockfile', 'test', 'coverage'])
  assert.equal(
    names(['lnt', 'crapper', 'x']),
    'unknown step lnt, x; the steps are lockfile, tools, test, coverage, crapper',
  )
})

test('all steps of the full check passing: exit 0, a summary line with the time of each', () => {
  const seen: string[] = []
  const contexts: Context[] = []
  const effects = repo()
  assert.equal(runCheck(['--full'], ROOT, effects, clock(), recording({}, seen, contexts)), 0)
  assert.deepEqual(seen, ['lockfile', 'tools', 'test', 'coverage', 'crapper'])
  assert.deepEqual(contexts[0]?.workspaces, [
    {
      path: 'packages/a',
      dir: join(ROOT, 'packages/a'),
      config: parseGateConfig(undefined, 'packages/a/quality/gate.json'),
    },
    { path: 'scripts', dir: join(ROOT, 'scripts'), config: parseGateConfig(undefined, 'scripts/quality/gate.json') },
  ])
  assert.ok(effects.lines.includes('\n=== lockfile'))
  assert.ok(effects.lines.includes('pass  lockfile        0.3 s'))
  assert.ok(effects.lines.includes('pass  crapper         0.3 s'))
  assert.ok(!effects.output.includes('stopped'))
})

test('on a machine, every workspace runs within the budget of test processes: half its cores, or the variable', () => {
  const contexts: Context[] = []
  const effects = repo()
  effects.put(
    ROOT,
    'packages/a/quality/gate.json',
    JSON.stringify({ mutator: { workers: 4, run: { flags: ['--test-concurrency=4'] } } }),
  )
  const machine = { processes: undefined, cores: 18 }
  assert.equal(runCheck(['lockfile'], ROOT, effects, clock(), recording({}, [], contexts), machine), 0)
  assert.deepEqual(
    contexts.map((c) => c.budget),
    [9],
  )
  const own = parseGateConfig(effects.read(join(ROOT, 'packages/a/quality/gate.json')), 'packages/a/quality/gate.json')
  assert.deepEqual(
    contexts.flatMap((c) => c.workspaces.map((ws) => ws.config)),
    [withinBudget(own, 9), withinBudget(parseGateConfig(undefined, 'scripts/quality/gate.json'), 9)],
  )
  assert.equal(
    runCheck(['lockfile'], ROOT, effects, clock(), recording({}, [], contexts), { processes: '18', cores: 18 }),
    0,
  )
  assert.deepEqual(
    contexts.map((c) => c.budget),
    [9, 18],
  )
  const seen: string[] = []
  assert.equal(runCheck(['lockfile'], ROOT, effects, clock(), recording({}, seen), { processes: 'all', cores: 18 }), 1)
  assert.deepEqual(seen, [])
  assert.match(
    effects.output,
    /FEISHU_CC_GATE_PROCESSES=all: must be a whole number of test processes from 1 to 18, the cores of this machine/,
  )
})

test("each workspace's quality/gate.json is read once, before the steps run, and named in its errors", () => {
  const contexts: Context[] = []
  const effects = repo()
  effects.put(ROOT, 'packages/a/quality/gate.json', JSON.stringify({ typecheck: 'test/tsconfig.json' }))
  assert.equal(runCheck(['lockfile'], ROOT, effects, clock(), recording({}, [], contexts)), 0)
  assert.deepEqual(
    contexts[0]?.workspaces.map((ws) => ws.config.typecheck),
    [[{ project: 'test/tsconfig.json' }], [{ project: '.' }]],
  )
  effects.put(ROOT, 'scripts/quality/gate.json', JSON.stringify({ mutator: { wokers: 2 } }))
  const seen: string[] = []
  assert.equal(runCheck(['lockfile'], ROOT, effects, clock(), recording({}, seen)), 1)
  assert.deepEqual(seen, [])
  assert.equal(
    effects.lines.at(-1)?.split(' (')[0],
    'scripts/quality/gate.json mutator: "wokers": not a key the gate reads',
  )
})

test('the first failing step stops the run: exit 1, and the summary says how many steps did not run', () => {
  const seen: string[] = []
  const effects = repo()
  assert.equal(runCheck(['--full'], ROOT, effects, clock(), recording({ test: false }, seen)), 1)
  assert.deepEqual(seen, ['lockfile', 'tools', 'test'])
  assert.ok(effects.lines.includes('FAIL  test            0.3 s'))
  assert.ok(effects.lines.includes('stopped: 2 step(s) not run'))
  const fast = repo()
  assert.equal(runCheck([], ROOT, fast, clock(), recording({ test: false }, [])), 1)
  assert.ok(fast.lines.includes('stopped: 1 step(s) not run'))
  assert.equal(runCheck(['lockfile'], ROOT, repo(), clock(), recording({ lockfile: false }, [])), 1)
})

test('an unknown step or option runs nothing and exits 1 with what is wrong', () => {
  const seen: string[] = []
  const effects = repo()
  assert.equal(runCheck(['lnt'], ROOT, effects, clock(), recording({}, seen)), 1)
  assert.equal(runCheck(['--migrate=x'], ROOT, effects, clock(), recording({}, seen)), 1)
  assert.deepEqual(seen, [])
  assert.match(effects.output, /unknown step lnt; the steps are lockfile, tools, test, coverage, crapper/)
  assert.match(effects.output, /--migrate only goes with --rewrite-baselines/)
})

test('--rewrite-baselines writes every baseline the steps tightened, but only when every chosen step passed', () => {
  const contexts: Context[] = []
  const effects = repo()
  effects.put(ROOT, 'packages/a/quality/gone.json', 'old\n')
  assert.equal(runCheck(['--rewrite-baselines', 'coverage'], ROOT, effects, clock(), recording({}, [], contexts)), 0)
  assert.deepEqual(
    contexts.map((ctx) => ctx.rewrite),
    [true, true],
  )
  assert.equal(effects.read(join(ROOT, 'packages/a/quality/coverage-baseline.json')), 'tightened\n')
  assert.equal(effects.read(join(ROOT, 'packages/a/quality/gone.json')), undefined)
  assert.match(
    effects.output,
    /baselines: deleted packages\/a\/quality\/gone\.json\nbaselines: wrote packages\/a\/quality\/coverage-baseline\.json/,
  )
  assert.doesNotMatch(effects.output, /every baseline already matches/)
  const again = runCheck(['--rewrite-baselines', 'coverage'], ROOT, effects, clock(), recording({}, []))
  assert.equal(again, 0)
  assert.match(effects.output, /baselines: every baseline already matches the results/)
  const failed = repo()
  assert.equal(runCheck(['--rewrite-baselines', '--full'], ROOT, failed, clock(), recording({ crapper: false }, [])), 1)
  assert.equal(failed.read(join(ROOT, 'packages/a/quality/coverage-baseline.json')), undefined)
  assert.match(failed.output, /baselines: nothing written, since a step failed/)
})

test('--migrate gives each workspace its moves, and the root the same moves by file, for dryer', () => {
  const contexts: Context[] = []
  const effects = repo()
  const moves = { moves: [{ from: 'packages/a/src/x.ts#f', to: ['packages/a/src/y.ts#g'] }], adopt: ['scripts'] }
  effects.put(ROOT, 'm.json', JSON.stringify(moves))
  assert.equal(
    runCheck(
      ['--rewrite-baselines', '--migrate=/repo/m.json', 'lockfile'],
      ROOT,
      effects,
      clock(),
      recording({}, [], contexts),
    ),
    0,
  )
  const [ctx] = contexts
  assert.ok(ctx)
  const { migration } = ctx
  assert.deepEqual(migration.get('packages/a')?.moves, [
    { from: { file: 'src/x.ts', function: 'f' }, to: [{ file: 'src/y.ts', function: 'g' }] },
  ])
  assert.equal(migration.get('scripts')?.adopt, true)
  assert.deepEqual(migration.get(''), {
    moves: [{ from: { file: 'packages/a/src/x.ts' }, to: [{ file: 'packages/a/src/y.ts' }] }],
    adopt: false,
    survivors: [],
  })
  const root = repo()
  root.put(ROOT, 'root.json', JSON.stringify({ adopt: ['.'] }))
  const rootContexts: Context[] = []
  assert.equal(
    runCheck(
      ['--rewrite-baselines', '--migrate=/repo/root.json', 'lockfile'],
      ROOT,
      root,
      clock(),
      recording({}, [], rootContexts),
    ),
    0,
  )
  assert.deepEqual(rootContexts[0]?.migration.get(''), { moves: [], adopt: true, survivors: [] })
  assert.equal(rootContexts[0].migration.has('.'), false)
  const missing = repo()
  assert.equal(
    runCheck(['--rewrite-baselines', '--migrate=/repo/none.json'], ROOT, missing, clock(), recording({}, [])),
    1,
  )
  assert.match(missing.output, /\/repo\/none\.json: does not exist/)
  const empty = repo()
  empty.put(ROOT, 'empty.json', '')
  assert.equal(
    runCheck(['--rewrite-baselines', '--migrate=/repo/empty.json'], ROOT, empty, clock(), recording({}, [])),
    1,
  )
  assert.match(empty.output, /\/repo\/empty\.json: is not JSON/)
})

const LISTING = '100644 blob 1\tpackage.json\n040000 tree 2\tdocs\n'
/** git as the record needs it: HEAD and abc hold the same content, def another. */
const git = (status: string, notes: Map<string, string>): Handler =>
  fakeGit(status, { HEAD: LISTING, abc: LISTING, def: '100644 blob 9\tpackage.json\n' }, notes)

test('a passing full check on a clean tree records the content it checked; check:recorded finds it', () => {
  const notes = new Map<string, string>()
  const effects = repo(git('', notes))
  assert.equal(runCheck(['--full'], ROOT, effects, clock(), recording({}, [])), 0)
  assert.match(
    effects.output,
    /full check: recorded in git notes \(refs\/notes\/full-check\) for HEAD: content [0-9a-f]{12}/,
  )
  const note = JSON.parse(notes.get('HEAD') ?? '{}') as { summary?: string }
  assert.match(
    note.summary ?? '',
    /^passed .*: lockfile 0\.3 s, tools 0\.3 s, test 0\.3 s, coverage 0\.3 s, crapper 0\.3 s$/,
  )
  assert.deepEqual((JSON.parse(notes.get('HEAD') ?? '{}') as { skipped?: unknown }).skipped, [])
  const shown = repo(git('', notes))
  assert.equal(runCheck(['--recorded', 'abc'], ROOT, shown, clock()), 0)
  assert.match(shown.output, /^abc: full check passed .*\(note on HEAD\)$/m)
  assert.match(shown.output, /^abc: no typecheck project was skipped$/m)
  const other = repo(git('', notes))
  assert.equal(runCheck(['--recorded', 'def'], ROOT, other, clock()), 1)
  assert.match(other.output, /def: no passed full check of its content is recorded/)
})

test('a check during which HEAD moves to other content records nothing', () => {
  const notes = new Map<string, string>()
  let listing = LISTING
  const effects = repo(fakeGit('', {}, notes, { 'ls-tree': () => ({ status: 0, stdout: listing }) }))
  const moving = recording({}, []).map((step) =>
    step.name === 'crapper'
      ? {
          ...step,
          run: () => {
            listing = BASE_LISTING
            return true
          },
        }
      : step,
  )
  assert.equal(runCheck(['--full'], ROOT, effects, clock(), moving), 0)
  assert.match(effects.output, /full check: not recorded: HEAD changed while the check ran/)
  assert.equal(notes.size, 0)
})

test('nothing is recorded with uncommitted changes, after a fast or partial check, or after a rewrite', () => {
  const notes = new Map<string, string>()
  const dirty = repo(git(' M scripts/src/a.ts\n', notes))
  assert.equal(runCheck(['--full'], ROOT, dirty, clock(), recording({}, [])), 0)
  assert.match(dirty.output, /full check: not recorded: the working tree has uncommitted changes/)
  for (const argv of [[], ['--full', 'lockfile'], ['--full', '--rewrite-baselines']]) {
    const effects = repo(git('', notes))
    runCheck(argv, ROOT, effects, clock(), recording({}, []))
    assert.doesNotMatch(effects.output, /full check:/, argv.join(' '))
  }
  assert.equal(notes.size, 0)
})

/** The steps of `recording`, with typecheck's part played by lockfile: it skips `skipped`. */
function skipping(skipped: Context['skipped']): Step[] {
  return recording({}, []).map((step) =>
    step.name === 'lockfile'
      ? {
          ...step,
          run: (ctx: Context) => {
            ctx.skipped.push(...skipped)
            return true
          },
        }
      : step,
  )
}

test('the record names the tsc projects the full check skipped, and check:recorded prints them', () => {
  const notes = new Map<string, string>()
  const skipped = { workspace: 'packages/mod', project: 'tsconfig.claude-code.json', needs: '.claude-plugin/x.d.ts' }
  assert.equal(runCheck(['--full'], ROOT, repo(git('', notes)), clock(), skipping([skipped])), 0)
  assert.deepEqual((JSON.parse(notes.get('HEAD') ?? '{}') as { skipped?: unknown }).skipped, [skipped])
  const shown = repo(git('', notes))
  assert.equal(runCheck(['--recorded'], ROOT, shown, clock()), 0)
  assert.match(
    shown.output,
    /^HEAD: typecheck skipped packages\/mod\/tsconfig\.claude-code\.json: \.claude-plugin\/x\.d\.ts was not there$/m,
  )
  assert.doesNotMatch(shown.output, /no typecheck project was skipped/)
})

test('check:recorded on a record written before records named skipped projects: still 0, saying it does not say', () => {
  const notes = new Map<string, string>()
  assert.equal(runCheck(['--full'], ROOT, repo(git('', notes)), clock(), recording({}, [])), 0)
  const { content, summary } = JSON.parse(notes.get('HEAD') ?? '{}') as { content: string; summary: string }
  notes.set('HEAD', JSON.stringify({ content, summary }))
  const shown = repo(git('', notes))
  assert.equal(runCheck(['--recorded'], ROOT, shown, clock()), 0)
  assert.match(shown.output, /^HEAD: full check passed .*\(note on HEAD\)$/m)
  assert.match(shown.output, /^HEAD: the record does not say which typecheck projects were skipped/m)
})

// --- --changed --------------------------------------------------------------------------------------------------------

const BASE_LISTING = '100644 blob 1\tpackage.json\n040000 tree 7\tscripts\n'

/** A history HEAD <- base, a full record on base, and packages/a/src/x.ts and an untracked test changed since. */
function history(notes: Map<string, string>, status = ''): Handler {
  return fakeGit(status, { HEAD: LISTING, base: BASE_LISTING, abc: LISTING }, notes, {
    'rev-list': () => ({ status: 0, stdout: 'head\nbase\n' }),
    diff: () => ({ status: 0, stdout: 'packages/a/src/x.ts\0docs/plan.md\0' }),
    'ls-files': () => ({ status: 0, stdout: 'packages/a/test/x.test.ts\0' }),
  })
}

/** Writes a full record of base's content on base. */
function recordBase(notes: Map<string, string>): void {
  runCheck(['--full'], ROOT, repo(fakeGit('', { HEAD: BASE_LISTING }, notes)), clock(), recording({}, []))
  notes.set('base', notes.get('HEAD') ?? '')
  notes.delete('HEAD')
}

test('--changed with no recorded check to measure from runs nothing and says to run the full check', () => {
  const seen: string[] = []
  const effects = repo(history(new Map()))
  assert.equal(runCheck(['--full', '--changed'], ROOT, effects, clock(), recording({}, seen)), 1)
  assert.deepEqual(seen, [])
  assert.match(effects.output, /--changed: no commit HEAD descends from has a recorded check to measure from/)
  const notes = new Map<string, string>()
  recordBase(notes)
  const blind = repo(
    fakeGit('', { base: BASE_LISTING }, notes, { 'rev-list': () => ({ status: 0, stdout: 'base' }), diff: () => 128 }),
  )
  assert.equal(runCheck(['--full', '--changed'], ROOT, blind, clock(), recording({}, seen)), 1)
  assert.match(blind.output, /--changed: git cannot tell what changed since base/)
})

test('check:changed measures from the nearest record, logs what is in scope, and records a changed-only check', () => {
  const notes = new Map<string, string>()
  recordBase(notes)
  const contexts: Context[] = []
  const effects = repo(history(notes))
  assert.equal(runCheck(['--full', '--changed'], ROOT, effects, clock(), recording({}, [], contexts)), 0)
  assert.match(effects.output, /^changed since base \(the full check recorded there\):$/m)
  assert.match(effects.output, /^ {2}packages\/a: 1 source file\(s\): src\/x\.ts$/m)
  assert.match(effects.output, /^ {2}scripts: no source file changed$/m)
  assert.deepEqual(contexts[0]?.scope?.workspaces.get('packages/a')?.files, new Set(['src/x.ts', 'test/x.test.ts']))
  const note = JSON.parse(notes.get('HEAD') ?? '{}') as { changed?: unknown }
  assert.deepEqual(note.changed, {
    base: 'base',
    scope: ['packages/a: 1 source file(s): src/x.ts', 'scripts: no source file changed'],
  })
  // check:recorded counts only a full record, and points at the changed-only one; with --changed it counts it.
  const strict = repo(history(notes))
  assert.equal(runCheck(['--recorded', 'abc'], ROOT, strict, clock()), 1)
  assert.match(
    strict.output,
    /abc: no passed full check of its content is recorded; a changed-only check is \(npm run check:recorded -- --changed abc\)/,
  )
  const lenient = repo(history(notes))
  assert.equal(runCheck(['--recorded', '--changed', 'abc'], ROOT, lenient, clock()), 0)
  assert.match(lenient.output, /^abc: changed-only check passed .*\(note on HEAD\)$/m)
  assert.match(lenient.output, /^abc: the mutation steps ran on what changed since base:$/m)
  assert.match(lenient.output, /^abc: {3}packages\/a: 1 source file\(s\): src\/x\.ts$/m)
  const defaulted = repo(history(notes))
  assert.equal(runCheck(['--recorded', '--changed'], ROOT, defaulted, clock()), 0)
  assert.match(defaulted.output, /^HEAD: changed-only check passed/m)
  // An empty revision names no commit, so it is not taken for HEAD.
  const empty = repo(history(notes))
  assert.equal(runCheck(['--recorded', '--changed', ''], ROOT, empty, clock()), 1)
  const nowhere = repo(fakeGit('', { other: BASE_LISTING.replace('7', '8') }, notes))
  assert.equal(runCheck(['--recorded', '--changed', 'other'], ROOT, nowhere, clock()), 1)
  assert.match(nowhere.output, /other: no passed full check of its content is recorded$/m)
})

test('--changed cannot adopt a first baseline, which needs every finding of its workspace', () => {
  const notes = new Map<string, string>()
  recordBase(notes)
  const effects = repo(history(notes))
  effects.put(ROOT, 'm.json', JSON.stringify({ moves: [], adopt: ['packages/a'] }))
  const argv = ['--full', '--changed', '--rewrite-baselines', '--migrate=/repo/m.json']
  assert.equal(runCheck(argv, ROOT, effects, clock(), recording({}, [])), 1)
  assert.match(effects.output, /--changed cannot adopt a first baseline: run without it/)
})
