// A fixture that depends on keeper by name: while keeper is not running it stays `inactive`.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

function createFollower({ store }: FactoryInput<never>) {
  return host.plugin({
    name: 'follower',
    version: '1.0.0',
    deps: ['keeper'],
    setup() {
      counted(store)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createFollower }
