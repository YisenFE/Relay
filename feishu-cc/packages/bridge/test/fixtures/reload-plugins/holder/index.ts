// A fixture that provides the service shifty provides too while its configuration says so.

import { provide } from '@excitedjs/dreamux-kernel'
import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { thing } from '../shifty/index.ts'

function run(): void {
  // Nothing to do.
}

function createHolder() {
  return host.plugin({ name: 'holder', version: '1.0.0', provides: [provide(thing, { run })] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createHolder }
