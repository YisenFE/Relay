// A mutant as quality/mutation-baseline.json names it, and the labels someone gave the survivor. The baseline
// (mutation.ts) reads both, and so does a migration (migration.ts), which is the one way a label changes: the
// rewrite then prints the change, for the commit message, and a baseline edited by hand shows nothing.

import { filled, oneOf, strings, type JsonObject, type Where } from './parse.ts'

/** A mutant named by its place. */
export interface Mutation {
  readonly file: string
  readonly function: string
  readonly from: string
  readonly to: string
  /** The text of the line the mutated code is on (baseline.ts, lineText). */
  readonly line: string
  /** Among the same mutation on the same line of the function, from 1. */
  readonly nth: number
}

export const mutationKey = (m: Mutation): string => [m.file, m.function, m.from, m.to, m.line, String(m.nth)].join('\n')
export const named = (m: Mutation): string =>
  `${m.file} ${m.function} ${m.from} -> ${m.to}${m.nth > 1 ? ` (#${String(m.nth)})` : ''} in \`${m.line}\``

/** The UB review's classes of a survivor (docs/research/kernel-ub-review.md 1.4). */
export const CLASSES = ['equivalent', 'defensive', 'dead', 'unspecified', 'gap'] as const

/** What someone has said of a survivor; kept through every rewrite, and changed only by a migration. */
export interface Labels {
  /** Why it survives. */
  readonly class?: (typeof CLASSES)[number]
  /** The catalog mutants (mutations.mjs) on the same expression. */
  readonly catalog?: readonly string[]
  /** Where the classification came from, when that is not the review itself (a probe and its log). */
  readonly note?: string
}

/** The keys of the labels, in the order a baseline entry writes them. */
export const LABELS = ['class', 'catalog', 'note'] as const

/** What a migration says of each label: a value sets it, null removes it, and one it leaves out stays. */
export type LabelChanges = { readonly [K in keyof Labels]?: Labels[K] | null }

/** The labels a migration gives under the keys of `LABELS`: each a value, or null. */
export function parseLabelChanges(m: JsonObject, where: Where): LabelChanges {
  const given = <T>(key: (typeof LABELS)[number], read: (value: unknown, w: Where) => T): T | null | undefined =>
    m[key] === undefined || m[key] === null ? m[key] : read(m[key], where.key(key))
  const kind = given('class', (value, w) => oneOf(value, CLASSES, w))
  const catalog = given('catalog', (value, w) => {
    const ids = strings(value, w)
    return ids.length === 0 ? w.fail('must name at least one catalog mutant') : ids
  })
  const note = given('note', filled)
  // Only the keys that were given: one left out says nothing, and must not read as a label to remove.
  return {
    ...(kind === undefined ? {} : { class: kind }),
    ...(catalog === undefined ? {} : { catalog }),
    ...(note === undefined ? {} : { note }),
  }
}

/** The labels of a baseline entry: read as a migration's, but there is nothing for a null to remove. */
export function parseLabels(m: JsonObject, where: Where): Labels {
  const none = LABELS.find((key) => m[key] === null)
  if (none !== undefined) return where.key(none).fail('must not be null: leave the key out')
  return relabelled({}, parseLabelChanges(m, where))
}

/** `labels` after `changes`. */
export function relabelled(labels: Labels, changes: LabelChanges): Labels {
  const { class: kind, catalog, note } = { ...labels, ...changes }
  return {
    ...(kind === undefined || kind === null ? {} : { class: kind }),
    ...(catalog === undefined || catalog === null ? {} : { catalog }),
    ...(note === undefined || note === null ? {} : { note }),
  }
}

/** Each label that differs between `before` and `after`, as `class "dead" -> "equivalent"`. */
export function labelDifferences(before: Labels, after: Labels): string[] {
  const shown = (value: unknown): string => (value === undefined ? 'none' : JSON.stringify(value))
  return LABELS.filter((key) => shown(before[key]) !== shown(after[key])).map(
    (key) => `${key} ${shown(before[key])} -> ${shown(after[key])}`,
  )
}
