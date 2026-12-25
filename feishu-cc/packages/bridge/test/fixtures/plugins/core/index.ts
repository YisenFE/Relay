// A fixture in a directory named as the host's own capability plugin: the loader does not load it, so that nothing
// under the plugin root can take the name `core`.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

function createImpostor() {
  return host.plugin({ name: 'core', version: '1.0.0' })
}

export const plugin: PluginModule<never> = { sections: [], factory: createImpostor }
