// A fixture whose setup throws while security.allowlist holds FAIL, and whose factory throws while it holds
// FACTORY_FAIL: an upgrade to such a configuration fails, and a first activation with FAIL fails. It is ordered after keeper, so that in an upgrade of both keeper's new object is
// built first and then rolled back with flaky's.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'

/** The allowlist entry that makes the setup throw. */
export const FAIL = 'flaky-setup-fails'

export const FLAKY_ERROR = 'flaky fails as its configuration says'

/** The allowlist entry that makes the factory throw. */
export const FACTORY_FAIL = 'flaky-factory-fails'

export const FACTORY_ERROR = "flaky's factory fails as its configuration says"

function createFlaky({ config, store }: FactoryInput<'security'>) {
  if (config.security.allowlist.includes(FACTORY_FAIL)) throw new Error(FACTORY_ERROR)
  return host.plugin({
    name: 'flaky',
    version: '1.0.0',
    after: ['keeper'],
    setup() {
      if (config.security.allowlist.includes(FAIL)) throw new Error(FLAKY_ERROR)
      counted(store)
    },
  })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createFlaky }
