// A fixture with a call in flight: each object's setup calls the hook it publishes and taps itself, whose handler waits
// until the fake clock has gone DRAIN_MS further and then writes `drained-<n>` through that object's store handle. An
// upgrade meanwhile leaves the old object's call to finish during the kernel's drain. A write that throws is logged as
// drainer.late-write, a call that fails as drainer.failed.

import { hook } from '@excitedjs/dreamux-kernel'
import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

export const DRAIN_MS = 1000

const slow = hook.parallel('drainer/slow')

function createDrainer({ store, log, clock }: FactoryInput<'takeover'>) {
  let setups = 0
  async function wait(): Promise<void> {
    await new Promise<void>((resolve) => {
      clock.setTimeout(resolve, DRAIN_MS)
    })
    try {
      store.set(`drained-${String(setups)}`, true)
    } catch (error) {
      log.write('error', 'drainer.late-write', { error })
    }
  }
  return host.plugin({
    name: 'drainer',
    version: '1.0.0',
    publishes: [slow],
    taps: (tap) => [tap(slow, wait)],
    setup(ctx) {
      setups = counted(store)
      ctx.call(slow).catch((error: unknown) => {
        log.write('error', 'drainer.failed', { error })
      })
    },
  })
}

export const plugin: PluginModule<'takeover'> = { sections: ['takeover'], factory: createDrainer }
