// A second listener (test/fixtures/listening.ts), turned on while the bridge runs: it hears none of the host notices
// sent before it was installed.

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { listening } from '../../listening.ts'

function createLatecomer(input: FactoryInput<'log'>) {
  return listening('latecomer', input)
}

export const plugin: PluginModule<'log'> = { sections: ['log'], factory: createLatecomer }
