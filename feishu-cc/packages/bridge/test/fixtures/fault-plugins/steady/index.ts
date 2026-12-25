// A fixture that only counts its setups: the plugin left running while another one faults.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

function createSteady({ store }: FactoryInput<never>) {
  return host.plugin({
    name: 'steady',
    version: '1.0.0',
    setup() {
      counted(store)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createSteady }
