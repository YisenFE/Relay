// A fixture that orders itself both before and after bystander: turned on while bystander runs, the batch it is in
// makes an ordering cycle, which the kernel names by bystander (the first of the cycle by name), a plugin outside the
// batch.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

function createLooper() {
  return host.plugin({ name: 'looper', version: '1.0.0', before: ['bystander'], after: ['bystander'] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createLooper }
