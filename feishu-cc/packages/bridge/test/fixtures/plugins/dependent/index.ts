// A fixture that depends on the failing one by name, so it stays `inactive` while that one is not running.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

function createDependent() {
  return host.plugin({ name: 'dependent', version: '1.0.0', deps: ['failing'] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createDependent }
