// A fixture that reports when the test tells it to, through the port its object got (test/fixtures/reports.ts), and
// never in its setup. Each setup counts itself (the n-th object) and keeps the cacheDir it got in the `cacheDirs` list
// of its store; each object reports `late <n>` from a timer on the fake clock, LATE_MS times n after its setup, which is
// never cancelled, and `dispose <n>` from its dispose(). It throws on demand from a timer of its own
// (test/fixtures/faults.ts), so that the fault boundary pauses it, and reads `takeover`, so that a change of it gives
// the plugin a new object.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { breakers } from '../../faults.ts'
import { append } from '../../heard.ts'
import { tellers } from '../../reports.ts'
import { counted } from '../../setups.ts'

/** The n-th object reports `late <n>` n times this long after its setup, on the clock the bridge was given. */
export const LATE_MS = 600_000

/** What teller throws. */
export const TELLER_BREAKS = 'teller breaks'

function createTeller({ store, clock, report, cacheDir }: FactoryInput<'takeover'>) {
  const breaker = (ms: number): void => {
    clock.setTimeout(() => {
      throw new Error(TELLER_BREAKS)
    }, ms)
  }
  return host.plugin({
    name: 'teller',
    version: '1.0.0',
    setup() {
      const n = counted(store)
      append(store, 'cacheDirs', cacheDir)
      tellers.set(n, report)
      breakers.set('teller', breaker)
      clock.setTimeout(() => {
        report({ message: `late ${String(n)}` })
      }, LATE_MS * n)
      return {
        dispose() {
          report({ message: `dispose ${String(n)}` })
        },
      }
    },
  })
}

export const plugin: PluginModule<'takeover'> = { sections: ['takeover'], factory: createTeller }
