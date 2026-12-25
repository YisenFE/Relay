// A fixture each of whose objects leaves two timers on the bridge's clock that are never cancelled: READ_MS after its
// setup one reads the store through the object's own handle, WRITE_MS after it the other writes `late-<n>` (the n-th
// object's). It reads `takeover`, so that a change of it gives the plugin a new object: the timers of the object it
// replaced then run against a handle the host switched off (spec §5.2 "工厂收到的东西"), and what they throw comes out of
// FakeClock.advance with its real stack, for the test to hand to the fault boundary.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

/** How long after each setup its timer reads the store. */
export const READ_MS = 600_000

/** How long after each setup its timer writes the store: after the read, both less than an hour. */
export const WRITE_MS = 1_200_000

function createLingerer({ store, clock }: FactoryInput<'takeover'>) {
  return host.plugin({
    name: 'lingerer',
    version: '1.0.0',
    setup() {
      const setups = counted(store)
      clock.setTimeout(() => {
        store.get('setups')
      }, READ_MS)
      clock.setTimeout(() => {
        store.set(`late-${String(setups)}`, clock.now())
      }, WRITE_MS)
    },
  })
}

export const plugin: PluginModule<'takeover'> = { sections: ['takeover'], factory: createLingerer }
