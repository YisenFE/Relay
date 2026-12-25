// Deterministic order, derived from declarations only (never from registration or activation time):
// a plugin rank from a topological sort of declared edges, and a per-call tap order on top of it.
import type { PluginSpec } from './spec.ts'

/** What the rank reads of a plugin's spec. */
type Decl = Pick<PluginSpec, 'deps' | 'optional' | 'before' | 'after' | 'provides'>

/**
 * Edges: a dependency (plugin name, or the plugin that declares a depended-on service) comes before
 * its dependent; `after: [x]` puts x first; `before: [y]` puts this plugin first. Names that are not
 * installed are ignored (soft ordering). Returns the order; with a cycle, also the plugins of one loop, and then
 * the order leaves out every plugin on or after a loop.
 */
export function computeOrder(defs: ReadonlyMap<string, Decl>): { order: string[]; cycle?: [string, ...string[]] } {
  const out = edges(defs)
  const order = sorted(defs, out)
  if (order.length === defs.size) return { order }
  return withCycle(defs, out, order)
}

/** Successors per plugin: the declared edges between installed plugins. */
function edges(defs: ReadonlyMap<string, Decl>): Map<string, Set<string>> {
  const provider = providers(defs)
  const out = new Map<string, Set<string>>([...defs.keys()].map((n) => [n, new Set<string>()]))
  for (const [name, d] of defs) {
    for (const dep of [...d.deps, ...d.optional]) {
      if (dep.kind === 'plugin') edge(defs, out, dep.id, name)
      else if (dep.kind === 'service') edge(defs, out, provider.get(dep.id), name)
    }
    for (const a of d.after) edge(defs, out, a, name)
    for (const b of d.before) edge(defs, out, name, b)
  }
  return out
}

/** The plugin that declares each service. */
function providers(defs: ReadonlyMap<string, Decl>): Map<string, string> {
  const provider = new Map<string, string>()
  for (const [name, d] of defs) for (const id of d.provides) provider.set(id, name)
  return provider
}

/** One edge, unless it names a plugin that is not installed, or loops on one plugin. */
function edge(defs: ReadonlyMap<string, Decl>, out: Map<string, Set<string>>, from: string | undefined, to: string) {
  if (from && from !== to && defs.has(from) && defs.has(to)) out.get(from)!.add(to)
}

/** Kahn's sort, ties by name: every plugin not on or after a loop. */
function sorted(defs: ReadonlyMap<string, Decl>, out: Map<string, Set<string>>): string[] {
  const indegree = new Map([...defs.keys()].map((n) => [n, 0]))
  for (const tos of out.values()) for (const t of tos) indegree.set(t, indegree.get(t)! + 1)
  const ready = [...indegree].filter(([, d]) => d === 0).map(([n]) => n)
  const order: string[] = []
  while (ready.length) {
    ready.sort()
    const n = ready.shift()!
    order.push(n)
    for (const t of out.get(n)!) {
      indegree.set(t, indegree.get(t)! - 1)
      if (indegree.get(t) === 0) ready.push(t)
    }
  }
  return order
}

/** `order`, and the plugins of one loop among those it left out, the first one repeated at the end. */
function withCycle(
  defs: ReadonlyMap<string, Decl>,
  out: Map<string, Set<string>>,
  order: string[],
): { order: string[]; cycle: [string, ...string[]] } {
  // Walk the leftover graph until a node repeats: that loop is the cycle to name. `order` holds the plugins outside it.
  const left = new Set([...defs.keys()].filter((n) => !order.includes(n)))
  // A dependent of a loop is left over too; drop leftovers with no successor left, so the walk below cannot dead-end.
  for (let pruned = true; pruned;) {
    pruned = false
    for (const x of left)
      if (![...out.get(x)!].some((t) => left.has(t))) {
        left.delete(x)
        pruned = true
      }
  }
  const path: string[] = []
  let n = first([...left].sort())
  while (!path.includes(n)) {
    path.push(n)
    n = first([...out.get(n)!].filter((t) => left.has(t)).sort())
  }
  return { order, cycle: [n, ...path.slice(path.indexOf(n) + 1), n] }
}

/**
 * The first element of a list its caller knows is not empty, and whose elements are never undefined: the cycle walk
 * above, whose pruning leaves every node a successor, and the one status enable() asks for. An empty list is a bug in
 * the kernel.
 */
export function first<T>(xs: readonly T[]): T {
  const [x] = xs
  if (x === undefined) throw new Error('kernel bug: the first element of an empty list')
  return x
}

/** A tap's place before the plugin ranks: 0 pre, 1 normal, 2 post. */
export type Group = 0 | 1 | 2

/** What the per-call sort needs to know about one tap. */
export interface Ordered {
  readonly plugin: string
  readonly group: Group
  readonly rank: number
  readonly depth: number
  readonly before: readonly string[]
  readonly after: readonly string[]
}

const byKey = (a: Ordered, b: Ordered) => a.group - b.group || a.rank - b.rank || a.depth - b.depth
const mustPrecede = (a: Ordered, b: Ordered) =>
  a.plugin !== b.plugin && (a.before.includes(b.plugin) || b.after.includes(a.plugin))

/**
 * Tap order within one call: group (pre/normal/post), then plugin rank, then scope depth (outer
 * first); taps that tie on all three stay in the order they were given in, which is declaration order
 * within a fragment. A named `before`/`after` edge is explicit about two plugins, so it wins over the
 * general pre/post preference: the result is the key order, except that no tap runs before a tap it
 * was declared to follow. Plugin-level edges are acyclic (checked at use()).
 */
export function orderTaps<T extends Ordered>(taps: T[]): T[] {
  const sorted = taps.sort(byKey)
  if (!sorted.some((a) => sorted.some((b) => mustPrecede(b, a) && byKey(b, a) > 0))) return sorted
  const out: T[] = []
  const left = [...sorted]
  while (left.length) {
    const i = left.findIndex((t) => !left.some((u) => u !== t && mustPrecede(u, t)))
    out.push(...left.splice(i, 1))
  }
  return out
}
