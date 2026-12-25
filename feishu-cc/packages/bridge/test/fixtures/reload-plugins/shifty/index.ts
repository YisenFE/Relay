// A fixture whose object provides the service `shared/thing` only while claude.config_dirs holds PROVIDE: once its
// kernel record is older than holder's, a new object that provides it clashes with holder, and the kernel names
// holder, which is not in the batch.

import { provide, service } from '@excitedjs/dreamux-kernel'
import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'

export const PROVIDE = 'shifty-provides'

interface Thing {
  run(): void
}

/** The service shifty and holder both provide. */
export const thing = service<Thing>('shared/thing', { run: true })

function run(): void {
  // Nothing to do.
}

function createShifty({ config }: FactoryInput<'claude'>) {
  const provides = config.claude.config_dirs.includes(PROVIDE) ? [provide(thing, { run })] : []
  return host.plugin({ name: 'shifty', version: '1.0.0', provides })
}

export const plugin: PluginModule<'claude'> = { sections: ['claude'], factory: createShifty }
