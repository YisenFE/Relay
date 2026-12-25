// A fixture whose factory throws: the loader does not install it.

import type { AnyPlugin } from '@excitedjs/dreamux-kernel'
import type { PluginModule } from '../../../../src/host/contract.ts'

function createBroken(): AnyPlugin {
  throw new Error('the factory fails on purpose')
}

export const plugin: PluginModule<never> = { sections: [], factory: createBroken }
