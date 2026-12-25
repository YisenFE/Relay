// What the fixture plugins share: each setup() counts itself in the plugin's store, so a test sees how many objects of
// a plugin were activated: a reload that gives it a new object adds one, and one that leaves it alone adds none.

import type { Store } from '../../src/host/contract.ts'

/** Adds one to the `setups` key of `store` and returns the new count. */
export function counted(store: Store): number {
  const before = store.get('setups')
  const now = typeof before === 'number' ? before + 1 : 1
  store.set('setups', now)
  return now
}
