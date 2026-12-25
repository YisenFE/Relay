// A fixture that publishes a keyed dispatch hook: tapper taps it on the key `home`, and so may failer and breaker.

import { hook } from '@excitedjs/dreamux-kernel'
import { host, type PluginModule } from '../../../../src/host/contract.ts'

/** The hook tapped by key. */
export const route = hook.first<[path: string], string>('fault-router/route', { keyed: true })

function createRouter() {
  return host.plugin({ name: 'router', version: '1.0.0', publishes: [route] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createRouter }
