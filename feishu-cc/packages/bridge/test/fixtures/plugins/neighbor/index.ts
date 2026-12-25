// A fixture that writes only its own store, under a key the example plugin writes too and one it does not, and reads
// no section: a change of the configuration leaves it alone. Each of its setups counts itself.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

function createNeighbor({ store }: FactoryInput<never>) {
  return host.plugin({
    name: 'neighbor',
    version: '1.0.0',
    setup() {
      counted(store)
      store.set('shared', 'neighbor')
      store.set('only-neighbor', true)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createNeighbor }
