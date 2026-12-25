// A fixture whose setup binds a service without its method: the kernel refuses the binding as it activates the plugin
// (INVALID, kernel spec §4.5), so the plugin ends `failed`; use() is not refused as a batch.

import { provide, service } from '@excitedjs/dreamux-kernel'
import { host, type PluginModule } from '../../../../src/host/contract.ts'

interface Thing {
  run(): void
}

const thing = service<Thing>('unbound/thing', { run: true })

/** Has `run` by its type only: a declared field is not written at run time, so the binding lacks the method. */
class Hollow implements Thing {
  declare run: () => void
}

function createUnbound() {
  return host.plugin({
    name: 'unbound',
    version: '1.0.0',
    provides: [thing],
    setup() {
      const hollow: Thing = new Hollow()
      return { provides: [provide(thing, hollow)] }
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createUnbound }
