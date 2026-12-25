// `--changed` (npm run check:changed): the two mutation steps run on what changed since the last recorded check, not
// on the whole repository. The user chose this on 2026-12-17 (docs/requirements.md §7): a whole-repository run took
// most of a day at M5's end, and the whole-repository full check now runs only before M7's daily trial and M13's real
// use.
//
// The base is the nearest commit HEAD descends from whose content a passed check recorded, full or changed-only
// (record.ts). What changed is every path git sees differ between that commit and the working tree, untracked files
// included. Within a workspace:
// - a changed or new file under src/ is mutated, and the mutation baseline's entries for it are judged; a deleted one
//   has its entries judged too (they are gone, so stale, unless a migration moves them);
// - a changed quality/gate.json puts the whole workspace in scope: it says which tests a mutant runs; a changed
//   scripts/quality-tools.txt puts every workspace in scope: another mutator has other mutants;
// - the catalog runs the mutants that edit a changed file, or all of them when mutations.mjs or survivors.json changed.
//
// A changed test file widens nothing: a test deleted or weakened can let a mutant of an unchanged file survive, and a
// test added can kill a survivor the baseline lists for one, which then stays listed. The tests reach src/ through the
// package's index and the bridge's wiring, so "the files a changed test reaches" is nearly every file, and a rule built
// on it would be the whole run. Nor do these widen anything: a changed source file for the unchanged ones that call it;
// files of no workspace (package-lock.json, tsconfig.base.json, the root package.json); the gate's own code that runs
// the mutants (scripts/src). All are left to the whole-repository checks; CONTRIBUTING.md lists them.

import type { Effects } from './effects.ts'

/** What of one workspace is in scope: everything, or the paths (relative to it) that changed. */
export interface WorkspaceScope {
  /** Why the whole workspace is in scope; undefined when only `files` are. */
  readonly whole: string | undefined
  readonly files: ReadonlySet<string>
}

/** The run's scope: the recorded commit it is measured from, and each workspace's part. */
export interface Scope {
  readonly base: string
  /** Whether the base's record is of a changed-only check (else of a full one). */
  readonly baseChanged: boolean
  readonly workspaces: ReadonlyMap<string, WorkspaceScope>
}

const GATE = 'quality/gate.json'
/** The pinned quality tools, relative to the root: another mutator has other mutants, named otherwise. */
const TOOLS = 'scripts/quality-tools.txt'
const CATALOG_FILES = ['mutations.mjs', 'survivors.json']

/** The paths, relative to `root`, that differ between `base` and the working tree, untracked ones included. */
export function changedPaths(effects: Effects, root: string, base: string): string[] | undefined {
  const diffed = effects.capture(
    'git',
    ['-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', '--relative', '-z', base, '--', '.'],
    root,
  )
  const untracked = effects.capture(
    'git',
    ['-c', 'core.quotePath=false', 'ls-files', '-z', '--others', '--exclude-standard', '--', '.'],
    root,
  )
  if (diffed.status !== 0 || untracked.status !== 0) return undefined
  const paths = `${diffed.stdout}\0${untracked.stdout}`.split('\0').filter((path) => path !== '')
  return [...new Set(paths)].sort()
}

/** Each workspace's part of `paths` (relative to the root). */
export function scopeOf(paths: readonly string[], workspaces: readonly string[]): Map<string, WorkspaceScope> {
  const tools = paths.includes(TOOLS)
  return new Map(
    workspaces.map((workspace) => {
      const prefix = `${workspace}/`
      const files = new Set(paths.flatMap((path) => (path.startsWith(prefix) ? [path.slice(prefix.length)] : [])))
      return [workspace, { whole: wholeBecause(files, tools), files }]
    }),
  )
}

/** Why a workspace is in scope as a whole: the tools changed, or its gate.json; undefined when neither did. */
function wholeBecause(files: ReadonlySet<string>, tools: boolean): string | undefined {
  if (tools) return `${TOOLS} changed`
  return files.has(GATE) ? `its ${GATE} changed` : undefined
}

/** Whether `file` (relative to the workspace) is in scope; with no scope, every file is. */
export function inScope(scope: WorkspaceScope | undefined, file: string): boolean {
  return scope === undefined || scope.whole !== undefined || scope.files.has(file)
}

/**
 * What mutator is given to mutate: `src` when all of it is in scope, else the files of `sources` that are, and those
 * in `moved` (the files a migration's moves name, whose entries are judged too).
 */
export function mutatorTargets(
  scope: WorkspaceScope | undefined,
  sources: readonly string[],
  moved: ReadonlySet<string> = new Set(),
): string[] {
  if (scope === undefined || scope.whole !== undefined) return ['src']
  return sources.filter((file) => scope.files.has(file) || moved.has(file))
}

/**
 * The files whose catalog mutants run; undefined when every mutant runs (no scope, the whole workspace in it, or the
 * catalog's own files changed).
 */
export function catalogFiles(scope: WorkspaceScope | undefined): string[] | undefined {
  if (scope === undefined || scope.whole !== undefined) return undefined
  if (CATALOG_FILES.some((file) => scope.files.has(file))) return undefined
  return [...scope.files]
}

/** What the scope covers, a line for each workspace, for the log and the record. */
export function scopeLines(scope: Scope): string[] {
  return [...scope.workspaces].map(([workspace, ws]) => {
    if (ws.whole !== undefined) return `${workspace}: the whole workspace, since ${ws.whole}`
    const sources = [...ws.files].filter((file) => file.startsWith('src/'))
    return sources.length === 0
      ? `${workspace}: no source file changed`
      : `${workspace}: ${String(sources.length)} source file(s): ${sources.join(', ')}`
  })
}
