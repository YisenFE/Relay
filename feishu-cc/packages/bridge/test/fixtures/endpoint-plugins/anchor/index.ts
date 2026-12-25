// A fixture beside the endpointer that taps nothing (test/endpoint.test.ts): turning it off retires no handler of the
// session endpoints, so it releases nothing.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

function createAnchor() {
  return host.plugin({ name: 'anchor', version: '1.0.0' })
}

export const plugin: PluginModule<never> = { sections: [], factory: createAnchor }
