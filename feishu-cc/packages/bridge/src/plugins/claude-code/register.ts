// POST /sessions, a registration (protocol rules 1, 2, 10, 16 and 17; spec §7.2 "谁持有会话"): this instance's process is
// on the session. A process the bridge cannot read, or finds none for, makes no member: `unverified`, and the mod tries
// again with its backoff (rule 17). An instance that is not its process's newest is `replaced`, its use adopted for its
// process's member (rule 16). Any other makes its process a member of the session, or updates the member, the instance
// it replaced lost to the core (what that confirmed and never reported is unknown, rule 16), and is answered `holder`
// or `standby` as the members decide (rule 1). All of it is one transaction of the core's with the session's
// registration (`sessions.upsert`), its liveness (attached: the member that just registered is eligible) and the
// members' store, and the answer goes once that committed (spec §7.2 "事务"). Then what the instance confirmed and has
// not reported is reconciled with its `unfinished` (rule 7): of the newest instance, everything; of a replaced one,
// only the results (ticket 26). A process that was a member of another session has moved (rule 10): the core is told
// so (`sessions.moved`), with every instance the process used there, after the session's registration and liveness and
// before the instance it replaced is lost (spec §4.4 "屏障落定", ticket 33). A holder's registration gives the
// session its activity and turn (events.ts). A background session's launch ticket and name come from its job (ticket 30).

import { type Registration, registration, type RegistrationResponse } from '@feishu-cc/mod/protocol'
import {
  delivery,
  type EndpointRequest,
  type Registration as CoreRegistration,
  sessions,
  takeover,
} from '../../host/contract.ts'
import { unfinishedOf } from './commands.ts'
import { AGENT, type Generation } from './generation.ts'
import type { Members } from './members.ts'
import { openedIn } from './opened.ts'
import type { ReadJob } from './plugin.ts'

/** Handles a registration; the answer, once its transaction committed. */
export function register(generation: Generation, request: EndpointRequest): RegistrationResponse {
  const read = registration(request.body, '')
  return generation.change((members) => registered(generation, members, read))
}

/** What was `reported` taken into the members and the core, inside the transaction. */
function registered(generation: Generation, members: Members, reported: Registration): RegistrationResponse {
  const { ctx, ports } = generation.parts
  const cwd = openedIn(reported, ctx.use(sessions).all())
  const read: Registration = { ...reported, cwd }
  if (typeof ports.startOf(read.pid) !== 'string') return { kind: 'unverified' }
  const arrival = members.arrive(read)
  if (!arrival.counts) {
    members.credit(read)
    reportFinished(generation, read)
    generation.aborts.reconcile(read.instanceId, read.unfinished)
    return { kind: 'replaced' }
  }
  ctx.use(sessions).upsert(coreRegistration(read, ports.readJob))
  const joined = members.join(read)
  generation.events.registered(read, joined.holds)
  generation.keepLaunch(read.sessionId, { configDirEnv: read.configDirEnv, cwd: read.cwd })
  ctx.use(sessions).setLiveness(read.sessionId, 'attached')
  // A move before the replaced instance is lost: lost first, a barrier it confirmed would be unknown and not land
  // (spec §4.4 "屏障落定").
  if (joined.moved !== undefined) {
    const { from, instances } = joined.moved
    ctx.use(sessions).moved({ from, to: read.sessionId, instances })
  }
  if (arrival.retired !== undefined) {
    generation.lost(arrival.retired)
  }
  ctx.use(delivery).reconcile(read.instanceId, unfinishedOf(read.unfinished))
  generation.aborts.reconcile(read.instanceId, read.unfinished)
  generation.polls.registered(read.instanceId)
  const taken = ctx.use(takeover).get(read.sessionId)?.enabled === true
  if (joined.holds) return { kind: 'holder', takeover: taken, usedAt: joined.usedAt }
  if (joined.holderPid === undefined) return { kind: 'standby', usedAt: joined.usedAt }
  return { kind: 'standby', usedAt: joined.usedAt, holderPid: joined.holderPid, takeover: taken }
}

/** Of a replaced instance's `unfinished`, the results alone are taken, each as a `done` would be (rule 7). */
function reportFinished(generation: Generation, read: Registration): void {
  for (const item of unfinishedOf(read.unfinished)) {
    if (item.result !== undefined) generation.parts.ctx.use(delivery).report(item.id, item.result)
  }
}

/**
 * The session as the core registers it. A background session carries its job's short id as its launch ticket, and the
 * name its job's state.json gives as its name, by which the core also recognises a session it started (spec §7.8
 * "对上号"); a terminal's has neither. Its capabilities are left empty: the flags' values are not settled yet (spec
 * §6.2).
 */
function coreRegistration(read: Registration, readJob: ReadJob): CoreRegistration {
  const { launch } = read
  const job = launch.kind === 'background' ? readJob(read.configDir, launch.jobId) : undefined
  const name = job?.['name']
  return {
    sessionId: read.sessionId,
    agent: AGENT,
    configDir: read.configDir,
    cwd: read.cwd,
    transcriptPath: read.transcriptPath,
    kind: launch.kind === 'background' ? 'bg' : 'terminal',
    name: typeof name === 'string' ? name : null,
    capabilities: [],
    ticket: launch.kind === 'background' ? launch.jobId : null,
  }
}
