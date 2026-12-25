// A fixture that reads `security` (test/config-update.test.ts): each of its setups counts itself and writes the
// allowlist its object was built with, so a test sees when a reload gave it a new object, and for which configuration.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

function createReader({ config, store }: FactoryInput<'security'>) {
  return host.plugin({
    name: 'reader',
    version: '1.0.0',
    setup() {
      counted(store)
      store.set('allowlist', config.security.allowlist)
    },
  })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createReader }
