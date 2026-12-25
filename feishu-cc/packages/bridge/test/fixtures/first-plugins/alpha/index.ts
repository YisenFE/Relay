// A fixture of the first plugin root of test/roots.test.ts that only counts its setups.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

function createAlpha({ store }: FactoryInput<never>) {
  return host.plugin({
    name: 'alpha',
    version: '1.0.0',
    setup() {
      counted(store)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createAlpha }
