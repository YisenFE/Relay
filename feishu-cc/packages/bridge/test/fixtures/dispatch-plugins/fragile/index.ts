// A fixture whose factory throws while security.allowlist holds BREAK: once it runs, a reload to such a configuration
// fails in its step 1 and is not in effect.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'

export const BREAK = 'fragile-breaks'

function createFragile({ config }: FactoryInput<'security'>) {
  if (config.security.allowlist.includes(BREAK)) throw new Error('fragile breaks as its configuration says')
  return host.plugin({ name: 'fragile', version: '1.0.0' })
}

export const plugin: PluginModule<'security'> = { sections: ['security'], factory: createFragile }
