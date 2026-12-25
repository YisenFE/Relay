// A fixture that throws on demand from a timer of its own on the bridge's clock (test/fixtures/faults.ts), so that the
// fault boundary pins the uncaught exception on it.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { type Breaker, breakers } from '../../faults.ts'

/** What breaker throws. */
export const BREAK = 'the status breaker breaks'

function createBreaker({ clock }: FactoryInput<never>) {
  const breaker: Breaker = (ms) => {
    clock.setTimeout(() => {
      throw new Error(BREAK)
    }, ms)
  }
  return host.plugin({
    name: 'breaker',
    version: '1.0.0',
    setup() {
      breakers.set('breaker', breaker)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createBreaker }
