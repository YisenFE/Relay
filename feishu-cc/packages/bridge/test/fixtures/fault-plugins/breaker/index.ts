// A fixture that throws on demand from a timer of its own (test/fixtures/faults.ts), and reads `takeover`, so that a
// change of it gives the plugin a new object. While takeover.default_new is true its object taps fault-router/route on
// the key `home`, which tapper taps too. Each setup counts itself, and so does each fault asked for, in `breaks`, through
// the object's store handle. Its dispose() takes a while, so that the kernel settles a disable some time after it.

import { KernelError } from '@excitedjs/dreamux-kernel'
import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { type Breaker, breakers } from '../../faults.ts'
import { counted } from '../../setups.ts'
import { route } from '../router/index.ts'

/** What breaker throws when no kernel code is asked for. */
export const BREAK = 'breaker breaks'

/** How long, in real milliseconds, each object's dispose() takes: the kernel settles a disable that much later. */
export const DISPOSE_MS = 20

function answer(): string {
  return 'breaker'
}

async function disposed(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, DISPOSE_MS))
}

function createBreaker({ config, store, clock }: FactoryInput<'takeover'>) {
  const taps = config.takeover.default_new
  const breaker: Breaker = (ms, code) => {
    const breaks = store.get('breaks')
    store.set('breaks', typeof breaks === 'number' ? breaks + 1 : 1)
    clock.setTimeout(() => {
      throw code === undefined ? new Error(BREAK) : new KernelError(code, `breaker throws ${code}`, { phase: 'call' })
    }, ms)
  }
  return host.plugin({
    name: 'breaker',
    version: '1.0.0',
    optional: [route],
    taps: (tap) => (taps ? [tap(route, { home: answer })] : []),
    setup() {
      counted(store)
      breakers.set('breaker', breaker)
      return { dispose: disposed }
    },
  })
}

export const plugin: PluginModule<'takeover'> = { sections: ['takeover'], factory: createBreaker }
