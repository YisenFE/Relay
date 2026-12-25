// The coverage gate: Node's lcov for a workspace must list every source file, and every function in it must have been
// called (FNDA above 0). Node writes FNDA:0 for uncalled named functions, methods, arrow properties and anonymous
// arrows alike. What truly cannot run inside the test process (a CLI entry that only runs as a child process) is
// exempted in quality/coverage-baseline.json, with a reason.
//
// A function is named by its place, never its line: a function crapper scores by its crapper name
// (`Runtime.resource`, functions.ts), any other by the scored function around it (`anonymous function 2 in
// Runtime.resource`, `close in Hub.open`), so that editing other code leaves an exemption standing.

import { numbered, pairUp, serializeList, type Verdict } from './baseline.ts'
import { enclosing, type ScoredFunction } from './functions.ts'
import { filesMovedTo, movedHere, type WorkspaceMigration } from './migration.ts'
import { array, filled, object, parseJson, ShapeError, Where } from './parse.ts'

export interface FunctionCalls {
  /** As lcov names it: `validate`, `anonymous_17`, `<instance_members_initializer>`. */
  readonly name: string
  readonly line: number
  readonly hits: number
}

/** Source file (as lcov names it, relative to the workspace) to its functions. */
export type Lcov = ReadonlyMap<string, readonly FunctionCalls[]>

export interface Exemption {
  readonly file: string
  /** Absent: the whole file is exempt, for a file no test can load. */
  readonly function?: string
  readonly reason: string
}

export interface CoverageBaseline {
  readonly exempt: readonly Exemption[]
}

interface Gap {
  readonly file: string
  readonly function?: string
}

/** One record per file, as the test step writes it (lcov.ts). FN and FNDA lines name the functions in the same order. */
export function readLcov(text: string): Lcov {
  const files = new Map<string, FunctionCalls[]>()
  let lines: number[] = []
  let current: FunctionCalls[] | undefined
  for (const line of text.split('\n')) {
    if (line.startsWith('SF:')) files.set(line.slice(3), (current = []))
    else if (line === 'end_of_record') [current, lines] = [undefined, []]
    else if (line.startsWith('FN:')) lines.push(Number(line.slice(3, line.indexOf(','))))
    else if (line.startsWith('FNDA:')) lcovFunction(current, line.slice(5), lines)
  }
  return files
}

/** `lines`: the first line of each function of the record, in FN order. */
function lcovFunction(record: FunctionCalls[] | undefined, value: string, lines: readonly number[]): void {
  const comma = value.indexOf(',')
  const hits = Number(value.slice(0, comma))
  const line = record === undefined ? undefined : lines[record.length]
  if (record === undefined || !Number.isInteger(hits) || line === undefined) {
    throw new ShapeError('lcov.info is not in the shape the gate reads')
  }
  record.push({ name: value.slice(comma + 1), line, hits })
}

const ANONYMOUS = 'anonymous function'

/**
 * The name of each function of `file`, by its place among the scored `functions`, with its calls. Anonymous functions
 * in one place are numbered in source order, and so are two functions that would get the same name.
 */
export function namedCalls(
  file: string,
  calls: readonly FunctionCalls[],
  functions: readonly ScoredFunction[],
): { readonly name: string; readonly hits: number }[] {
  const based = calls.map((call) => ({ call, base: baseName(file, call, functions) }))
  return numbered(based, (b) => b.base).map(([{ call, base }, n]) => {
    if (base.startsWith(ANONYMOUS))
      return { name: base.replace(ANONYMOUS, `${ANONYMOUS} ${String(n)}`), hits: call.hits }
    return { name: n > 1 ? `${base} (#${String(n)})` : base, hits: call.hits }
  })
}

function baseName(file: string, call: FunctionCalls, functions: readonly ScoredFunction[]): string {
  const around = enclosing(functions, file, call.line)
  const anonymous = /^anonymous_\d+$/.test(call.name)
  if (!anonymous && around?.startLine === call.line && around.name.split('.').at(-1) === call.name) return around.name
  const scope = around === undefined ? '' : ` in ${around.name}`
  return `${anonymous ? ANONYMOUS : call.name}${scope}`
}

/** The scored function a gap's name places it in: `X in F` and `F` are both in F. */
function scopeOf(name: string): string {
  return name.replace(/^.* in /, '')
}

const key = (gap: Gap): string => JSON.stringify([gap.file, gap.function])
const shown = (gap: Gap): string => (gap.function === undefined ? gap.file : `${gap.file} ${gap.function}`)

/**
 * `sources` are the workspace's source files, relative to it, the way lcov names them. An exemption follows its
 * function, or its file, where a migration moves it, with its reason. Nothing is adopted: a reason is written by hand.
 */
export function judgeCoverage(
  lcov: Lcov,
  sources: readonly string[],
  functions: readonly ScoredFunction[],
  baseline: CoverageBaseline,
  migration: WorkspaceMigration,
): Verdict<CoverageBaseline> {
  const gaps = sources.flatMap((file): Gap[] => {
    const calls = lcov.get(file)
    if (calls === undefined) return [{ file }]
    return namedCalls(file, calls, functions)
      .filter((call) => call.hits === 0)
      .map((call) => ({ file, function: call.name }))
  })
  const moved = (gap: Gap, e: Exemption): boolean => {
    if (gap.function === undefined || e.function === undefined) {
      return gap.function === e.function && filesMovedTo(migration, e.file).includes(gap.file)
    }
    return movedHere(
      migration,
      { file: e.file, function: scopeOf(e.function) },
      { file: gap.file, function: scopeOf(gap.function) },
    )
  }
  const { unexcused, pairs, moved: movedPairs, unused } = pairUp(gaps, key, baseline.exempt, key, moved)
  return {
    worse: unexcused.map((gap) =>
      gap.function === undefined ? `${gap.file}: not loaded by any test` : `${shown(gap)}: never called by the tests`,
    ),
    stale: unused.map((e) => `${shown(e)}: covered now, drop its exemption`),
    tightened: { exempt: pairs.map(([gap, e]) => ({ ...gap, reason: e.reason })) },
    migrated: movedPairs.map(([gap, e]) => `${shown(e)} -> ${shown(gap)}`),
  }
}

const SOURCE = 'quality/coverage-baseline.json'

export function parseCoverageBaseline(json: string | undefined): CoverageBaseline {
  if (json === undefined) return { exempt: [] }
  const where = new Where(SOURCE)
  const whole = object(parseJson(json, where), where, ['exempt'])
  return {
    exempt: array(whole['exempt'], where.key('exempt')).map((value, at) => {
      const w = where.key('exempt').item(at)
      const e = object(value, w, ['file', 'function', 'reason'])
      const file = filled(e['file'], w.key('file'))
      const reason = filled(e['reason'], w.key('reason'))
      return e['function'] === undefined
        ? { file, reason }
        : { file, function: filled(e['function'], w.key('function')), reason }
    }),
  }
}

export function serializeCoverageBaseline(baseline: CoverageBaseline): string | undefined {
  return serializeList('exempt', baseline.exempt, key)
}
