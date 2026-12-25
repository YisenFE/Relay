// The two fixtures named twin, one in each plugin root of test/roots.test.ts (first-plugins/ and second-plugins/): each
// module adds the name of its root to `imported` as it is imported, each factory adds it to the `built` list of the
// plugin's store as it is called, and each setup() writes it at `running`, so that a test reads whose module was
// imported, whose factory was called and whose object runs.

import { type FactoryInput, host } from '../../src/host/contract.ts'
import { append } from './heard.ts'

/** The roots whose twin module was imported, in this process. */
export const imported = new Set<string>()

/** A twin plugin that says it is from `root`. */
export function twin(root: string, { store }: FactoryInput<never>) {
  append(store, 'built', root)
  return host.plugin({
    name: 'twin',
    version: '1.0.0',
    setup() {
      store.set('running', root)
    },
  })
}
