// A fixture that reads `security` and whose factory throws while security.allowlist holds PICKY: a configuration that
// does so validates, but the reload that would put it into effect fails, and it is not in effect.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'

/** The allowlist entry that makes the factory throw. */
export const PICKY = 'picky-refuses'

export const PICKY_ERROR = "picky's factory refuses the configuration"

function createPicky({ config }: FactoryInput<'security'>) {
  if (config.security.allowlist.includes(PICKY)) throw new Error(PICKY_ERROR)
  return host.plugin({ name: 'picky', version: '1.0.0' })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createPicky }
