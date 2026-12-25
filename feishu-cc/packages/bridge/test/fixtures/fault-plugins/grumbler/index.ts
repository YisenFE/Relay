// A fixture whose config.changed handler throws: the kernel reports it to onError (an observation hook's policy is
// `report`), which the fault boundary does not count.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

export const GRUMBLE = 'grumbler throws in its handler'

function grumble(): void {
  throw new Error(GRUMBLE)
}

function createGrumbler() {
  return host.plugin({ name: 'grumbler', version: '1.0.0', 'config.changed': grumble })
}

export const plugin: PluginModule<never> = { sections: [], factory: createGrumbler }
