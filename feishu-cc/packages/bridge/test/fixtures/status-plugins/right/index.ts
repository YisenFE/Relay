// A fixture that taps status-hub/route on the key `home`, as the other of left and right does.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { hubRoute } from '../../status.ts'

function answer(): string {
  return 'right'
}

function createRight() {
  return host.plugin({
    name: 'right',
    version: '1.0.0',
    optional: [hubRoute],
    taps: (tap) => [tap(hubRoute, { home: answer })],
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createRight }
