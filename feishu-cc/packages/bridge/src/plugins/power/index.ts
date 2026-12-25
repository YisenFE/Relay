// The `power` plugin as the loader finds it (spec §5.6, §13.6): made by plugin.ts on the real commands (commands.ts),
// `caffeinate` and `pmset`. It reads the `power` section.

import type { FactoryInput, PluginModule } from '../../host/contract.ts'
import { keepAwake, powerSource } from './commands.ts'
import { createPower } from './plugin.ts'

/** The `power` plugin on its real ports. */
function powerPlugin(input: FactoryInput<'power'>) {
  return createPower(input, { keepAwake, powerSource })
}

export const plugin: PluginModule<'power'> = { sections: ['power'], factory: powerPlugin }
