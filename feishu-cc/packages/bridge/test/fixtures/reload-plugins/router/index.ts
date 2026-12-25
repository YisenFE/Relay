// A fixture that publishes a keyed dispatch hook, which route-a and route-b tap: the check after loading counts the
// plugins on each of its keys. It publishes an unkeyed hook too, which both tap, and which is no clash.

import { hook } from '@excitedjs/dreamux-kernel'
import { host, type PluginModule } from '../../../../src/host/contract.ts'

/** The hook route-a and route-b tap, by key. */
export const route = hook.first<[path: string], string>('router/route', { keyed: true })

/** An unkeyed hook route-a and route-b both tap. */
export const seen = hook.notify<[path: string]>('router/seen')

function createRouter() {
  return host.plugin({ name: 'router', version: '1.0.0', publishes: [route, seen] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createRouter }
