// A fixture whose first setup throws, and every setup while security.allowlist holds ALWAYS: a plugin that fails to
// activate, which a retry a minute later starts or not. Once its setup runs through, it taps fault-router/route on the
// key `home`, which tapper taps too. Each setup counts itself before it throws.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'
import { route } from '../router/index.ts'

/** The allowlist entry that makes every setup throw. */
export const ALWAYS = 'failer-always-fails'

export const FAILS = 'failer fails to start'

function answer(): string {
  return 'failer'
}

function createFailer({ config, store }: FactoryInput<'security'>) {
  const always = config.security.allowlist.includes(ALWAYS)
  return host.plugin({
    name: 'failer',
    version: '1.0.0',
    optional: [route],
    taps: (tap) => [tap(route, { home: answer })],
    setup() {
      if (counted(store) === 1 || always) throw new Error(FAILS)
    },
  })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createFailer }
