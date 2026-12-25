// A fixture that publishes a keyed dispatch hook, which tap-a and tap-b tap on one key (a clash the check after loading
// finds), and an observation hook of its own, which only it may call: the host's dispatch queue refuses it, and the
// kernel refuses the host a call of it (NOT_OWNER).

import { hook } from '@excitedjs/dreamux-kernel'
import { host, type PluginModule } from '../../../../src/host/contract.ts'

/** The hook tap-a and tap-b tap, by key. */
export const route = hook.first<[path: string], string>('hub/route', { keyed: true })

/** An observation hook hub publishes, with the arguments of the host's session.forgotten. */
export const seen = hook.parallel<[session: string]>('hub/seen')

function createHub() {
  return host.plugin({ name: 'hub', version: '1.0.0', publishes: [route, seen] })
}

export const plugin: PluginModule<never> = { sections: [], factory: createHub }
