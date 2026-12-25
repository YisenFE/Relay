// A fixture of the first plugin root of test/roots.test.ts that hears the host's observation hooks, host.notice among
// them (test/fixtures/listening.ts).

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { listening } from '../../listening.ts'

function createListener(input: FactoryInput<'log'>) {
  return listening('listener', input)
}

export const plugin: PluginModule<'log'> = { sections: ['log'], factory: createListener }
