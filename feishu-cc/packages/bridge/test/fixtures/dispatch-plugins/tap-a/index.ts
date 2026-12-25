// A fixture that taps hub/route on the key `home`, as tap-b does.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { route } from '../hub/index.ts'

function answer(): string {
  return 'tap-a'
}

function createTapA() {
  return host.plugin({
    name: 'tap-a',
    version: '1.0.0',
    optional: [route],
    taps: (tap) => [tap(route, { home: answer })],
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createTapA }
