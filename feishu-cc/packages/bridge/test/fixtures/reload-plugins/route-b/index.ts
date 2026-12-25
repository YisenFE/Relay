// A fixture that taps router/seen, and router/route on the key `home` while log.include_content is true and on `away`
// otherwise: a change of `log` gives it a new object that may clash with route-a.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'
import { route, seen } from '../router/index.ts'

function noted(): void {
  // Seen.
}

function answer(): string {
  return 'route-b'
}

function createRouteB({ config, store }: FactoryInput<'log'>) {
  const key = config.log.include_content ? 'home' : 'away'
  return host.plugin({
    name: 'route-b',
    version: '1.0.0',
    optional: [route, seen],
    taps: (tap) => [tap(route, { [key]: answer }), tap(seen, noted)],
    setup() {
      counted(store)
    },
  })
}

export const plugin: PluginModule<'log'> = { sections: ['log'], factory: createRouteB }
