// dryer's .metrics/dry.edn judged against quality/dry-baseline.json. dryer always exits 0; it reports pairs at or
// above the threshold it is given. Paths are relative to the root, since dryer runs once over every workspace.

import { pairUp, serializeList, type Verdict } from './baseline.ts'
import { field, list, type Edn } from './edn.ts'
import { filesMovedTo, type WorkspaceMigration } from './migration.ts'
import { array, filled, integer, number, object, parseJson, text, Where } from './parse.ts'

export const DRY_THRESHOLD = 0.8

interface Span {
  readonly file: string
  readonly startLine: number
  readonly endLine: number
}

export interface Duplicate {
  readonly score: number
  readonly left: Span
  readonly right: Span
}

/** Each pair of files excuses one duplicate between them, in either order. */
export interface DryBaseline {
  readonly pairs: readonly { readonly left: string; readonly right: string }[]
}

export function readDuplicates(edn: Edn): Duplicate[] {
  const where = new Where('dry.edn')
  const span = (value: Edn | undefined, w: Where): Span => ({
    file: text(field(value, 'file'), w.key('file')),
    startLine: integer(field(value, 'start-line'), w.key('start-line'), 1),
    endLine: integer(field(value, 'end-line'), w.key('end-line'), 1),
  })
  return list(field(edn, 'candidates'), where.key('candidates')).map((candidate, at) => {
    const w = where.key('candidates').item(at)
    return {
      score: number(field(candidate, 'score'), w.key('score')),
      left: span(field(candidate, 'left'), w.key('left')),
      right: span(field(candidate, 'right'), w.key('right')),
    }
  })
}

const pairKey = (left: string, right: string): string => [left, right].sort().join('\n')

/**
 * `migration` is the root's: its paths, like dryer's, are relative to the root. A move of either file of a pair lets
 * the pair follow it.
 */
export function judgeDuplicates(
  duplicates: readonly Duplicate[],
  baseline: DryBaseline,
  migration: WorkspaceMigration,
): Verdict<DryBaseline> {
  const after = (file: string): string[] => {
    const moved = filesMovedTo(migration, file)
    return moved.length === 0 ? [file] : moved
  }
  const moved = (d: Duplicate, p: DryBaseline['pairs'][number]): boolean =>
    pairKey(d.left.file, d.right.file) !== pairKey(p.left, p.right) &&
    after(p.left).some((left) =>
      after(p.right).some((right) => pairKey(left, right) === pairKey(d.left.file, d.right.file)),
    )
  const {
    unexcused,
    pairs,
    moved: movedPairs,
    unused,
  } = pairUp(
    duplicates,
    (d) => pairKey(d.left.file, d.right.file),
    baseline.pairs,
    (p) => pairKey(p.left, p.right),
    moved,
  )
  const adopted = migration.adopt ? unexcused : []
  const pairOf = (d: Duplicate): DryBaseline['pairs'][number] => ({ left: d.left.file, right: d.right.file })
  return {
    worse: unexcused
      .filter((d) => !adopted.includes(d))
      .map((d) => `similarity ${d.score.toFixed(2)}: ${spanText(d.left)} and ${spanText(d.right)}`),
    stale: unused.map((p) => `${p.left} and ${p.right}: no duplicate between them now`),
    tightened: {
      pairs: [...pairs.map(([d, p]) => (movedPairs.some(([m]) => m === d) ? pairOf(d) : p)), ...adopted.map(pairOf)],
    },
    migrated: [
      ...movedPairs.map(([d, p]) => `${p.left} and ${p.right} -> ${d.left.file} and ${d.right.file}`),
      ...adopted.map((d) => `adopted: ${d.left.file} and ${d.right.file}`),
    ],
  }
}

function spanText(span: Span): string {
  return `${span.file}:${String(span.startLine)}-${String(span.endLine)}`
}

const SOURCE = 'quality/dry-baseline.json'

export function parseDryBaseline(json: string | undefined): DryBaseline {
  if (json === undefined) return { pairs: [] }
  const where = new Where(SOURCE)
  const whole = object(parseJson(json, where), where, ['pairs'])
  return {
    pairs: array(whole['pairs'], where.key('pairs')).map((value, at) => {
      const w = where.key('pairs').item(at)
      const p = object(value, w, ['left', 'right'])
      return { left: filled(p['left'], w.key('left')), right: filled(p['right'], w.key('right')) }
    }),
  }
}

export function serializeDryBaseline(baseline: DryBaseline): string | undefined {
  return serializeList('pairs', baseline.pairs, (p) => pairKey(p.left, p.right))
}
