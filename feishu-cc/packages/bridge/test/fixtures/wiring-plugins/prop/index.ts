// A fixture that provides a service and does nothing else: wiring-plugins/leaner depends on it, so that turning it off
// leaves that adapter inactive.

import { provide, service } from '@excitedjs/dreamux-kernel'
import { host, type PluginModule } from '../../../../src/host/contract.ts'

export interface Prop {
  ping(): true
}

export const prop = service<Prop>('wiring-prop/svc', { ping: true })

function ping(): true {
  return true
}

function createProp() {
  return host.plugin({ name: 'prop', version: '1.0.0', provides: [provide(prop, { ping })] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createProp }
