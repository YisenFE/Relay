// A fake agent adapter (test/fixtures/wired.ts): it taps `agent.adapter` for WIRED_AGENT, answering every request about
// a session handled (a resume: started) and a start with the launch ticket `job-<name>`, which it records in
// `wired.launches`, and a transcript read back or a slash command classified as `wired` says when a test sets that; and it hands the test the core's services it reaches through the kernel. In its setup() it reports
// the liveness of each session `wired.found` names, as an adapter that checks its members when it starts does (protocol
// rule 17). It reads `claude`, as an agent adapter does for its config dirs, so that a change there upgrades it to a
// new generation. It records what the factory's `installed()` gives in `wired.installed`, as the `claude-code` adapter
// reads it for the config dirs it scans; and it throws on demand from a timer of its own (test/fixtures/faults.ts), so
// that the fault boundary pins the fault on it. A test may have it answer otherwise (`wired.answer`).

import {
  type AdapterAnswer,
  type AdapterRequest,
  bindings,
  delivery,
  type FactoryInput,
  host,
  inbound,
  type PluginModule,
  sessions,
  sync,
  takeover,
} from '../../../../src/host/contract.ts'
import { type Breaker, breakers } from '../../faults.ts'
import { WIRED_AGENT, wired } from '../../wired.ts'

/** What the fake adapter throws when a test asks it to. */
export const ADAPTER_BREAKS = 'the fake adapter breaks'

function answer(request: AdapterRequest): AdapterAnswer {
  const given = wired.answer(request)
  if (given !== undefined) return given
  if (request.op === 'history' && wired.history !== undefined) return { history: wired.history }
  if (request.op === 'classify' && wired.moves !== undefined) return { movesSession: wired.moves }
  if (request.op !== 'spawn') return true
  wired.launches.push(request)
  return { ticket: `job-${request.name}` }
}

function createAdapter({ clock, installed }: FactoryInput<'claude'>) {
  const breaker: Breaker = (ms) => {
    clock.setTimeout(() => {
      throw new Error(ADAPTER_BREAKS)
    }, ms)
  }
  return host.plugin({
    name: 'adapter',
    version: '1.0.0',
    deps: [sessions, bindings, takeover, inbound, delivery, sync],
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
      wired.installed.set('adapter', { atSetup: installed(), now: installed })
      breakers.set('adapter', breaker)
    },
    'agent.adapter': { [WIRED_AGENT]: answer },
  })
}

export const plugin: PluginModule<'claude'> = { sections: ['claude'], factory: createAdapter }
