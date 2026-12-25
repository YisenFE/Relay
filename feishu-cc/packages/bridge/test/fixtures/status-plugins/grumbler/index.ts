// A fixture whose session.forgotten handler throws: the kernel reports it to onError, an observation hook's policy
// being `report`.

import { host, type PluginModule } from '../../../../src/host/contract.ts'

export const GRUMBLE = 'the status grumbler throws in its handler'

function grumble(): void {
  throw new Error(GRUMBLE)
}

function createGrumbler() {
  return host.plugin({ name: 'grumbler', version: '1.0.0', 'session.forgotten': grumble })
}

export const plugin: PluginModule<never> = { sections: [], factory: createGrumbler }
