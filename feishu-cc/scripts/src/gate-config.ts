// A workspace's quality/gate.json: how the gate type-checks it and runs its tests, where that differs from the
// defaults. The kernel needs one (its tests resolve the package through an export condition, one test packs and
// installs it, one measures the heap); a workspace without the file gets the defaults. Each test the gate leaves out,
// and each test whose result does not count, is named with its reason, so the file documents every test the gate does
// not hold the code to. Every key is checked: one the gate does not read fails, wherever it is nested.

import { FAILURE_VARIABLE, RUNNER_VARIABLE } from './first-failure.ts'
import {
  filled,
  flag,
  integer,
  isJsonObject,
  object,
  optionalObject,
  parseJson,
  reasons,
  strings,
  Where,
  type JsonObject,
} from './parse.ts'

/** One way of running a workspace's tests. */
export interface TestRun {
  /** node flags, after the workspace's own `node` flags; only those in FLAGS. */
  readonly flags: readonly string[]
  /** Test files left out, relative to the workspace, to the reason. */
  readonly exclude: ReadonlyMap<string, string>
  /** Tests not run, by their exact name, to the reason. node drops them from its report, so nothing else shows them. */
  readonly skip: ReadonlyMap<string, string>
}

/** The test step's run. */
export interface CountedRun extends TestRun {
  /** Tests that run but whose result does not count (marked skip, todo or expectFailure in the code, or cancelled), named
   *  `<file> > <name>` with the names of the enclosing suites, to the reason. */
  readonly uncounted: ReadonlyMap<string, string>
}

/** A tsc project, relative to the workspace. */
export interface Project {
  readonly project: string
  /** A file the project needs that the repository does not hold (declarations a local tool writes): the step skips
   *  the project, with `reason`, while it is not on disk. */
  readonly needs?: string
  readonly reason?: string
}

export interface GateConfig {
  /** The tsc projects: one, unless the workspace's files need more than one set of options. */
  readonly typecheck: readonly Project[]
  /** node flags for every run of the workspace's tests; only those in FLAGS. */
  readonly node: readonly string[]
  /** The workspace keeps a hand-written mutation catalog (catalog.ts). */
  readonly catalog: boolean
  /** The test step, which also measures coverage. */
  readonly test: CountedRun
  /** Code outside src/ and test/ that no gate measures (entry points that only wire, dev scripts, e2e tests run by
   *  hand), by path relative to the workspace (a directory ends in /), to the reason. */
  readonly outside: ReadonlyMap<string, string>
  readonly mutator: {
    /** How many mutants run at once: mutator's --max-workers, and the copies its confirm run uses; at most, since the
     *  gate cuts it to its budget of test processes (budget.ts). */
    readonly workers: number
    /** The tests each mutant runs inside mutator's worker; its flags hold a --test-concurrency, 1 unless the
     *  workspace sets one (mutantRun). */
    readonly run: TestRun
    /** When set, each survivor runs once more in a full copy of the workspace with these tests; one that fails them
     *  there is killed. For tests a worker cannot run (tsc, child processes that resolve the real files). Its flags,
     *  too, hold a --test-concurrency. */
    readonly confirm: TestRun | undefined
  }
}

/**
 * The node flags a workspace may set. Each changes how a test runs, none which tests run or what is reported: a flag
 * that selects tests (a name or skip pattern, --test-only, a shard), reruns, or reports would leave tests out without a
 * reason the gate can show.
 */
const FLAGS: readonly RegExp[] = [
  /^--conditions=[\w@./-]+$/,
  /^--test-timeout=\d+$/,
  /^--test-concurrency=[1-9]\d*$/, // node takes 0 as no limit
  /^--test-force-exit$/,
]
const FLAG_NAMES = '--conditions=<name>, --test-timeout=<ms>, --test-concurrency=<n> (at least 1) and --test-force-exit'

/** How many mutants run at once unless a workspace says otherwise; the kernel review measured with 4. */
export const DEFAULT_WORKERS = 4

const KEYS = ['typecheck', 'node', 'catalog', 'test', 'outside', 'mutator']
const RUN_KEYS = ['flags', 'exclude', 'skip']

/** `source` names the file in messages: the workspace's path and quality/gate.json. */
export function parseGateConfig(json: string | undefined, source: string): GateConfig {
  const where = new Where(source)
  const whole = json === undefined ? {} : object(parseJson(json, where), where, KEYS)
  const mutator = optionalObject(whole['mutator'], where.key('mutator'), ['workers', 'run', 'confirm'])
  const testWhere = where.key('test')
  const test = optionalObject(whole['test'], testWhere, [...RUN_KEYS, 'uncounted'])
  return {
    typecheck:
      whole['typecheck'] === undefined ? [{ project: '.' }] : projects(whole['typecheck'], where.key('typecheck')),
    node: nodeFlags(whole['node'], where.key('node')),
    catalog: whole['catalog'] === undefined ? false : flag(whole['catalog'], where.key('catalog')),
    test: { ...testRun(test, testWhere), uncounted: reasons(test['uncounted'], testWhere.key('uncounted')) },
    outside: outsidePaths(whole['outside'], where.key('outside')),
    mutator: {
      workers:
        mutator['workers'] === undefined
          ? DEFAULT_WORKERS
          : integer(mutator['workers'], where.key('mutator.workers'), 1),
      run: mutantRun(
        testRun(optionalObject(mutator['run'], where.key('mutator.run'), RUN_KEYS), where.key('mutator.run')),
      ),
      confirm:
        mutator['confirm'] === undefined
          ? undefined
          : mutantRun(
              testRun(object(mutator['confirm'], where.key('mutator.confirm'), RUN_KEYS), where.key('mutator.confirm')),
            ),
    },
  }
}

/** One tsc project as a string, or several as an array: each named once. */
function projects(value: unknown, where: Where): Project[] {
  if (typeof value === 'string') return [{ project: filled(value, where) }]
  if (!Array.isArray(value)) return where.fail('must be a string, or an array of them')
  if (value.length === 0) return where.fail('must name at least one tsc project')
  const read = value.map((item, at) => project(item, where.item(at)))
  read.forEach(({ project: path }, at) => {
    if (read.findIndex((p) => p.project === path) < at) where.item(at).fail(`${path} is listed twice`)
  })
  return read
}

/** An item of the array: a project's path, or a project that needs a file the repository does not hold. */
function project(item: unknown, where: Where): Project {
  if (typeof item === 'string') return { project: filled(item, where) }
  if (!isJsonObject(item)) return where.fail('must be a string, or an object with project, needs and reason')
  const o = object(item, where, ['project', 'needs', 'reason'])
  return {
    project: filled(o['project'], where.key('project')),
    needs: filled(o['needs'], where.key('needs')),
    reason: filled(o['reason'], where.key('reason')),
  }
}

/**
 * A mutant's run takes one test file at a time unless the workspace sets --test-concurrency. node's default is one per
 * core but one, so every worker alone would fill the machine. mutator times the unmutated run alone and gives each
 * mutant ten times that; with every worker's run filling the machine at once, a mutant the tests pass runs past that
 * limit (measured in packages/mod: 0.3 s alone, 3.4 to 3.8 s under 18 workers, against a 2.8 s limit). One file at a
 * time keeps the load at one process per worker.
 */
function mutantRun(run: TestRun): TestRun {
  if (run.flags.some((f) => f.startsWith('--test-concurrency='))) return run
  return { ...run, flags: [...run.flags, '--test-concurrency=1'] }
}

/** A path inside the workspace that is neither src/ nor test/ nor under them: those the gates measure. */
function outsidePaths(value: unknown, where: Where): Map<string, string> {
  const paths = reasons(value, where)
  for (const path of paths.keys()) {
    const w = where.key(path)
    if (path.startsWith('/') || path.split('/').includes('..') || path.split('/').includes('.'))
      w.fail('must be a path inside the workspace')
    if (['src', 'test'].some((dir) => path === dir || path.startsWith(`${dir}/`)))
      w.fail('is under src/ or test/, which the gates measure')
  }
  return paths
}

function testRun(run: JsonObject, where: Where): TestRun {
  return {
    flags: nodeFlags(run['flags'], where.key('flags')),
    exclude: reasons(run['exclude'], where.key('exclude')),
    skip: reasons(run['skip'], where.key('skip')),
  }
}

function nodeFlags(value: unknown, where: Where): string[] {
  const flags = value === undefined ? [] : strings(value, where)
  const refused = flags.filter((f) => !FLAGS.some((allowed) => allowed.test(f)))
  if (refused.length > 0) {
    where.fail(
      `${refused.join(', ')}: the gate passes only ${FLAG_NAMES}; a test is left out through exclude or skip, with a reason`,
    )
  }
  return flags
}

/** The test files a run takes from all that match; an exclusion that matches nothing is a finding. */
export function testFiles(all: readonly string[], run: TestRun): { files: string[]; findings: string[] } {
  const excluded = [...run.exclude.keys()]
  return {
    files: all.filter((file) => !run.exclude.has(file)),
    findings: excluded.filter((file) => !all.includes(file)).map((file) => `excludes ${file}, which does not exist`),
  }
}

/** node's arguments up to and including --test, then `rest` (reporters, files). Each skip matches one name exactly. */
export function nodeTestArgs(config: GateConfig, run: TestRun, rest: readonly string[]): string[] {
  const skips = [...run.skip.keys()].map(
    (name) => `--test-skip-pattern=^${name.replaceAll(/[\\^$.*+?()[\]{}|]/g, '\\$&')}$`,
  )
  return [...config.node, ...run.flags, ...skips, '--test', ...rest]
}

/**
 * What is wrong with the run's skips, given its test files' sources. node drops every test and suite whose name the
 * pattern matches, from every file, and from its report too, so the report cannot show what a skip took: each skip
 * must name exactly one test, declared once with `test(` or `it(`, never a suite.
 */
export function skipProblems(run: TestRun, sources: readonly string[]): string[] {
  return [...run.skip.keys()].flatMap((name) => {
    const quoted = name.replaceAll(/[\\^$.*+?()[\]{}|]/g, '\\$&')
    const declaration = new RegExp(`\\b(describe|suite|test|it)\\s*(?:\\.\\w+\\s*)?\\(\\s*(['"\`])${quoted}\\2`, 'g')
    const kinds = sources.flatMap((source) => [...source.matchAll(declaration)].map((m) => m[1]))
    if (kinds.length === 0) return [`names "${name}", which no test file declares`]
    if (kinds.some((kind) => kind === 'describe' || kind === 'suite')) {
      return [`names "${name}", a suite: node would drop all its tests; skip each by name, with its reason`]
    }
    if (kinds.length > 1)
      return [`names "${name}", which ${String(kinds.length)} tests declare: node would drop them all`]
    return []
  })
}

/** The gate's entry points that mutator's test command runs, by path. */
export interface CommandScripts {
  /** main/real-dependencies.ts. */
  readonly hook: string
  /** main/watchdog.ts. */
  readonly watchdog: string
  /** main/first-failure.ts. */
  readonly firstFailure: string
  /** main/after-failure.ts. */
  readonly afterFailure: string
}

/**
 * The shell command mutator runs for the baseline and each mutant, each time in a shell that leads a session of its
 * own. The shell first starts the run's watchdog (watchdog.ts), naming itself ($$) and mutator ($PPID); it stays the
 * leader of the group to the end, and the tests run in it as `sh -c 'RUNNER=$$ exec node …'`, so that node's test
 * runner is named its own process ID.
 * --preserve-symlinks: mutator's worker links the unmutated files to the real tree; without it Node follows the links
 * back, and an import by package name (or by a path computed from import.meta.url) would load the unmutated source.
 * `hook` gives what resolves under node_modules its real path again, so that a sibling workspace's .ts loads.
 * `firstFailure` ends the run at its first failed test (first-failure.ts), recording it in a file named for the shell.
 * After a failed run, `afterFailure` prints that record, and has the tests run once more when the run held no mutant
 * (after-failure.ts), noting it in `notes`; the command's status is then the second run's.
 */
export function mutatorCommand(
  config: GateConfig,
  files: readonly string[],
  scripts: CommandScripts,
  notes: string,
): string {
  const args = [
    '--preserve-symlinks',
    '--preserve-symlinks-main',
    `--import=${scripts.hook}`,
    `--import=${scripts.firstFailure}`,
    ...nodeTestArgs(config, config.mutator.run, files),
  ]
  const tests = `sh -c '${RUNNER_VARIABLE}=$$ exec "$@"' sh ${['node', ...args.map(shellWord)].join(' ')}`
  const after = (attempt: string): string =>
    `node ${shellWord(scripts.afterFailure)} ${attempt} $? "$failure" ${shellWord(notes)}`
  return [
    // `;`, not `&&`: a watchdog that fails to start costs only its cleanup, while `&&` would end the command non-zero
    // without running the tests, and mutator would count the mutant killed.
    `node ${shellWord(scripts.watchdog)} start $$ $PPID`,
    // A record left by a run that was killed, whose shell had this process ID, is not this run's.
    `failure="\${TMPDIR:-/tmp}/feishu-cc-first-failure-$$"`,
    'rm -f "$failure"',
    `export ${FAILURE_VARIABLE}="$failure"`,
    `run_tests() { ${tests}; }`,
    `run_tests || { ${after('first')} && { run_tests || ${after('again')}; }; }`,
  ].join('; ')
}

function shellWord(word: string): string {
  return /^[\w@%+=:,./-]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`
}
