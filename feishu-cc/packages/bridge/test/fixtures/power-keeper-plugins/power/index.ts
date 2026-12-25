// The `power` plugin as the tests install it: the plugin's own constructor (src/plugins/power/plugin.ts) on the fake
// ports of test/fixtures/machine-power.ts, so that no test starts `caffeinate` or `pmset`. In a plugin root of its own.

import type { FactoryInput, PluginModule } from '../../../../src/host/contract.ts'
import { createPower } from '../../../../src/plugins/power/plugin.ts'
import { machinePower } from '../../machine-power.ts'

function createFixture(input: FactoryInput<'power'>) {
  return createPower(input, {
    keepAwake: (gone) => machinePower.keepAwake(gone),
    powerSource: () => machinePower.powerSource(),
  })
}

export const plugin: PluginModule<'power'> = { sections: ['power'], factory: createFixture }
