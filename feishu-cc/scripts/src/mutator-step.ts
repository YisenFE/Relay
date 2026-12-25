// The mutator step: mutator over each workspace's src/ in its workers (through main/mutator.ts, with a watchdog for
// each of its test runs, so that nothing is left running), then the second look in full copies
// (mutation.ts), then the survivors judged against quality/mutation-baseline.json. With --changed (scope.ts), mutator
// mutates only the source files in scope, and only the baseline's entries for files in scope (or that a migration
// moves) are judged; the others stand as they are, and a rewrite keeps them.

import { join } from 'node:path'
import {
  bytesIn,
  eachWorkspace,
  inProcess,
  report,
  runFiles,
  settle,
  sources,
  tool,
  workspaceMigration,
  workspaceScope,
  type BaselineFile,
  type Context,
  type Workspace,
} from './context.ts'
import { parseEdn } from './edn.ts'
import { mutatorCommand, nodeTestArgs, type GateConfig, type TestRun } from './gate-config.ts'
import {
  identify,
  judgeMutations,
  killedListed,
  parseMutationBaseline,
  planSecondLook,
  readMutations,
  readSecondLook,
  serializeMutationBaseline,
  unknownEntries,
  type MutationBaseline,
  type MutationEntry,
  type MutationResults,
  type SecondLook,
  type SecondLookCommands,
} from './mutation.ts'
import { parseResult, type Command, type Mutant, type Outcome } from './mutants.ts'
import { inScope, mutatorTargets } from './scope.ts'

/** A second-look run may take long: tsc and the heap test run for each survivor. */
const SECOND_LOOK_TIMEOUT_MS = 600_000
/** Where the second look's commands have the gate's reporter write, inside each copy. */
const EVENTS = '.gate-events.jsonl'

export function mutatorStep(ctx: Context): boolean {
  // mutator takes most of an hour: what a migration says of the baselines is checked for every workspace first.
  const told = eachWorkspace(ctx, (ws) =>
    report(ctx, 'mutator', unknownEntries(readBaseline(ctx, baselineFile(ctx, ws)), workspaceMigration(ctx, ws.path))),
  )
  return told && eachWorkspace(ctx, (ws) => mutate(ctx, ws))
}

/**
 * The workspace's mutation baseline as this run judges it: with a scope, only the entries for files in it or that the
 * migration moves; a rewrite writes the rest back unchanged beside what it tightened.
 */
function baselineFile(ctx: Context, ws: Workspace): BaselineFile<MutationBaseline> {
  const path = join(ws.dir, 'quality', 'mutation-baseline.json')
  const scope = workspaceScope(ctx, ws)
  if (scope === undefined) return { path, parse: parseMutationBaseline, serialize: serializeMutationBaseline }
  const moved = movedFiles(ctx, ws)
  const judged = (e: MutationEntry): boolean => inScope(scope, e.file) || moved.has(e.file)
  const outside = parseMutationBaseline(ctx.effects.read(path)).survivors.filter((e) => !judged(e))
  return {
    path,
    parse: (json) => ({ survivors: parseMutationBaseline(json).survivors.filter(judged) }),
    serialize: (baseline) => serializeMutationBaseline({ survivors: [...outside, ...baseline.survivors] }),
  }
}

function readBaseline(ctx: Context, file: BaselineFile<MutationBaseline>): MutationBaseline {
  return file.parse(ctx.effects.read(file.path))
}

/** The files a migration's moves name, from or to: in scope whether or not they changed. */
function movedFiles(ctx: Context, ws: Workspace): Set<string> {
  return new Set(
    workspaceMigration(ctx, ws.path).moves.flatMap((move) => [move.from.file, ...move.to.map((to) => to.file)]),
  )
}

function mutate(ctx: Context, ws: Workspace): boolean {
  const all = sources(ctx, ws, 'mutator')
  if (all === undefined) return false
  const files = runFiles(ctx, ws, ws.config.mutator.run, 'mutator', 'mutator.run')
  if (files === undefined) return false
  if (
    !report(
      ctx,
      'mutator',
      uncountedRun(ws.config, files).map((problem) => `${ws.path}: ${problem}`),
    )
  )
    return false
  const targets = mutatorTargets(workspaceScope(ctx, ws), all, movedFiles(ctx, ws))
  if (targets.length === 0) {
    ctx.effects.log(`  mutator: ${ws.path}: no source file in scope, so no mutant runs`)
    return settleMutations(ctx, ws, { survivors: [], killed: [], uncovered: [] })
  }
  // An earlier snapshot would keep old kills and the outcomes of deleted files: start clean, and run every mutant.
  ctx.effects.remove(join(ws.dir, '.metrics', 'mutate'))
  // mutator deletes its workers when it ends; a run that was ended midway left them there.
  ctx.effects.remove(join(ws.dir, 'target', 'mutation-workers'))
  const main = join(ctx.root, 'scripts', 'src', 'main')
  const scripts = {
    hook: join(main, 'real-dependencies.ts'),
    watchdog: join(main, 'watchdog.ts'),
    firstFailure: join(main, 'first-failure.ts'),
    afterFailure: join(main, 'after-failure.ts'),
  }
  // Where the test command notes an unmutated run it ran twice (after-failure.ts); target/ is never linked into a worker.
  const notes = join(ws.dir, 'target', 'unmutated-failures.log')
  ctx.effects.write(notes, '')
  const args = [
    '--mutate-all',
    '--use-existing-coverage',
    '--max-workers',
    String(ws.config.mutator.workers),
    '--test-command',
    mutatorCommand(ws.config, files, scripts, notes),
    ...targets,
  ]
  // Through main/mutator.ts, which gives mutator a temporary directory of its own and ends it when the gate is ended.
  const status = ctx.effects.run(process.execPath, [join(main, 'mutator.ts'), tool(ctx, 'mutator'), ...args], ws.dir)
  reportNotes(ctx, ws, notes)
  // 0: every mutant killed, 3: some survived (judged against the baseline), anything else: no verdict at all.
  if (status !== 0 && status !== 3) return report(ctx, 'mutator', [`${ws.path}: ${noVerdict(status)}`])
  return judge(ctx, ws, files)
}

/**
 * Logs what the test command noted of unmutated runs that failed, whatever mutator's verdict: a test that failed once
 * with no mutant in the run is a test to fix, though its second run passed. Then deletes the notes.
 */
function reportNotes(ctx: Context, ws: Workspace, notes: string): void {
  const text = ctx.effects.read(notes)
  ctx.effects.remove(notes)
  if (text === undefined) return
  for (const line of text.split('\n')) if (line !== '') ctx.effects.log(`  mutator: ${ws.path}: ${line}`)
}

/** Between the file, the suites and the test of a test's name in quality/gate.json (tests.ts, testName). */
const SEPARATOR = ' > '

/**
 * The tests test.uncounted names that mutator's worker would run. node reports a todo test that fails as not passed,
 * which ends every run of the worker's command at once (first-failure.ts), the unmutated one included.
 */
export function uncountedRun(config: GateConfig, files: readonly string[]): string[] {
  const skipped = config.mutator.run.skip
  return [...config.test.uncounted.keys()]
    .filter((name) => files.some((file) => name.startsWith(`${file}${SEPARATOR}`)))
    .filter((name) => !skipped.has(name.slice(name.lastIndexOf(SEPARATOR) + SEPARATOR.length)))
    .map(
      (name) =>
        `mutator.run runs ${name}, which test.uncounted names: a todo test that fails would end every run of mutator's test command, the unmutated one too; exclude its file from mutator.run or skip it there by name`,
    )
}

/** What an exit of mutator other than 0 or 3 means: never that a mutant survived. Its own output above says more. */
function noVerdict(status: number | null): string {
  if (status === 2) {
    return 'mutator exited 2: the unmutated tests failed in its worker (or crapper is missing), so no mutant ran; its output above says which'
  }
  const how = status === null ? 'was killed by a signal' : `crashed (exit ${String(status)})`
  return (
    `mutator ${how}: a fault of the tool, not a mutation result, and no verdict; its output above has the traceback. ` +
    'One known cause: a test run past its time limit makes runner.py kill its process group, which macOS can refuse ' +
    '(PermissionError from os.killpg). Runs that pass alone time out when the machine is overloaded: lower ' +
    "mutator.workers or the run's --test-concurrency in quality/gate.json"
  )
}

function judge(ctx: Context, ws: Workspace, runFilesOfWorker: readonly string[]): boolean {
  const snapshots = ctx.effects
    .glob('.metrics/mutate/*.edn', ws.dir)
    .map((file) => readMutations(parseEdn(ctx.effects.read(join(ws.dir, file)) ?? '')))
  const read = bytesIn(ctx, ws.dir)
  const { sites, problems } = identify(snapshots, read)
  if (
    !report(
      ctx,
      'mutator',
      problems.map((p) => `${ws.path}: ${p}`),
    )
  )
    return false
  const file = baselineFile(ctx, ws)
  const survivors = sites.filter((s) => s.survived)
  const rechecks = killedListed(sites, readBaseline(ctx, file), workspaceMigration(ctx, ws.path))
  const commands = secondLookCommands(ctx, ws, runFilesOfWorker)
  const look =
    commands &&
    secondLook(ctx, ws, planSecondLook(survivors, rechecks, read, commands), (outcomes) =>
      readSecondLook(survivors, rechecks, outcomes, commands),
    )
  if (look === undefined) return false
  const uncovered = snapshots.flatMap((s) => s.uncovered)
  return settleMutations(ctx, ws, {
    survivors: look.survivors,
    killed: sites.filter((s) => !look.survivors.includes(s)),
    uncovered,
  })
}

function settleMutations(ctx: Context, ws: Workspace, results: MutationResults): boolean {
  const migration = workspaceMigration(ctx, ws.path)
  return settle(ctx, 'mutator', baselineFile(ctx, ws), migration, (b, m) => judgeMutations(results, b, m))
}

/** Runs the second look's mutants in full copies and reads it; undefined, with the findings reported, when it has no verdict. */
function secondLook(
  ctx: Context,
  ws: Workspace,
  mutants: readonly Mutant[],
  read: (outcomes: readonly Outcome[]) => SecondLook,
): SecondLook | undefined {
  const json = inProcess(ctx, ws, 'mutator', { kind: 'mutants', plan: { copies: ws.config.mutator.workers, mutants } })
  if (json === undefined) return undefined
  const result = parseResult(json)
  const red = result.baselines.flatMap(({ argv, run }) =>
    run.status === 'passed'
      ? []
      : [
          `${ws.path}: the unmutated run in a full copy is ${run.status}, twice: ${run.why.join(' | ')} (${argv.join(' ')})`,
        ],
  )
  if (!report(ctx, 'mutator', red)) return undefined
  const look = read(result.outcomes)
  for (const note of look.notes) ctx.effects.log(`  mutator: ${ws.path}: ${note}`)
  return report(
    ctx,
    'mutator',
    look.undecided.map((u) => `${ws.path}: ${u}`),
  )
    ? look
    : undefined
}

function secondLookCommands(
  ctx: Context,
  ws: Workspace,
  workerFiles: readonly string[],
): SecondLookCommands | undefined {
  const confirm = ws.config.mutator.confirm
  const confirmFiles = confirm === undefined ? [] : runFiles(ctx, ws, confirm, 'mutator', 'mutator.confirm')
  if (confirmFiles === undefined) return undefined
  const run = command(ctx, ws, ws.config.mutator.run, workerFiles)
  // A survivor is killed only by a test file the worker did not run (readSecondLook), so its confirm run takes only
  // those; a recheck is killed by any failure, so it takes them all.
  const unseen = confirmFiles.filter((file) => !workerFiles.includes(file))
  return {
    run,
    runFiles: workerFiles,
    confirm: confirm === undefined || unseen.length === 0 ? undefined : command(ctx, ws, confirm, unseen),
    recheck: confirm === undefined ? run : command(ctx, ws, confirm, confirmFiles),
    canaries: ws.config.mutator.workers,
  }
}

/** A run of `files` as plain node in a copy, with the gate's reporter saying which test files failed. */
function command(ctx: Context, ws: Workspace, run: TestRun, files: readonly string[]): Command {
  const reporter = [
    `--test-reporter=${join(ctx.root, 'scripts', 'src', 'main', 'gate-reporter.ts')}`,
    `--test-reporter-destination=${EVENTS}`,
  ]
  return {
    argv: [process.execPath, ...nodeTestArgs(ws.config, run, [...reporter, ...files])],
    timeoutMs: SECOND_LOOK_TIMEOUT_MS,
    events: EVENTS,
  }
}
