// The twin of the first plugin root (test/fixtures/twins.ts): the one loaded, as its root comes first.

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { imported, twin } from '../../twins.ts'

imported.add('first')

function createTwin(input: FactoryInput<never>) {
  return twin('first', input)
}

export const plugin: PluginModule<never> = { sections: [], factory: createTwin }
