// npm run check: the chosen steps in gate order, stopping at the first that fails, with a summary of the time each
// took. With no step named it is the fast check, run before every commit: every step of level fast. `--full` (npm run
// check:full) runs every step; it is required before a milestone ends, a branch is merged or work is announced as
// done, and when it passes on a clean tree it records so (record.ts). `npm run check -- lint test` runs just those,
// plus the steps they read results of.
//
// `--rewrite-baselines` (npm run baselines) writes each tightened baseline, and only once every chosen step has
// passed: a run that finds anything worse writes nothing. `--migrate=<file>` (migration.ts), only with it, says where
// moved code went, which workspaces get a first baseline, and what to make of single surviving mutants. `--recorded
// [<commit>]` (npm run check:recorded) runs no step: it says whether the full check passed on that commit's content,
// and which tsc projects that check skipped; `--recorded --changed [<commit>]` also counts a changed-only record.
//
// `--changed` (npm run check:changed) runs the mutation steps only on what changed since the last recorded check
// (scope.ts); with --full and nothing else, a pass on a clean tree is recorded as a changed-only check.

import { join, relative } from 'node:path'
import type { Context, Workspace } from './context.ts'
import type { Effects } from './effects.ts'
import { processBudget, withinBudget } from './budget.ts'
import { parseGateConfig } from './gate-config.ts'
import { parseMigration, type WorkspaceMigration } from './migration.ts'
import { array, object, parseJson, ShapeError, text, Where } from './parse.ts'
import {
  contentOf,
  recordedAncestor,
  recordedFullCheck,
  recordFullCheck,
  skippedLines,
  type ChangedOnly,
} from './record.ts'
import { changedPaths, scopeLines, scopeOf, type Scope } from './scope.ts'
import { STEPS, type Step } from './steps.ts'

/** What the command line asks for. */
export interface Request {
  readonly steps: readonly string[]
  readonly full: boolean
  readonly rewrite: boolean
  readonly migrate: string | undefined
  /** Run the mutation steps on what changed since the last recorded check only. */
  readonly changed: boolean
}

/** The command line, or what is wrong with it. */
export function parseArguments(argv: readonly string[]): Request | string {
  const migrate = argv.filter((arg) => arg.startsWith('--migrate='))
  const flags = argv.filter((arg) => arg.startsWith('--'))
  const unknown = flags.filter(
    (arg) => !['--full', '--rewrite-baselines', '--changed'].includes(arg) && !arg.startsWith('--migrate='),
  )
  if (unknown.length > 0) return `unknown option ${unknown.join(', ')}`
  const rewrite = argv.includes('--rewrite-baselines')
  if (migrate.length > 1) return '--migrate is given more than once'
  if (migrate.length === 1 && !rewrite)
    return '--migrate only goes with --rewrite-baselines: a migration rewrites the baselines'
  return {
    steps: argv.filter((arg) => !arg.startsWith('--')),
    full: argv.includes('--full'),
    rewrite,
    migrate: migrate[0]?.slice('--migrate='.length),
    changed: argv.includes('--changed'),
  }
}

/** The workspaces the root package.json lists, checked where they come in: at least one, or the gate checks nothing. */
export function parseRootManifest(json: string | undefined): string[] {
  const where = new Where('package.json')
  if (json === undefined) return where.fail('is missing')
  const workspaces = array(object(parseJson(json, where), where)['workspaces'], where.key('workspaces'))
  if (workspaces.length === 0) return where.key('workspaces').fail('lists none, so the gate would check nothing')
  return workspaces.map((path, at) => text(path, where.key('workspaces').item(at)))
}

/** What the gate reads of the machine it runs on, to share it (budget.ts). */
export interface Machine {
  /** The value of FEISHU_CC_GATE_PROCESSES. */
  readonly processes: string | undefined
  readonly cores: number
}

/** A workspace with its quality/gate.json, read once for every step, and cut to the budget when there is one. */
function readWorkspace(root: string, path: string, effects: Effects, budget: number | undefined): Workspace {
  const dir = join(root, path)
  const config = parseGateConfig(effects.read(join(dir, 'quality', 'gate.json')), `${path}/quality/gate.json`)
  return { path, dir, config: budget === undefined ? config : withinBudget(config, budget) }
}

/**
 * The asked steps and the steps they need, in gate order; when none is asked, the fast check's steps, or every step
 * for the full check; a message for a bad name.
 */
export function selectSteps(steps: readonly Step[], asked: readonly string[], full: boolean): readonly Step[] | string {
  const unknown = asked.filter((name) => !steps.some((step) => step.name === name))
  if (unknown.length > 0) {
    return `unknown step ${unknown.join(', ')}; the steps are ${steps.map((step) => step.name).join(', ')}`
  }
  if (asked.length === 0) return full ? steps : steps.filter((step) => step.level === 'fast')
  const wanted = new Set<Step>()
  const want = (step: Step): void => {
    wanted.add(step)
    steps.filter((other) => step.needs.includes(other.name)).forEach(want)
  }
  steps.filter((step) => asked.includes(step.name)).forEach(want)
  return steps.filter((step) => wanted.has(step))
}

/** Each workspace's migration, and the root's ('') for dryer, whose paths are relative to the root. */
function migrations(
  request: Request,
  workspaces: readonly string[],
  effects: Effects,
): Map<string, WorkspaceMigration> {
  if (request.migrate === undefined) return new Map()
  const of = parseMigration(
    effects.read(request.migrate) ?? new Where(request.migrate).fail('does not exist'),
    request.migrate,
    workspaces,
  )
  const moves = [...of].flatMap(([workspace, m]) =>
    m.moves.map((move) => ({
      from: { file: `${workspace}/${move.from.file}` },
      to: move.to.map((to) => ({ file: `${workspace}/${to.file}` })),
    })),
  )
  const root = of.get('.')
  of.delete('.')
  // The root has dryer's baseline alone, and no survivors to speak of.
  of.set('', { moves, adopt: root?.adopt === true, survivors: [] })
  return of
}

/** Runs the check; the process exit code. */
export function runCheck(
  argv: readonly string[],
  root: string,
  effects: Effects,
  now: () => number,
  steps: readonly Step[] = STEPS,
  machine?: Machine,
): number {
  if (argv[0] === '--recorded') return showRecord(effects, root, argv.slice(1))
  const prepared = prepare(argv, root, effects, steps, machine)
  if (typeof prepared === 'string') return refuse(effects, prepared)
  const { request, chosen, ctx } = prepared
  // What HEAD held as the steps started: a check that ran for hours is no record of a commit made meanwhile.
  const started = contentOf(effects, root, 'HEAD')
  const results = runSteps(ctx, chosen, now)
  const passed = results.length === chosen.length && results.every((result) => result.passed)
  summarize(effects, results, chosen.length)
  if (request.rewrite) writeBaselines(ctx, passed)
  if (passed && isWholeFullCheck(request)) {
    const of = { skipped: ctx.skipped, changed: changedOnly(ctx.scope), started }
    effects.log(`full check: ${recordFullCheck(effects, root, summaryLine(results), of)}`)
  }
  return passed ? 0 : 1
}

/** The request, the steps it chose and the context they run in; or what is wrong with the command line. */
function prepare(
  argv: readonly string[],
  root: string,
  effects: Effects,
  steps: readonly Step[],
  machine: Machine | undefined,
): { request: Request; chosen: readonly Step[]; ctx: Context } | string {
  try {
    return prepared(argv, root, effects, steps, machine)
  } catch (error) {
    // A malformed package.json, quality/gate.json or migration: its message names the file and the key.
    if (error instanceof ShapeError) return error.message
    throw error
  }
}

function prepared(
  argv: readonly string[],
  root: string,
  effects: Effects,
  steps: readonly Step[],
  machine: Machine | undefined,
): { request: Request; chosen: readonly Step[]; ctx: Context } | string {
  const request = parseArguments(argv)
  if (typeof request === 'string') return request
  const chosen = selectSteps(steps, request.steps, request.full)
  if (typeof chosen === 'string') return chosen
  const budget = machine === undefined ? undefined : processBudget(machine.processes, machine.cores)
  if (typeof budget === 'string') return budget
  const paths = parseRootManifest(effects.read(join(root, 'package.json')))
  const migration = migrations(request, paths, effects)
  const scope = request.changed ? changedScope(effects, root, paths, migration) : undefined
  if (typeof scope === 'string') return scope
  const ctx: Context = {
    root,
    workspaces: paths.map((path) => readWorkspace(root, path, effects, budget)),
    rewrite: request.rewrite,
    migration,
    effects,
    writes: new Map(),
    skipped: [],
    ...(budget === undefined ? {} : { budget }),
    ...(scope === undefined ? {} : { scope }),
  }
  return { request, chosen, ctx }
}

/**
 * What --changed runs the mutation steps on: everything that changed since the nearest recorded commit HEAD descends
 * from, logged; or why it cannot be told.
 */
function changedScope(
  effects: Effects,
  root: string,
  workspaces: readonly string[],
  migration: ReadonlyMap<string, WorkspaceMigration>,
): Scope | string {
  // A first baseline holds every finding of its workspace, so only a run over all of it may adopt one.
  if ([...migration.values()].some((m) => m.adopt)) return '--changed cannot adopt a first baseline: run without it'
  const base = recordedAncestor(effects, root)
  if (base === undefined)
    return '--changed: no commit HEAD descends from has a recorded check to measure from; run npm run check:full'
  const paths = changedPaths(effects, root, base.commit)
  if (paths === undefined) return `--changed: git cannot tell what changed since ${base.commit}`
  const scope = { base: base.commit, baseChanged: base.changed, workspaces: scopeOf(paths, workspaces) }
  const kind = base.changed ? 'a changed-only check' : 'the full check'
  effects.log(`changed since ${base.commit.slice(0, 12)} (${kind} recorded there):`)
  for (const line of scopeLines(scope)) effects.log(`  ${line}`)
  return scope
}

/** What a record of this run says it ran on: nothing for a run over everything. */
function changedOnly(scope: Scope | undefined): ChangedOnly | undefined {
  return scope === undefined ? undefined : { base: scope.base, scope: scopeLines(scope) }
}

/** Every step, nothing rewritten: the run a full-check record stands for. */
function isWholeFullCheck(request: Request): boolean {
  return request.full && request.steps.length === 0 && !request.rewrite
}

interface StepResult {
  readonly name: string
  readonly passed: boolean
  readonly ms: number
}

function runSteps(ctx: Context, chosen: readonly Step[], now: () => number): StepResult[] {
  const results: StepResult[] = []
  for (const step of chosen) {
    ctx.effects.log(`\n=== ${step.name}`)
    const started = now()
    const passed = step.run(ctx)
    results.push({ name: step.name, passed, ms: now() - started })
    if (!passed) break
  }
  return results
}

function summarize(effects: Effects, results: readonly StepResult[], chosen: number): void {
  effects.log('\n=== summary')
  for (const { name, passed, ms } of results) {
    effects.log(`${passed ? 'pass' : 'FAIL'}  ${name.padEnd(12)} ${(ms / 1000).toFixed(1).padStart(6)} s`)
  }
  const skipped = chosen - results.length
  if (skipped > 0) effects.log(`stopped: ${String(skipped)} step(s) not run`)
}

function summaryLine(results: readonly StepResult[]): string {
  return `passed ${new Date().toISOString()}: ${results.map(({ name, ms }) => `${name} ${(ms / 1000).toFixed(1)} s`).join(', ')}`
}

/** All or nothing: the baselines only change when every chosen step passed. */
function writeBaselines(ctx: Context, passed: boolean): void {
  if (!passed) {
    ctx.effects.log('baselines: nothing written, since a step failed')
    return
  }
  const changed = [...ctx.writes].filter(([path, text]) => ctx.effects.read(path) !== text)
  for (const [path, text] of changed) {
    if (text === undefined) ctx.effects.remove(path)
    else ctx.effects.write(path, text)
    ctx.effects.log(`baselines: ${text === undefined ? 'deleted' : 'wrote'} ${relative(ctx.root, path)}`)
  }
  if (changed.length === 0) ctx.effects.log('baselines: every baseline already matches the results')
}

function refuse(effects: Effects, message: string): number {
  effects.log(message)
  return 1
}

/** Why check:recorded fails for `rev`, pointing at a changed-only record when only that is there. */
function notRecorded(effects: Effects, root: string, rev: string, orChanged: boolean): string {
  const changed = orChanged ? undefined : recordedFullCheck(effects, root, rev, true)
  const also = changed === undefined ? '' : `; a changed-only check is (npm run check:recorded -- --changed ${rev})`
  return `${rev}: no passed full check of its content is recorded${also}`
}

/** `[--changed] [<rev>]`: whether a passed full check (or, with --changed, either kind) of rev's content is recorded. */
function showRecord(effects: Effects, root: string, args: readonly string[]): number {
  const orChanged = args[0] === '--changed'
  const rev = args[orChanged ? 1 : 0] ?? 'HEAD'
  const found = recordedFullCheck(effects, root, rev, orChanged)
  if (found === undefined) return refuse(effects, notRecorded(effects, root, rev, orChanged))
  const kind = found.changed === undefined ? 'full check' : 'changed-only check'
  effects.log(`${rev}: ${kind} ${found.summary} (note on ${found.commit.slice(0, 12)})`)
  if (found.changed !== undefined) {
    effects.log(`${rev}: the mutation steps ran on what changed since ${found.changed.base.slice(0, 12)}:`)
    for (const line of found.changed.scope) effects.log(`${rev}:   ${line}`)
  }
  for (const line of skippedLines(found.skipped)) effects.log(`${rev}: ${line}`)
  return 0
}
