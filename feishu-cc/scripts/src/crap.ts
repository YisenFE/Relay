// crapper's .metrics/crap.edn judged against quality/crap-baseline.json. crapper's own --threshold fails only above
// the number; this gate fails at the limit.

import { pairUp, serializeList, type Verdict } from './baseline.ts'
import { field, list, type Edn } from './edn.ts'
import { functionName, type ScoredFunction } from './functions.ts'
import { movedHere, type WorkspaceMigration } from './migration.ts'
import { array, filled, number, object, parseJson, text, Where } from './parse.ts'

export const CRAP_LIMIT = 10

/** One scored function; a baseline lists the same shape, with the score it may not exceed. */
export interface CrapEntry {
  readonly file: string
  /** As functions.ts names it: `Class.method` or a module-level name. */
  readonly function: string
  readonly crap: number
}

export interface CrapBaseline {
  readonly functions: readonly CrapEntry[]
}

/**
 * crap.edn's entries, each placed in its file: the file among `functions` (the tool view's) that holds a function of
 * that name. The gate always passes coverage, so every entry has a score; a run with --no-coverage (scores nil) is
 * refused.
 */
export function readCrap(edn: Edn, functions: readonly ScoredFunction[]): CrapEntry[] {
  const where = new Where('crap.edn')
  return list(field(edn, 'entries'), where.key('entries')).map((entry, at) => {
    const w = where.key('entries').item(at)
    const namespace = text(field(entry, 'namespace'), w.key('namespace'))
    const name = text(field(entry, 'name'), w.key('name'))
    // A namespace of another file's module keeps its module in the name, so it names no function of this file.
    const file = functions.find((f) => f.name === functionName(f.file, namespace, name))?.file
    if (file === undefined) return w.fail(`${namespace} ${name} is in no file the tool view lists`)
    return { file, function: functionName(file, namespace, name), crap: number(field(entry, 'crap'), w.key('crap')) }
  })
}

const key = (entry: CrapEntry): string => `${entry.file}\n${entry.function}`
const named = (entry: CrapEntry): string => `${entry.file} ${entry.function}`

export function judgeCrap(
  entries: readonly CrapEntry[],
  baseline: CrapBaseline,
  migration: WorkspaceMigration,
): Verdict<CrapBaseline> {
  const over = entries.filter((entry) => entry.crap >= CRAP_LIMIT)
  const moved = (f: CrapEntry, e: CrapEntry): boolean => f.crap <= e.crap && movedHere(migration, e, f)
  const { unexcused, pairs, moved: movedPairs, unused } = pairUp(over, key, baseline.functions, key, moved)
  const adopted = migration.adopt ? unexcused : []
  const score = (f: CrapEntry): string => `CRAP ${f.crap.toFixed(1)}`
  return {
    worse: [
      ...unexcused
        .filter((f) => !adopted.includes(f))
        .map((f) => `${named(f)}: ${score(f)}, limit is under ${String(CRAP_LIMIT)}`),
      ...pairs
        .filter(([f, e]) => f.crap > e.crap)
        .map(([f, e]) => `${named(f)}: ${score(f)}, baseline is ${String(e.crap)}`),
    ],
    stale: [
      ...pairs
        .filter(([f, e]) => f.crap < e.crap)
        .map(([f, e]) => `${named(f)}: ${score(f)}, better than its baseline ${String(e.crap)}`),
      ...unused.map((e) => `${named(e)}: under CRAP ${String(CRAP_LIMIT)} now, drop it from the baseline`),
    ],
    tightened: { functions: [...pairs.map(([f]) => f), ...adopted] },
    migrated: [
      ...movedPairs.map(([f, e]) => `${named(e)} (${String(e.crap)}) -> ${named(f)} (${f.crap.toFixed(1)})`),
      ...adopted.map((f) => `adopted: ${named(f)} ${score(f)}`),
    ],
  }
}

const SOURCE = 'quality/crap-baseline.json'

export function parseCrapBaseline(json: string | undefined): CrapBaseline {
  if (json === undefined) return { functions: [] }
  const where = new Where(SOURCE)
  const whole = object(parseJson(json, where), where, ['functions'])
  return {
    functions: array(whole['functions'], where.key('functions')).map((value, at) => {
      const w = where.key('functions').item(at)
      const f = object(value, w, ['file', 'function', 'crap'])
      return {
        file: filled(f['file'], w.key('file')),
        function: filled(f['function'], w.key('function')),
        crap: number(f['crap'], w.key('crap')),
      }
    }),
  }
}

export function serializeCrapBaseline(baseline: CrapBaseline): string | undefined {
  return serializeList('functions', baseline.functions, key)
}
