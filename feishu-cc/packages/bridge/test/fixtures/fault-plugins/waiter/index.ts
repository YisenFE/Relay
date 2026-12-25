// A fixture that depends on callee's service and whose first setup throws: while callee is off it waits, inactive; once
// callee starts, the kernel activates it along with callee, outside the batch the driver gave it, and it fails.

import { type FactoryInput, host, type PluginModule } from '../../../../src/host/contract.ts'
import { counted } from '../../setups.ts'
import { callee } from '../callee/index.ts'

export const WAITS = 'waiter fails the first time'

function createWaiter({ store }: FactoryInput<never>) {
  return host.plugin({
    name: 'waiter',
    version: '1.0.0',
    deps: [callee],
    setup() {
      if (counted(store) === 1) throw new Error(WAITS)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createWaiter }
