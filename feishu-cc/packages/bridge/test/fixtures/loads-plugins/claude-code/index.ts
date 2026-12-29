// A stand-in for the `claude-code` plugin in the install tests: it reports the processes the test set, as the real one
// does (src/plugins/claude-code/loads.ts), and nothing else.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { openLoads } from '../../open-loads.ts'

function createStandIn({ report }: FactoryInput<never>) {
  return host.plugin({
    name: 'claude-code',
    version: '1.0.0',
    setup: () => {
      report({ message: 'as the test set', loads: openLoads.now.map((load) => ({ ...load })) })
      return {}
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createStandIn }
