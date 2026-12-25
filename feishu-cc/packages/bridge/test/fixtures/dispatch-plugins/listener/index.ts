// A fixture that hears the host's observation hooks (test/fixtures/listening.ts).

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { listening } from '../../listening.ts'

function createListener(input: FactoryInput<'log'>) {
  return listening('listener', input)
}

export const plugin: PluginModule<'log'> = { sections: ['log'], factory: createListener }
