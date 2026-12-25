// A fixture that taps hub/route on the key `home`, as tap-a does.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { route } from '../hub/index.ts'

function answer(): string {
  return 'tap-b'
}

function createTapB() {
  return host.plugin({
    name: 'tap-b',
    version: '1.0.0',
    optional: [route],
    taps: (tap) => [tap(route, { home: answer })],
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createTapB }
