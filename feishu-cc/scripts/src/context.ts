// What every step of the gate shares: the run it is part of, and the ways a step reports, judges against a baseline,
// runs a tool and hands work to a process of its own. Each step reads and runs through an Effects, so all of the
// deciding is tested in-process.

import { basename, join, relative } from 'node:path'
import type { Verdict } from './baseline.ts'
import type { Effects } from './effects.ts'
import type { ScoredFunction } from './functions.ts'
import { skipProblems, testFiles, type GateConfig, type TestRun } from './gate-config.ts'
import type { Work } from './jobs.ts'
import { parseToolView } from './measured.ts'
import { noMigration, type WorkspaceMigration } from './migration.ts'
import type { SkippedProject } from './record.ts'
import type { Scope, WorkspaceScope } from './scope.ts'

export interface Workspace {
  /** Relative to the root, as package.json lists it. */
  readonly path: string
  /** Absolute. */
  readonly dir: string
  /** Its quality/gate.json, or the defaults. */
  readonly config: GateConfig
}

export interface Context {
  /** The repository root, absolute. */
  readonly root: string
  /** The npm workspaces. */
  readonly workspaces: readonly Workspace[]
  /** npm run baselines: write each tightened baseline instead of failing on stale entries. */
  readonly rewrite: boolean
  /** Each workspace's part of the --migrate file, and the root's (paths relative to it) under ''. */
  readonly migration: ReadonlyMap<string, WorkspaceMigration>
  readonly effects: Effects
  /** The baselines a rewrite writes once every step has passed: path to text, or undefined to delete the file. */
  readonly writes: Map<string, string | undefined>
  /** The tsc projects the typecheck step skipped, for the full check's record (record.ts). */
  readonly skipped: SkippedProject[]
  /** How many test files may run at once (budget.ts), which the workspaces' configs already keep to; unset, each runs
   *  as its quality/gate.json says. */
  readonly budget?: number
  /** With --changed, what the mutation steps run on (scope.ts); unset, they run on everything. */
  readonly scope?: Scope
}

export const TESTS = 'test/**/*.test.ts'
export const SOURCES = 'src/**/*.ts'
/** Where the measured step leaves the tool view for the steps that name functions by it. */
export const TOOL_VIEW = '.metrics/tool-view.json'

/** Logs each finding; true when there are none. */
export function report(ctx: Context, what: string, findings: readonly string[]): boolean {
  for (const finding of findings) ctx.effects.log(`  ${what}: ${finding}`)
  return findings.length === 0
}

export function eachWorkspace(ctx: Context, gate: (ws: Workspace) => boolean): boolean {
  return ctx.workspaces.map(gate).every(Boolean)
}

/**
 * The test files `run` takes; undefined after reporting an exclusion that matches no file, that none is left, or a
 * skip that does not name exactly one test of them. `key` names the run in quality/gate.json (`test`, `mutator.run`).
 */
export function runFiles(ctx: Context, ws: Workspace, run: TestRun, what: string, key: string): string[] | undefined {
  const { files, findings } = testFiles(ctx.effects.glob(TESTS, ws.dir), run)
  // With no file named, node --test finds test files by itself, the left-out ones too.
  const none = files.length === 0 ? [`no test file matches ${TESTS} once the excluded ones are left out`] : []
  const sourcesOf = files.map((file) => ctx.effects.read(join(ws.dir, file)) ?? '')
  const problems = [
    ...findings.map((finding) => `quality/gate.json ${finding}`),
    ...none,
    ...skipProblems(run, sourcesOf).map((problem) => `quality/gate.json ${key}.skip ${problem}`),
  ]
  return report(
    ctx,
    what,
    problems.map((problem) => `${ws.path}: ${problem}`),
  )
    ? files
    : undefined
}

/** The workspace's source files, or a finding that it has none: a gate that measured nothing would pass vacuously. */
export function sources(ctx: Context, ws: Workspace, what: string): string[] | undefined {
  const files = ctx.effects.glob(SOURCES, ws.dir)
  if (files.length > 0) return files
  report(ctx, what, [`${ws.path}: no source files under src/`])
  return undefined
}

export function bin(ctx: Context, name: string): string {
  return join(ctx.root, 'node_modules', '.bin', name)
}

export function tool(ctx: Context, name: string): string {
  return join(ctx.root, '.tools', 'bin', name)
}

/** The workspace's part of the run's scope; undefined when the mutation steps run on all of it. */
export function workspaceScope(ctx: Context, ws: Workspace): WorkspaceScope | undefined {
  return ctx.scope?.workspaces.get(ws.path)
}

export function workspaceMigration(ctx: Context, path: string): WorkspaceMigration {
  return ctx.migration.get(path) ?? noMigration()
}

export interface BaselineFile<B> {
  readonly path: string
  readonly parse: (json: string | undefined) => B
  readonly serialize: (baseline: B) => string | undefined
}

/**
 * Judges against the baseline at `file.path`: worse findings fail; stale entries fail, or in a rewrite are tightened
 * away, and the file is written once every step has passed. A migration adopts findings only into a baseline that
 * does not exist yet; what it paired or adopted is listed, for the commit message.
 */
export function settle<B>(
  ctx: Context,
  what: string,
  file: BaselineFile<B>,
  migration: WorkspaceMigration,
  judge: (baseline: B, migration: WorkspaceMigration) => Verdict<B>,
): boolean {
  const text = ctx.effects.read(file.path)
  const verdict = judge(file.parse(text), text === undefined ? migration : { ...migration, adopt: false })
  report(ctx, what, verdict.worse)
  const shown = relative(ctx.root, file.path)
  report(ctx, `${what} migrated in ${shown}`, verdict.migrated)
  if (ctx.rewrite) {
    if (verdict.worse.length > 0) return report(ctx, what, [`not rewriting ${shown}: the results got worse`])
    // Listed, so that the commit shows what left the baseline as well as what moved.
    for (const entry of verdict.stale) ctx.effects.log(`  ${what}: dropped from ${shown}: ${entry}`)
    ctx.writes.set(file.path, file.serialize(verdict.tightened))
    return true
  }
  report(
    ctx,
    what,
    verdict.stale.map((entry) => `${entry} (npm run baselines tightens it)`),
  )
  return verdict.worse.length === 0 && verdict.stale.length === 0
}

export type Fresh = { readonly ok: true; readonly text: string } | { readonly ok: false; readonly problem: string }

/** Runs a tool that writes `result`, removed first so that only this run's output is judged. */
export function fresh(ctx: Context, result: string, command: string, args: readonly string[], cwd: string): Fresh {
  ctx.effects.remove(result)
  const status = ctx.effects.run(command, args, cwd)
  const text = ctx.effects.read(result)
  const who = `${relative(ctx.root, cwd) || '.'}: ${basename(command)}`
  if (status !== 0) return { ok: false, problem: `${who} exited ${String(status)}` }
  if (text === undefined) return { ok: false, problem: `${who} wrote no result` }
  return { ok: true, text }
}

/**
 * Runs a job (jobs.ts) for a workspace in a process of its own, main/copies.ts; what it wrote, or undefined after
 * reporting that it wrote nothing.
 */
export function inProcess(ctx: Context, ws: Workspace, what: string, job: Work): string | undefined {
  const name = job.kind
  const out = join(ws.dir, '.metrics', `${name}-result.json`)
  const path = join(ws.dir, '.metrics', `${name}-job.json`)
  ctx.effects.write(path, JSON.stringify({ ...job, root: ctx.root, workspace: ws.path, out }))
  const script = join(ctx.root, 'scripts', 'src', 'main', 'copies.ts')
  const written = fresh(ctx, out, process.execPath, [script, path], ctx.root)
  if (written.ok) return written.text
  report(ctx, what, [written.problem])
  return undefined
}

/** The functions crapper scores in a workspace, as the measured step found them; undefined after reporting none. */
export function scoredFunctions(ctx: Context, ws: Workspace, what: string): ScoredFunction[] | undefined {
  const text = ctx.effects.read(join(ctx.root, TOOL_VIEW))
  const files = text === undefined ? undefined : parseToolView(text).get(ws.path)
  if (files !== undefined) return files.flatMap((f) => f.functions)
  report(ctx, what, [`${ws.path}: no tool view; the measured step writes it`])
  return undefined
}

/** Reads a file under `dir` as bytes, for the tools' byte offsets; undefined when there is none. */
export function bytesIn(ctx: Context, dir: string): (file: string) => Buffer | undefined {
  return (file) => {
    const text = ctx.effects.read(join(dir, file))
    return text === undefined ? undefined : Buffer.from(text, 'utf8')
  }
}
