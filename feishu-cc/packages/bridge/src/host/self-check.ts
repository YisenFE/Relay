// The check after loading (spec §5.2, the table's "加载后自查" row): no two plugins may tap one key of a keyed hook. The
// kernel takes duplicate keys (the first handler that answers wins) and lists each key once in keys() and in
// explain().hooks[].keys, so the host counts the distinct plugins on each (hook, key) of explain().taps itself.

import type { Explain } from '@excitedjs/dreamux-kernel'

/** Two plugins or more on one key of one keyed hook. */
export interface Clash {
  readonly hook: string
  readonly key: string
  /** Sorted, each once. */
  readonly plugins: readonly string[]
}

/** Every key of a keyed hook that more than one plugin taps, in the order explain() lists the taps. */
export function clashes(taps: Explain['taps']): Clash[] {
  const found = new Map<string, { hook: string; key: string; plugins: Set<string> }>()
  for (const { hook, key, plugin } of taps) {
    if (key === undefined) continue
    const id = JSON.stringify([hook, key])
    const entry = found.get(id) ?? { hook, key, plugins: new Set<string>() }
    entry.plugins.add(plugin)
    found.set(id, entry)
  }
  return [...found.values()]
    .filter((entry) => entry.plugins.size > 1)
    .map(({ hook, key, plugins }) => ({ hook, key, plugins: [...plugins].toSorted() }))
}

/**
 * Which plugins of `clash` to disable after one lifecycle operation: those that were not running before it; when all
 * were (a duplicate an upgrade brought), those it upgraded. At the start nothing but `core` was running, so all of
 * them.
 */
export function losers(clash: Clash, before: ReadonlySet<string>, upgraded: readonly string[]): string[] {
  const fresh = clash.plugins.filter((plugin) => !before.has(plugin))
  return fresh.length > 0 ? fresh : clash.plugins.filter((plugin) => upgraded.includes(plugin))
}
