// A fixture whose setup reports `setup <n>` and then throws, the first time and every time while security.allowlist
// holds ALWAYS: a plugin that reports and fails to activate, which the fault boundary's retry a minute later starts or
// not.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

/** The allowlist entry that makes every setup throw. */
export const ALWAYS = 'starter-always-fails'

export const STARTER_FAILS = 'starter fails to start'

function createStarter({ config, store, report }: FactoryInput<'security'>) {
  const always = config.security.allowlist.includes(ALWAYS)
  return host.plugin({
    name: 'starter',
    version: '1.0.0',
    setup() {
      const n = counted(store)
      report({ message: `setup ${String(n)}` })
      if (n === 1 || always) throw new Error(STARTER_FAILS)
    },
  })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createStarter }
