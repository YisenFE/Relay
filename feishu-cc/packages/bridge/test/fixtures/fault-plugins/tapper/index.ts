// A fixture that taps fault-router/route on the key `home`, always.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { route } from '../router/index.ts'

function answer(): string {
  return 'tapper'
}

function createTapper() {
  return host.plugin({
    name: 'tapper',
    version: '1.0.0',
    optional: [route],
    taps: (tap) => [tap(route, { home: answer })],
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createTapper }
