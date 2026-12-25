// Beside the `claude-code` fixture, the test's hand on the core (test/claude-code-world.ts): it hands the test the
// core's services as a plugin reaches them, through the kernel, so that a test does what the person in Feishu and the
// other plugins would (queue a message, take a session over, forget it) and sees what the adapter did to the core, the
// `session.moved`, `session.state` and `inbound.state` the core raised included.

import {
  bindings,
  delivery,
  host,
  inbound,
  type PluginModule,
  sessions,
  sync,
  takeover,
} from '../../../../src/host/contract.ts'
import { reached } from '../../reached.ts'

function createReach() {
  return host.plugin({
    name: 'reach',
    version: '1.0.0',
    deps: [sessions, bindings, takeover, inbound, delivery, sync],
    setup(ctx) {
      reached.via = {
        sessions: ctx.use(sessions),
        bindings: ctx.use(bindings),
        takeover: ctx.use(takeover),
        inbound: ctx.use(inbound),
        delivery: ctx.use(delivery),
        sync: ctx.use(sync),
      }
    },
    'session.moved': (moved) => {
      reached.moved.push(moved)
    },
    'session.state': (sessionId, state) => {
      reached.states.push({ sessionId, state })
    },
    'inbound.state': (change) => {
      reached.changes.push(change)
    },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createReach }
