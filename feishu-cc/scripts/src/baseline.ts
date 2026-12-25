// What the measuring gates share. A baseline lists findings that are known and tolerated, so code that arrives with
// debt (the kernel until M3) passes, and may only get better: a finding the baseline does not excuse is worse, and an
// entry the code no longer needs, or a score now better than recorded, is stale. Both fail the gate; `npm run
// baselines` writes the tightened baseline, and refuses when anything got worse.
//
// An entry excuses a finding with the same key, and a key names the finding's place in the code (file, function, the
// text around it), never a line number or byte offset, so editing other code leaves it standing. Moving the code
// itself changes the key; a migration (migration.ts), given only to a rewrite, then says where the code went, and an
// entry pairs with a finding at that new place when everything but the place still matches. Those pairs are listed,
// so the commit can show that each old entry found its new finding and nothing slipped in beside them.

export interface Verdict<B> {
  /** Findings the baseline does not excuse. */
  readonly worse: readonly string[]
  /** Baseline entries the code no longer needs, or that record a worse score than the code has now. */
  readonly stale: readonly string[]
  /** The baseline the current results justify: only the entries still needed, at the current scores. */
  readonly tightened: B
  /** Entries paired with a finding only through the migration, and findings it adopted: `old -> new`. */
  readonly migrated: readonly string[]
}

export interface Paired<F, E> {
  readonly unexcused: readonly F[]
  /** Each finding with the entry that excuses it. */
  readonly pairs: readonly (readonly [F, E])[]
  /** The pairs among `pairs` made through the migration. */
  readonly moved: readonly (readonly [F, E])[]
  readonly unused: readonly E[]
}

/**
 * Pairs each finding with one baseline entry of the same key. Then, when a migration gives `moved`, the findings and
 * entries left over pair wherever `moved` says an entry may now stand: as many pairs as can be made at once, so that
 * the order of the lists decides nothing.
 */
export function pairUp<F, E>(
  found: readonly F[],
  findingKey: (finding: F) => string,
  entries: readonly E[],
  entryKey: (entry: E) => string,
  moved?: (finding: F, entry: E) => boolean,
): Paired<F, E> {
  const unused = [...entries]
  const pairs: (readonly [F, E])[] = []
  const unexcused = found.filter((finding) => {
    const at = unused.findIndex((entry) => entryKey(entry) === findingKey(finding))
    const [entry] = at < 0 ? [] : unused.splice(at, 1)
    if (entry !== undefined) pairs.push([finding, entry])
    return entry === undefined
  })
  if (moved === undefined) return { unexcused, pairs, moved: [], unused }
  const matched = maximumMatching(unexcused, unused, moved)
  const movedPairs = matched.map(([f, e]) => [unexcused[f], unused[e]] as [F, E])
  return {
    unexcused: unexcused.filter((_, f) => !matched.some(([paired]) => paired === f)),
    pairs: [...pairs, ...movedPairs],
    moved: movedPairs,
    unused: unused.filter((_, e) => !matched.some(([, paired]) => paired === e)),
  }
}

/**
 * The most pairs of a finding and an entry that `fits` allows, each used once (augmenting paths): a greedy pass could
 * give an entry that fits two findings to the first, and leave the second unexcused while another entry fit it alone.
 */
function maximumMatching<F, E>(
  found: readonly F[],
  entries: readonly E[],
  fits: (finding: F, entry: E) => boolean,
): (readonly [number, number])[] {
  const holder: (number | undefined)[] = entries.map(() => undefined)
  const place = (f: number, tried: Set<number>): boolean =>
    entries.some((entry, e) => {
      const finding = found[f]
      if (tried.has(e) || finding === undefined || !fits(finding, entry)) return false
      tried.add(e)
      const current = holder[e]
      if (current !== undefined && !place(current, tried)) return false
      holder[e] = f
      return true
    })
  found.forEach((_, f) => place(f, new Set()))
  return holder.flatMap((f, e) => (f === undefined ? [] : [[f, e] as const]))
}

/**
 * A baseline file's text, its entries sorted by `order` and each written as `write` lays it out, so that rewriting it
 * after any run gives the same bytes; or undefined when there is no entry, and the file should not exist.
 */
export function serializeList<T>(
  key: string,
  items: readonly T[],
  order: (item: T) => string,
  write: (item: T) => object = (item) => item as object,
): string | undefined {
  if (items.length === 0) return undefined
  const sorted = items.toSorted((a, b) => compare(order(a), order(b)))
  return `${JSON.stringify({ [key]: sorted.map(write) }, null, 2)}\n`
}

/** By code unit: the same order on every machine, whatever its locale. */
export function compare(a: string, b: string): number {
  return Number(a > b) - Number(a < b)
}

/** The text of the source line holding `offset` (a UTF-8 byte offset), trimmed, with each run of spaces as one. */
export function lineText(source: Buffer, offset: number): string {
  const before = source
    .subarray(0, offset)
    .toString('utf8')
    .replace(/^[\s\S]*\n/, '')
  const after = source
    .subarray(offset)
    .toString('utf8')
    .replace(/\n[\s\S]*$/, '')
  return `${before}${after}`.trim().replaceAll(/\s+/g, ' ')
}

/**
 * Numbers items that share a key in the order given, from 1: the n-th `??` on the same line of the same function. With
 * the number in the key, two such items are told apart, and an entry cannot excuse its neighbour.
 */
export function numbered<T>(items: readonly T[], key: (item: T) => string): (readonly [T, number])[] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const n = (seen.get(key(item)) ?? 0) + 1
    seen.set(key(item), n)
    return [item, n] as const
  })
}
