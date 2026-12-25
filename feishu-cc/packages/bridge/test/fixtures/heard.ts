// What the dispatch fixtures share: each keeps what it heard as a list of strings in its store (the JSON of the hook's
// id and arguments), so a test reads which events reached which plugin, in order; and a probe a test fills in to see
// inside a setup() and a handler (test/dispatch.test.ts).

import type { Store } from '../../src/host/contract.ts'

/** Appends `entry` to the list at `key` of `store`. */
export function append(store: Store, key: string, entry: string): void {
  const before = store.get(key)
  const list = Array.isArray(before) ? before.filter((item) => typeof item === 'string') : []
  store.set(key, [...list, entry])
}

/** The list at `key` of `store`'s rows as a test reads them: each entry parsed. */
export function heard(rows: ReadonlyMap<string, unknown>, key = 'heard'): unknown[] {
  const list = rows.get(key)
  return Array.isArray(list) ? list.map((entry) => parsed(String(entry))) : []
}

function parsed(text: string): unknown {
  return JSON.parse(text)
}

/**
 * What a test hooks into: `setup` runs inside the prober's setup(), while its use() is still running; `heard` runs
 * inside the listener's handlers, with the id of the hook it heard. Both are cleared by the test that sets them.
 */
export const probe: { setup?: (() => void) | undefined; heard?: ((hook: string) => void) | undefined } = {}
