// A fixture whose plugin object has a key the kernel does not know: use() refuses the batch with INVALID, naming it.

import type { PluginModule } from '../../../../src/host/contract.ts'

function createMalformed() {
  const misspelt = { comand: {} }
  return { name: 'malformed', version: '1.0.0', ...misspelt }
}

export const plugin: PluginModule<never> = { sections: [], factory: createMalformed }
