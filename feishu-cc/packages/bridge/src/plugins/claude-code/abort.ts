// The adapter's half of "中断" (M6 ticket 28; spec §7.5 "适配插件里的 `abort`"; protocol rules 1, 5, 6, 7 and 8): the
// core, once it took back what nobody confirmed, sends `{ op: 'cancel', sessionId, promptId }` through `agent.adapter`,
// and the adapter queues the mod's `abort` of the turn on that prompt, under an id of its own, `abort:<uuid>`, which
// never reaches the core's `delivery`. Each abort is kept in memory only, by this generation (`Aborts`): listed to the
// holder first, for ABORT_LISTED_MS; confirmed once, by the holder's newest instance; and dropped once it is done
// with: answered `void`, reported, left out of its instance's `unfinished`, or no longer about the session's holder's
// newest instance and turn running, which every transaction of the members looks at (`Aborts.settle`, from
// `Generation.change`).

import { randomUUID } from 'node:crypto'
import type { Command, CommandResult, StartResponse, Unfinished } from '@feishu-cc/mod/protocol'
import type { AdapterAnswer, CancelRequest } from '../../host/contract.ts'
import { ABORT_PREFIX, isAbort } from './commands.ts'
import type { Generation } from './generation.ts'
import type { Members } from './members.ts'

/**
 * How long an abort is listed after the cancel that queued it: rule 1's default limit, so that a holder that comes back
 * minutes later does not end the turn running then (protocol rule 8, its last sentence).
 */
export const ABORT_LISTED_MS = 30_000

/** The function of `agent.adapter`'s `cancel`: the abort queued, the turn over, or why the holder cannot be reached. */
export function cancel(generation: Generation, request: CancelRequest): AdapterAnswer {
  return generation.change((members) => generation.aborts.cancel(members, request.sessionId, request.promptId))
}

/** An abort queued, as the adapter keeps it. */
interface Abort {
  readonly id: string
  readonly sessionId: string
  readonly turnId: string
  /** The holder's newest instance when it was queued: the one instance it is listed to and confirmed by. */
  readonly holder: string
  /** When it was queued. */
  readonly at: number
  confirmed: boolean
}

/** Whether the abort was queued under ABORT_LISTED_MS before `now`. */
function isListed(abort: Abort, now: number): boolean {
  return now - abort.at < ABORT_LISTED_MS
}

/** One generation's aborts. */
export class Aborts {
  private readonly generation: Generation
  /** By id, in the order they were queued. */
  private readonly kept = new Map<string, Abort>()

  constructor(generation: Generation) {
    this.generation = generation
  }

  /**
   * Inside a transaction of the members: `{ failed }` when the session's holder cannot be reached (handed over, none
   * registered, not answering); `{ ended: true }` when the turn running is not the one on `promptId`; otherwise `true`,
   * an abort of that turn kept, unless one not done with is kept already; one nobody confirmed while it was listed
   * gives way to the new one, so that the person can press again.
   */
  cancel(members: Members, sessionId: string, promptId: string): AdapterAnswer {
    const holder = members.holderOf(sessionId)
    if (holder === undefined) return { failed: `session ${sessionId} has no registered holder, or is handed over` }
    if (this.generation.polls.silent(holder)) return { failed: `the holder of session ${sessionId} is not answering` }
    const turn = this.generation.events.running(sessionId)
    if (turn?.promptId !== promptId) return { ended: true }
    const at = this.generation.parts.clock.now()
    if (this.underWay(sessionId, turn.turnId, at)) return true
    const id = `${ABORT_PREFIX}${randomUUID()}`
    this.kept.set(id, { id, sessionId, turnId: turn.turnId, holder, at, confirmed: false })
    return true
  }

  /** Whether an abort of the turn is not done with at `now`; one nobody confirmed while it was listed is dropped. */
  private underWay(sessionId: string, turnId: string, now: number): boolean {
    for (const abort of this.kept.values()) {
      if (abort.sessionId !== sessionId || abort.turnId !== turnId) continue
      if (abort.confirmed || isListed(abort, now)) return true
      this.kept.delete(abort.id)
    }
    return false
  }

  /** The aborts to list to the session's holder now, first: those nobody confirmed, queued under ABORT_LISTED_MS ago. */
  listable(sessionId: string): Command[] {
    const now = this.generation.parts.clock.now()
    const listed: Command[] = []
    for (const abort of this.kept.values())
      if (abort.sessionId === sessionId && !abort.confirmed && isListed(abort, now))
        listed.push({ kind: 'abort', id: abort.id, turnId: abort.turnId })
    return listed
  }

  /**
   * A start of the abort `id` by `instanceId`, inside a transaction of the members (rule 5): `execute` when nobody
   * confirmed it and the instance is the newest of its session's holder, which is the instance it was queued for
   * (`settle` dropped it otherwise); `void` otherwise, with no `again`, and the abort is dropped (rule 8).
   */
  start(members: Members, instanceId: string, id: string): StartResponse {
    const abort = this.kept.get(id)
    if (abort?.confirmed === false && members.holderOf(abort.sessionId) === instanceId) {
      abort.confirmed = true
      return { decision: 'execute' }
    }
    this.kept.delete(id)
    return { decision: 'void' }
  }

  /** A result of the abort `id`, known or not (rule 6): it is done with; `stale` is logged. */
  done(id: string, result: CommandResult): void {
    const abort = this.kept.get(id)
    this.kept.delete(id)
    if (result.outcome !== 'stale') return
    const turnId = abort?.turnId ?? null
    this.generation.parts.log.write('info', 'claude-code.abort-stale', { detail: { commandId: id, turnId } })
  }

  /**
   * A registration of `instanceId` was taken (rule 7): the aborts its `unfinished` lists finished are done with, and
   * those it confirmed and does not list at all never started, and are dropped, not queued again. A replaced instance's
   * (rule 16) has none of the latter left: the newer instance of its process holds the session, if it does, so `settle`
   * dropped them.
   */
  reconcile(instanceId: string, unfinished: readonly Unfinished[]): void {
    for (const item of unfinished) if (item.phase === 'finished' && isAbort(item.id)) this.done(item.id, item.result)
    const listed = new Set(unfinished.map((item) => item.id))
    for (const abort of this.kept.values())
      if (abort.holder === instanceId && abort.confirmed && !listed.has(abort.id)) this.kept.delete(abort.id)
  }

  /**
   * At the end of a transaction of the members: each abort whose session's holder's newest instance is no longer the one
   * it was queued for (the session handed over, another member holding it, a newer load of the holder's process), or
   * whose turn is no longer the session's running one, is dropped.
   */
  settle(members: Members): void {
    for (const abort of this.kept.values()) {
      const turn = this.generation.events.running(abort.sessionId)
      if (members.holderOf(abort.sessionId) !== abort.holder || turn?.turnId !== abort.turnId)
        this.kept.delete(abort.id)
    }
  }
}
