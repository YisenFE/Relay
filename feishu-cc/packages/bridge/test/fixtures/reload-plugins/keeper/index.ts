// A fixture that reads `takeover` and keeps what each of its objects got: the value of takeover.default_new, the value
// the object before it wrote (read through the new store handle), and a timer on the fake clock that writes to the
// store and is never cancelled, so that an object replaced or disabled meanwhile writes through its old handle. The
// n-th object's timer runs n times LATE_MS after its setup, so that each one's can be let run alone. Its dispose()
// writes `disposed-<n>`.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

/** The n-th object's timer writes `late-<n>` n times this long after its setup, on the clock the bridge was given. */
export const LATE_MS = 3_600_000

function createKeeper({ config, store, clock }: FactoryInput<'takeover'>) {
  return host.plugin({
    name: 'keeper',
    version: '1.0.0',
    setup() {
      const setups = counted(store)
      const previous = store.get('default_new')
      store.set('previous', typeof previous === 'boolean' ? previous : null)
      store.set('default_new', config.takeover.default_new)
      clock.setTimeout(() => {
        store.set(`late-${String(setups)}`, clock.now())
      }, LATE_MS * setups)
      return {
        dispose() {
          store.set(`disposed-${String(setups)}`, true)
        },
      }
    },
  })
}

export const plugin: PluginModule<'takeover'> = { sections: ['takeover'], factory: createKeeper }
