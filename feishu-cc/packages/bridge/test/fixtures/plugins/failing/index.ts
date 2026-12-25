// A fixture whose setup throws: it ends `failed`, and only the plugins that depend on it wait.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

export const SETUP_ERROR = 'setup fails on purpose'

function createFailing() {
  return host.plugin({
    name: 'failing',
    version: '1.0.0',
    setup() {
      throw new Error(SETUP_ERROR)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createFailing }
