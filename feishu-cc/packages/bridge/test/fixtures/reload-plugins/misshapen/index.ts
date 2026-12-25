// A fixture whose plugin object has a key the kernel does not know: use() refuses its batch with INVALID, naming it.

import type { PluginModule } from '../../../../src/host/contract.ts'

function createMisshapen() {
  const misspelt = { stup: () => undefined }
  return { name: 'misshapen', version: '1.0.0', ...misspelt }
}

export const plugin: PluginModule<never> = { sections: [], factory: createMisshapen }
