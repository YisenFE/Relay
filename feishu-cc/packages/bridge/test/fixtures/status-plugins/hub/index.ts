// A fixture that publishes a keyed dispatch hook, which left and right both tap on the key `home`.

import { host, type PluginModule } from '../../../../src/host/contract.ts'
import { hubRoute } from '../../status.ts'

function createHub() {
  return host.plugin({ name: 'hub', version: '1.0.0', publishes: [hubRoute] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createHub }
