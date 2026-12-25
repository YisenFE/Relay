// A fixture whose plugin is not named as its directory: the loader does not install it.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

function createMisnamed() {
  return host.plugin({ name: 'other-name', version: '1.0.0' })
}

export const plugin: PluginModule<never> = { sections: [], factory: createMisnamed }
