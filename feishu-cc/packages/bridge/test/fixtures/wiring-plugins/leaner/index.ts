// A second fake agent adapter, for the same agent kind as wiring-plugins/adapter (never on with it), that depends on
// wiring-plugins/prop: while prop is off the kernel keeps it inactive (spec §4.3 "没报上": an adapter inactive for a
// dependency stops). Like the fake adapter it hands the test the core's services and reports `wired.found` in its
// setup().

import {
  type AdapterAnswer,
  type AdapterRequest,
  bindings,
  delivery,
  host,
  inbound,
  type PluginModule,
  sessions,
  sync,
  takeover,
} from '../../../../src/host/contract.ts'
import { WIRED_AGENT, wired } from '../../wired.ts'
import { prop } from '../prop/index.ts'

function answer(request: AdapterRequest): AdapterAnswer {
  return request.op === 'spawn' ? { ticket: `job-${request.name}` } : true
}

function createLeaner() {
  return host.plugin({
    name: 'leaner',
    version: '1.0.0',
    deps: [sessions, bindings, takeover, inbound, delivery, sync, prop],
    setup(ctx) {
      wired.via = {
        sessions: ctx.use(sessions),
        bindings: ctx.use(bindings),
        takeover: ctx.use(takeover),
        inbound: ctx.use(inbound),
        delivery: ctx.use(delivery),
        sync: ctx.use(sync),
      }
      for (const [sessionId, liveness] of wired.found) wired.via.sessions.setLiveness(sessionId, liveness)
    },
    'agent.adapter': { [WIRED_AGENT]: answer },
  })
}

export const plugin: PluginModule<never> = { sections: [], factory: createLeaner }
