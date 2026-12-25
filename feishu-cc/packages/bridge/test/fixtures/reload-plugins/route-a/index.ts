// A fixture that taps router/route on the key `home`, always, and router/seen.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { route, seen } from '../router/index.ts'

function noted(): void {
  // Seen.
}

function answer(): string {
  return 'route-a'
}

function createRouteA() {
  return host.plugin({
    name: 'route-a',
    version: '1.0.0',
    optional: [route, seen],
    taps: (tap) => [tap(route, { home: answer }), tap(seen, noted)],
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createRouteA }
