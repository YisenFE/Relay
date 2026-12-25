// A fake agent adapter: it taps `agent.adapter` for STATUS_AGENT, answering every request handled, and hands the test
// the core's services it reaches through the kernel (test/fixtures/status.ts).

import { bindings, host, inbound, type PluginModule, sessions, takeover } from '../../../../src/host/contract.ts'
import { reached, STATUS_AGENT } from '../../status.ts'

function answer(): true {
  return true
}

function createAgent() {
  return host.plugin({
    name: 'agent',
    version: '1.0.0',
    deps: [sessions, bindings, takeover, inbound],
    setup(ctx) {
      reached.via = {
        sessions: ctx.use(sessions),
        bindings: ctx.use(bindings),
        takeover: ctx.use(takeover),
        inbound: ctx.use(inbound),
      }
    },
    'agent.adapter': { [STATUS_AGENT]: answer },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createAgent }
