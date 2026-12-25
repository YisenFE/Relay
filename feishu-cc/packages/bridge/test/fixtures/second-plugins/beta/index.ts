// A fixture of the second plugin root of test/roots.test.ts: each setup counts itself, and it throws on demand from a
// timer of its own (test/fixtures/faults.ts), so that the fault boundary has a fault to pin on a plugin of that root.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { breakers } from '../../faults.ts'
import { counted } from '../../setups.ts'

/** What beta throws. */
export const BETA_BREAKS = 'beta breaks'

function createBeta({ store, clock }: FactoryInput<never>) {
  const breaker = (ms: number): void => {
    clock.setTimeout(() => {
      throw new Error(BETA_BREAKS)
    }, ms)
  }
  return host.plugin({
    name: 'beta',
    version: '1.0.0',
    setup() {
      counted(store)
      breakers.set('beta', breaker)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createBeta }
