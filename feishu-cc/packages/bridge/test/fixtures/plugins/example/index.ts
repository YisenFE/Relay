// The example plugin (decision ticket 06): a fixture of the bridge's tests, never in src/plugins/ or the package. It
// reads one section and shows, through its store and its log, what its factory received: the sections it declared,
// its own store (it runs after neighbor, which writes keys of the same name), a log bound to its name, and the clock
// the bridge was started with (a timer on it writes to the store). Each of its setups counts itself.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

/** How long after its setup the example's timer fires, on the clock it was given. */
export const TIMER_MS = 1000

function createExample({ config, store, log, clock }: FactoryInput<'takeover'>) {
  return host.plugin({
    name: 'example',
    version: '1.0.0',
    after: ['neighbor'],
    setup() {
      counted(store)
      store.set('sections', Object.keys(config))
      store.set('default_new', config.takeover.default_new)
      store.set('neighbor-key-seen', store.get('only-neighbor') !== undefined)
      store.set('shared', 'example')
      log.write('info', 'example.started', { detail: { now: clock.now() } })
      const cancel = clock.setTimeout(() => {
        store.set('timer', clock.now())
      }, TIMER_MS)
      return { dispose: cancel }
    },
  })
}

export const plugin: PluginModule<'takeover'> = { sections: ['takeover'], factory: createExample }
