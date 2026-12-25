// The measured step: every piece of code is measured by the tools that judge it. crapper scores only the functions it
// recognises (top-level functions, methods of named classes, `const f = () => …`) and mutator drops every mutation site
// that no such function holds; both, and dryer, skip whole files by directory and file name (vendor/, test/, build/,
// *.spec.ts …). Code they pass over would pass every other gate unmeasured, so this step fails on it: a file under
// src/ a tool does not pick up, a script under src/ or test/ that type checking and coverage do not read (only .ts),
// code outside src/ and test/ that quality/gate.json does not list with a reason, and each mutation site and decision
// point outside every scored function. What cannot be rewritten into a shape the
// tools see yet (the kernel until M3) is listed in quality/unmeasured-baseline.json, each with its reason.
//
// The tool view comes from scripts/tool-view.py, which asks the pinned tools themselves.

import { posix } from 'node:path'
import { lineText, numbered, pairUp, serializeList, type Verdict } from './baseline.ts'
import { functionName, type ScoredFunction } from './functions.ts'
import { filesMovedTo, type WorkspaceMigration } from './migration.ts'
import { array, filled, flag, integer, object, parseJson, text, Where } from './parse.ts'

/** One file under a workspace's src/ as the tools see it; `functions` and `unmeasured` only for the files mutator takes. */
export interface ViewedFile {
  readonly path: string
  readonly crapper: boolean
  readonly mutator: boolean
  readonly dryer: boolean
  readonly functions: readonly ScoredFunction[]
  readonly unmeasured: readonly { readonly line: number; readonly start: number; readonly what: string }[]
}

/** Workspace path to its files. */
export type ToolView = ReadonlyMap<string, readonly ViewedFile[]>

/** Code no scored function holds, named by its line's text: `what` is `<from> -> <to>` or `decision <node>`. */
export interface Unmeasured {
  readonly file: string
  readonly what: string
  readonly line: string
  /** Among the same `what` on the same line, from 1. */
  readonly nth: number
}

export interface UnmeasuredEntry extends Unmeasured {
  readonly reason: string
}

export interface UnmeasuredBaseline {
  readonly entries: readonly UnmeasuredEntry[]
}

const VIEW = new Where('the tool view (scripts/tool-view.py)')

export function parseToolView(json: string): ToolView {
  const whole = object(parseJson(json, VIEW), VIEW, ['workspaces'])
  return new Map(
    array(whole['workspaces'], VIEW.key('workspaces')).map((value, at) => {
      const where = VIEW.key('workspaces').item(at)
      const workspace = object(value, where, ['path', 'files'])
      const files = array(workspace['files'], where.key('files')).map((file, n) =>
        viewedFile(file, where.key('files').item(n)),
      )
      return [text(workspace['path'], where.key('path')), files] as const
    }),
  )
}

function viewedFile(value: unknown, where: Where): ViewedFile {
  const file = object(value, where, ['path', 'crapper', 'mutator', 'dryer', 'functions', 'unmeasured'])
  const path = text(file['path'], where.key('path'))
  const list = (key: string): readonly unknown[] => (file[key] === undefined ? [] : array(file[key], where.key(key)))
  return {
    path,
    crapper: flag(file['crapper'], where.key('crapper')),
    mutator: flag(file['mutator'], where.key('mutator')),
    dryer: flag(file['dryer'], where.key('dryer')),
    functions: list('functions').map((f, at) => scored(path, f, where.key('functions').item(at))),
    unmeasured: list('unmeasured').map((u, at) => {
      const w = where.key('unmeasured').item(at)
      const item = object(u, w, ['line', 'start', 'what'])
      return {
        line: integer(item['line'], w.key('line'), 1),
        start: integer(item['start'], w.key('start'), 0),
        what: text(item['what'], w.key('what')),
      }
    }),
  }
}

function scored(file: string, value: unknown, where: Where): ScoredFunction {
  const f = object(value, where, ['namespace', 'name', 'startLine', 'endLine', 'startByte', 'endByte'])
  return {
    file,
    name: functionName(file, text(f['namespace'], where.key('namespace')), text(f['name'], where.key('name'))),
    startLine: integer(f['startLine'], where.key('startLine'), 1),
    endLine: integer(f['endLine'], where.key('endLine'), 1),
    startByte: integer(f['startByte'], where.key('startByte'), 0),
    endByte: integer(f['endByte'], where.key('endByte'), 0),
  }
}

const SCRIPT = /\.(?:[cm]?[jt]s|[jt]sx)$/

/** The files under src/ that a tool passes over; a type declaration (.d.ts) holds no code to measure. */
export function unseenFiles(files: readonly ViewedFile[]): string[] {
  return files
    .filter((f) => SCRIPT.test(f.path) && !f.path.endsWith('.d.ts'))
    .flatMap((f) => {
      const skipping = (['crapper', 'mutator', 'dryer'] as const).filter((tool) => !f[tool])
      if (skipping.length === 0) return []
      return [`${f.path}: ${skipping.join(', ')} pass(es) over it, by its directory or file name; move or rename it`]
    })
}

/** Scripts under src/ or test/ that are not .ts: tsc and the coverage gate read only .ts. `paths` relative to the workspace. */
export function foreignScripts(paths: readonly string[]): string[] {
  return paths
    .filter((path) => SCRIPT.test(path) && !path.endsWith('.ts'))
    .map((path) => `${path}: type checking and the coverage gate read only .ts files; write it as .ts`)
}

/** A file that holds code some tool could run: a script (SCRIPT, .d.ts too), a Python script or a shell script. */
const CODE = /\.(?:[cm]?[jt]s|[jt]sx|py|sh|swift)$/

/**
 * The code files of a workspace that no gate measures and nothing accounts for: outside src/ and test/, not one of the
 * gate's own files (`own`: the catalog), and under no path that quality/gate.json `outside` lists with a reason; then
 * each listed path that holds no code file now. `files` relative to the workspace.
 */
export function codeOutside(
  files: readonly string[],
  outside: ReadonlyMap<string, string>,
  own: readonly string[],
): string[] {
  const covers = (path: string, file: string): boolean => (path.endsWith('/') ? file.startsWith(path) : file === path)
  const code = files.filter((file) => CODE.test(file) && !own.includes(file) && !/^(?:src|test)\//.test(file))
  return [
    ...code
      .filter((file) => ![...outside.keys()].some((path) => covers(path, file)))
      .map(
        (file) =>
          `${file}: code outside src/ and test/, which no gate measures; move it, or list it in quality/gate.json outside with the reason`,
      ),
    ...[...outside.keys()]
      .filter((path) => !code.some((file) => covers(path, file)))
      .map((path) => `quality/gate.json outside lists ${path}, which holds no code; drop it`),
  ]
}

/**
 * Code under src/ that imports code outside it by a relative path: the coverage step, the tool view and mutator read
 * only src/, so the imported code would run unmeasured. `sources` are the workspace's src/ files with their text.
 */
export function escapingImports(sources: readonly { readonly path: string; readonly text: string }[]): string[] {
  const specifier = /(?:\bfrom|\bimport)\s*\(?\s*(['"])(\.{1,2}\/[^'"]+)\1/g
  return sources.flatMap(({ path, text }) =>
    [...text.matchAll(specifier)].flatMap(([, , spec = '']) => {
      const target = posix.normalize(posix.join(posix.dirname(path), spec))
      if (!CODE.test(target) || target.startsWith('src/')) return []
      return [`${path} imports ${spec}: code outside src/, which the measuring steps do not read`]
    }),
  )
}

/** Code files of the repository in no workspace and not under docs/, the one place for code the gate does not read. */
export function codeInNoWorkspace(files: readonly string[], workspaces: readonly string[]): string[] {
  return files
    .filter(
      (file) => CODE.test(file) && !file.startsWith('docs/') && !workspaces.some((ws) => file.startsWith(`${ws}/`)),
    )
    .map(
      (file) =>
        `${file}: code in no workspace, which no gate measures; move it into one, or under docs/ if it never runs`,
    )
}

/** Packages under packages/ that the root package.json does not list: no gate but lint and format would see them. */
export function unlistedPackages(manifests: readonly string[], workspaces: readonly string[]): string[] {
  return manifests
    .map((manifest) => manifest.replace(/\/package\.json$/, ''))
    .filter((dir) => !workspaces.includes(dir))
    .map((dir) => `${dir} has a package.json but is not a workspace in the root package.json, so the gate skips it`)
}

/** Each piece of unmeasured code of `files`, named by its line; `read` gives a file's bytes. */
export function unmeasuredCode(files: readonly ViewedFile[], read: (file: string) => Buffer | undefined): Unmeasured[] {
  const items = files.flatMap((f) => {
    const source = read(f.path)
    if (source === undefined) return []
    return f.unmeasured.map((u) => ({ file: f.path, what: u.what, line: lineText(source, u.start) }))
  })
  return numbered(items, unmeasuredKey).map(([item, nth]) => ({ ...item, nth }))
}

function unmeasuredKey(u: Omit<Unmeasured, 'nth'> & { readonly nth?: number }): string {
  return [u.file, u.what, u.line].join('\n')
}

const key = (u: Unmeasured): string => `${unmeasuredKey(u)}\n${String(u.nth)}`
const shown = (u: Unmeasured): string =>
  `${u.file} ${u.what}${u.nth > 1 ? ` (#${String(u.nth)})` : ''} in \`${u.line}\``

/**
 * Unmeasured code against the baseline. A migration may move an entry to another file the same code went to; its reason
 * goes with it. Nothing is adopted: each entry needs its reason written by hand.
 */
export function judgeUnmeasured(
  found: readonly Unmeasured[],
  baseline: UnmeasuredBaseline,
  migration: WorkspaceMigration,
): Verdict<UnmeasuredBaseline> {
  const moved = (u: Unmeasured, e: UnmeasuredEntry): boolean =>
    u.what === e.what && filesMovedTo(migration, e.file).includes(u.file)
  const { unexcused, pairs, moved: movedPairs, unused } = pairUp(found, key, baseline.entries, key, moved)
  return {
    worse: unexcused.map(
      (u) => `${shown(u)}: in no function crapper scores, so no CRAP score or mutant covers it (CONTRIBUTING.md)`,
    ),
    stale: unused.map((e) => `${shown(e)}: measured or gone now, drop it from the baseline`),
    tightened: { entries: pairs.map(([u, e]) => ({ ...u, reason: e.reason })) },
    migrated: movedPairs.map(([u, e]) => `${shown(e)} -> ${shown(u)}`),
  }
}

const SOURCE = 'quality/unmeasured-baseline.json'

export function parseUnmeasuredBaseline(json: string | undefined): UnmeasuredBaseline {
  if (json === undefined) return { entries: [] }
  const where = new Where(SOURCE)
  const whole = object(parseJson(json, where), where, ['unmeasured'])
  return {
    entries: array(whole['unmeasured'], where.key('unmeasured')).map((value, at) => {
      const w = where.key('unmeasured').item(at)
      const e = object(value, w, ['file', 'what', 'line', 'nth', 'reason'])
      return {
        file: filled(e['file'], w.key('file')),
        what: filled(e['what'], w.key('what')),
        line: filled(e['line'], w.key('line')),
        nth: e['nth'] === undefined ? 1 : integer(e['nth'], w.key('nth'), 2),
        reason: filled(e['reason'], w.key('reason')),
      }
    }),
  }
}

export function serializeUnmeasuredBaseline(baseline: UnmeasuredBaseline): string | undefined {
  return serializeList('unmeasured', baseline.entries, key, (e) => ({
    file: e.file,
    what: e.what,
    line: e.line,
    ...(e.nth === 1 ? {} : { nth: e.nth }),
    reason: e.reason,
  }))
}
