// A fixture that reads `log` only: a change of `takeover` leaves it alone.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

function createBystander({ config, store }: FactoryInput<'log'>) {
  return host.plugin({
    name: 'bystander',
    version: '1.0.0',
    setup() {
      counted(store)
      store.set('include_content', config.log.include_content)
    },
  })
}

export const plugin: PluginModule<'log'> = { sections: ['log'], factory: createBystander }
