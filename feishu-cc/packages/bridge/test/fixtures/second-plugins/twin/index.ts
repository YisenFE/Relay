// The twin of the second plugin root (test/fixtures/twins.ts): shadowed by the first root's, so never loaded.

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { imported, twin } from '../../twins.ts'

imported.add('second')

function createTwin(input: FactoryInput<never>) {
  return twin('second', input)
}

export const plugin: PluginModule<never> = { sections: [], factory: createTwin }
