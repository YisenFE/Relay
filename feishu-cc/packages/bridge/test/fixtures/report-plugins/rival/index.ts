// A fixture that taps menu.click on the key `herald`, as herald does: with both on, the check after loading disables
// them.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

function answer(): string {
  return 'rival'
}

function createRival() {
  return host.plugin({ name: 'rival', version: '1.0.0', 'menu.click': { herald: answer } })
}

export const plugin: PluginModule<never> = { sections: [], factory: createRival }
