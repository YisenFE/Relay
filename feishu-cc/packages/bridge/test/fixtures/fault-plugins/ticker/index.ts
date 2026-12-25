// A fixture whose every setup() starts a timer that throws TICK_MS later: a fault from a timer a setup() started. Each
// setup counts itself.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

/** How long after each setup its timer throws: less than an hour less the minute of the retry. */
export const TICK_MS = 600_000

export const TICK = 'ticker breaks'

function createTicker({ store, clock }: FactoryInput<never>) {
  return host.plugin({
    name: 'ticker',
    version: '1.0.0',
    setup() {
      counted(store)
      clock.setTimeout(() => {
        throw new Error(TICK)
      }, TICK_MS)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createTicker }
