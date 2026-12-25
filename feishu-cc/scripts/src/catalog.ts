// A workspace's hand-written mutation catalog: `mutations.mjs` beside its package.json, whose default export lists
// mutants, and `survivors.json`, the ones allowed to survive, each with the reason. The kernel brought both from
// dreamux-next, whose runner (scripts/mutate.mjs at 65b2298) this replaces. A mutant is
//   { id, note, file, find, replace, run, timeoutMs? }  or  { id, note, edits: [{ file, find, replace }], run, … }
// with paths relative to the workspace and `run` the argv that must fail for the mutant to be killed: within
// `timeoutMs` when the entry sets it, else within the longer of 300 s and TIMES_UNMUTATED times the run of `run` on
// unmutated code. Each find text must occur exactly once where it applies (edits apply in order): a find text that is
// gone mutates nothing, and one that occurs twice may mutate the wrong place; either fails, so the catalog follows the
// code it guards. Planning is cheap, so the fast check plans the catalog on every commit (the catalog-plan step) and
// the full check runs it.
//
// The verdict is the baseline rule of every gate: a survivor that survivors.json does not list is worse; a listed one
// that is killed now, or that names no mutant, is stale. `npm run baselines` drops stale entries; it never adds one,
// since each needs its reason written by hand.

import type { Verdict } from './baseline.ts'
import { readResult, type Mutant, type Outcome, type Result } from './mutants.ts'
import { array, filled, integer, object, parseJson, reasons, strings, text, Where, type JsonObject } from './parse.ts'

export const CATALOG = 'mutations.mjs'
export const SURVIVORS = 'survivors.json'
/** dreamux-next's bound for one mutant's command: now the unmutated run's, and the least a mutant's run gets. */
const UNMUTATED_TIMEOUT_MS = 300_000
/**
 * A mutant's run may take this many times as long as the unmutated run of its command, unless its entry sets
 * `timeoutMs`. The multiple was set by the slowest mutant measured: LC-failed-retried, run against the kernel's whole
 * suite, was killed after 425 s against an unmutated run of 12 s (35 times), within the gate's budget, its test
 * processes having spun until they ran out of memory. It has since run a test file of its own, where it fails by
 * assertion at once.
 */
const TIMES_UNMUTATED = 60

interface Edit {
  readonly file: string
  readonly find: string
  readonly replace: string
}

export interface CatalogMutant {
  readonly id: string
  readonly note: string
  readonly edits: readonly Edit[]
  readonly run: readonly string[]
  /** The entry's own time limit; undefined when the unmutated run's time sets it. */
  readonly timeoutMs: number | undefined
}

export interface Survivors {
  /** Mutant id to the reason it may survive. */
  readonly allowed: ReadonlyMap<string, string>
}

/** What the catalog run writes for the step to judge. */
export interface CatalogReport {
  /** Mistakes in the catalog itself; when any, nothing ran. */
  readonly problems: readonly string[]
  readonly mutants: readonly { readonly id: string; readonly note: string }[]
  readonly result: Result
}

const SOURCE = new Where(CATALOG)

/** The default export of mutations.mjs, checked where it comes in. dreamux-next's runner also took `tests` and
 *  `typecheck`; the kernel's catalog uses `run` alone, so only it is read. */
export function parseCatalog(value: unknown): CatalogMutant[] {
  return array(value, SOURCE).map((m, at) => catalogMutant(m, SOURCE.item(at)))
}

function catalogMutant(value: unknown, where: Where): CatalogMutant {
  const m = object(value, where, ['id', 'note', 'file', 'find', 'replace', 'edits', 'run', 'timeoutMs'])
  const listed = where.key('edits')
  const edits =
    m['edits'] === undefined
      ? [edit(m, where)]
      : array(m['edits'], listed).map((e, at) =>
          edit(object(e, listed.item(at), ['file', 'find', 'replace']), listed.item(at)),
        )
  if (edits.length === 0) where.key('edits').fail('must hold at least one edit')
  const run = strings(m['run'], where.key('run'))
  if (run.length === 0) where.key('run').fail('must be the argv that must fail')
  return {
    id: filled(m['id'], where.key('id')),
    note: m['note'] === undefined ? '' : text(m['note'], where.key('note')),
    edits,
    run,
    timeoutMs: m['timeoutMs'] === undefined ? undefined : integer(m['timeoutMs'], where.key('timeoutMs'), 1),
  }
}

function edit(value: JsonObject, where: Where): Edit {
  return {
    file: text(value['file'], where.key('file')),
    find: text(value['find'], where.key('find')),
    replace: text(value['replace'], where.key('replace')),
  }
}

/**
 * The mutants to run, each with the full text of the files it changes, or the problems that keep the catalog from
 * running: an id used twice, a find text that does not occur exactly once, a listed survivor that names no mutant.
 * `read` gives a workspace file's text, undefined when there is none.
 */
export function planCatalog(
  catalog: readonly CatalogMutant[],
  read: (file: string) => string | undefined,
  survivors: Survivors,
): { mutants: Mutant[]; problems: string[] } {
  const ids = catalog.map((m) => m.id)
  const problems = ids.filter((id, at) => ids.indexOf(id) !== at).map((id) => `${id}: the id is used twice`)
  const mutants = catalog.flatMap((m) => {
    const files = applyEdits(m, read)
    if (typeof files === 'string') {
      problems.push(`${m.id}: ${files}`)
      return []
    }
    const command =
      m.timeoutMs === undefined
        ? { argv: m.run, timeoutMs: UNMUTATED_TIMEOUT_MS, timesUnmutated: TIMES_UNMUTATED }
        : { argv: m.run, timeoutMs: m.timeoutMs }
    return [{ id: m.id, files, command, retryWhenKilled: survivors.allowed.has(m.id) }]
  })
  const unknown = [...survivors.allowed.keys()].filter((id) => !ids.includes(id))
  problems.push(...unknown.map((id) => `${id}: listed in ${SURVIVORS}, but there is no such mutant`))
  return { mutants, problems }
}

/** The mutated files, or what is wrong with an edit. */
function applyEdits(m: CatalogMutant, read: (file: string) => string | undefined): Mutant['files'] | string {
  const texts = new Map<string, string>()
  for (const { file, find, replace } of m.edits) {
    if (file.startsWith('/') || file.split('/').includes('..')) return `${file} is outside the workspace`
    const text = texts.has(file) ? texts.get(file) : read(file)
    if (text === undefined) return `${file} does not exist`
    const count = text.split(find).length - 1
    if (count !== 1) return `its find text occurs ${String(count)} times in ${file}, not once`
    texts.set(
      file,
      text.replace(find, () => replace),
    )
  }
  return [...texts].map(([path, text]) => ({ path, text }))
}

type Standing = 'fine' | 'kept' | 'unlisted' | 'stale' | 'unknown'

export function judgeCatalog(report: CatalogReport, survivors: Survivors): Verdict<Survivors> {
  const outcomes = new Map(report.result.outcomes.map((o) => [o.id, o]))
  const judged = report.mutants.flatMap((m) => {
    const outcome = outcomes.get(m.id)
    return outcome === undefined ? [] : [{ ...m, standing: standingOf(outcome, survivors.allowed.has(m.id)) }]
  })
  const at = (wanted: Standing): typeof judged => judged.filter((j) => j.standing === wanted)
  const standing = new Map(judged.map((j) => [j.id, j.standing]))
  // A listed mutant that did not run (a broken catalog, a red baseline, one out of --changed's scope) is not known to
  // be killed: it stays, as do the ones that survived or timed out twice.
  const kept = new Set(
    report.mutants.filter((m) => ['kept', 'unknown', undefined].includes(standing.get(m.id))).map((m) => m.id),
  )
  return {
    worse: [
      ...report.problems,
      ...redBaselines(report.result),
      ...at('unlisted').map((j) => `${j.id} survived: ${j.note}`),
      ...at('unknown').map((j) => `${j.id}: timed out twice, so whether it survives is not known; run it alone`),
    ],
    stale: at('stale').map((j) => `${j.id}: killed now, drop it from ${SURVIVORS}`),
    tightened: { allowed: new Map([...survivors.allowed].filter(([id]) => kept.has(id))) },
    migrated: [],
  }
}

/** Where a mutant stands against the list: a listed one that timed out twice may or may not survive. */
function standingOf(outcome: Outcome, listed: boolean): Standing {
  if (!listed) return outcome.run.status === 'passed' ? 'unlisted' : 'fine'
  if (outcome.run.status === 'passed') return 'kept'
  return outcome.run.status === 'timed out' ? 'unknown' : 'stale'
}

function redBaselines(result: Result): string[] {
  return result.baselines.flatMap(({ argv, run }) => {
    if (run.status === 'passed') return []
    const why = run.status === 'timed out' ? 'timed out twice' : `is red: ${run.why.join(' | ')}`
    return [`the unmutated run ${why}, so no mutant ran (each would count as killed): ${argv.join(' ')}`]
  })
}

/** What the catalog run wrote, checked where the step reads it. */
export function parseCatalogReport(json: string): CatalogReport {
  const where = new Where('the catalog report')
  const whole = object(parseJson(json, where), where, ['problems', 'mutants', 'result'])
  return {
    problems: strings(whole['problems'], where.key('problems')),
    mutants: array(whole['mutants'], where.key('mutants')).map((value, at) => {
      const w = where.key('mutants').item(at)
      const m = object(value, w, ['id', 'note'])
      return { id: text(m['id'], w.key('id')), note: text(m['note'], w.key('note')) }
    }),
    result: readResult(whole['result'], where.key('result')),
  }
}

export function parseSurvivors(json: string | undefined): Survivors {
  if (json === undefined) return { allowed: new Map() }
  const where = new Where(SURVIVORS)
  return { allowed: reasons(object(parseJson(json, where), where), where) }
}

/** In the shape and order it was written by hand; undefined (no file) when nothing may survive. */
export function serializeSurvivors(survivors: Survivors): string | undefined {
  if (survivors.allowed.size === 0) return undefined
  return `${JSON.stringify(Object.fromEntries(survivors.allowed), null, 2)}\n`
}
