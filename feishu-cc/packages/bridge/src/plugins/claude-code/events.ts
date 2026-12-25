// POST /sessions/{id}/events, what the mod reports (protocol rules 1, 2 and 3; spec §7.2 "事件翻成核心动作", §6.1 "M6
// 交出的那一层"), and the session's running turn the plugin keeps in memory, by session (`Events`). A registration taken as
// the holder's gives the session its activity and turn from its snapshot, and tells the core in one `setState`; the
// holder's newest instance's events then change them, each applied once (an event at or below the highest `seq` taken
// from the instance, or its registration's, is dropped): `activity` and `turn.start` with a `setState`, `turn.complete`
// of the turn running with a `setState` that ends it (interrupted only when `aborted`), `text` of the turn running as a
// `message_chunk` not committed; `figures` are kept for `/status` and its like (answer.ts). No other instance's events apply, so nothing applies while the session is handed over
// (rule 1): its holder is then nobody. A `used` event counts from any load of the holder's process, and the answer
// says what was adopted (rule 2). Every request is answered 200 once its transaction committed. The running turn is
// what an interrupt names (`running`, abort.ts). An instance gone (`Generation.gone`) takes its seq and the state its
// registration gave with it, so that memory does not only grow.

import {
  type Activity,
  type EventsResponse,
  eventsRequest,
  type Registration,
  type SessionEvent,
} from '@feishu-cc/mod/protocol'
import { type EndpointRequest, sessions, type TurnEnd } from '../../host/contract.ts'
import type { Generation } from './generation.ts'
import type { Members } from './members.ts'

/** The path template of an events request (protocol `eventsPath`). */
export const EVENTS_TEMPLATE = '/sessions/{id}/events'

/** Handles the events of the session in the path; the answer, once its transaction committed. */
export function events(generation: Generation, request: EndpointRequest): EventsResponse {
  const read = eventsRequest(request.body, '')
  const sessionId = String(request.params['id'])
  return generation.change((members) => generation.events.take(members, sessionId, read.instanceId, read.events))
}

/** The turn running in a session: the id the mod minted, and the prompt it is on, null when `turn.start` named none. */
export interface RunningTurn {
  readonly turnId: string
  readonly promptId: string | null
}

/** What the plugin knows of a session's state, from its holder's registration and the events since. */
interface Live {
  /** The instance whose registration was taken as the holder's. */
  readonly instanceId: string
  activity: Activity
  turn: RunningTurn | undefined
}

/** The sessions' running turns and the events taken, in one generation's memory. */
export class Events {
  private readonly generation: Generation
  /** The highest `seq` taken from each instance (rule 3). */
  private readonly taken = new Map<string, number>()
  private readonly live = new Map<string, Live>()

  constructor(generation: Generation) {
    this.generation = generation
  }

  /**
   * A registration was taken, inside its transaction: events at or below its `seq` are dropped from now on, and when it
   * was taken as the holder's, its snapshot is the session's state, told to the core.
   */
  registered(read: Registration, holds: boolean): void {
    this.taken.set(read.instanceId, Math.max(this.seqOf(read.instanceId), read.seq))
    if (!holds) return
    const turn = read.turn === undefined ? undefined : runningTurn(read.turn.turnId, read.turn.promptId)
    const live: Live = { instanceId: read.instanceId, activity: read.activity, turn }
    this.live.set(read.sessionId, live)
    this.setState(read.sessionId, live, undefined)
  }

  /** The events of `instanceId` on the session, inside a transaction of the members: the answer. */
  take(members: Members, sessionId: string, instanceId: string, sent: readonly SessionEvent[]): EventsResponse {
    // Every `used` of a request comes from one instance on one session, so each is adopted or none is (rule 2).
    let adopted: EventsResponse['used']
    for (const event of sent)
      if (event.kind === 'used') adopted = members.used(sessionId, instanceId, event.usedAt, event.useSeq)
    // The holder became so by a registration this generation took, which gave the session its `live`.
    const live = members.holderOf(sessionId) === instanceId ? this.live.get(sessionId) : undefined
    if (live !== undefined) this.apply(sessionId, live, sent)
    return adopted === undefined ? {} : { used: adopted }
  }

  /** The holder's events, each above the highest `seq` taken from it applied in order. */
  private apply(sessionId: string, live: Live, sent: readonly SessionEvent[]): void {
    let last = this.seqOf(live.instanceId)
    for (const event of sent) {
      if (event.seq <= last) continue
      last = event.seq
      this.applyOne(sessionId, live, event)
    }
    this.taken.set(live.instanceId, last)
  }

  /** One event, as the table of spec §7.2 "事件翻成核心动作" says. */
  private applyOne(sessionId: string, live: Live, event: SessionEvent): void {
    switch (event.kind) {
      case 'activity':
        live.activity = event.activity
        this.setState(sessionId, live, undefined)
        return
      case 'turn.start':
        live.turn = runningTurn(event.turnId, event.promptId)
        this.setState(sessionId, live, undefined)
        return
      case 'turn.complete':
        this.completed(sessionId, live, event.turnId, event.reason)
        return
      case 'text':
        this.text(sessionId, live, event.turnId, event.text)
        return
      case 'figures':
        this.generation.keepFigures(sessionId, event.figures)
        return
      case 'session.end':
      case 'used':
        return
    }
  }

  /** The turn `turnId` ended, which says nothing unless it is the one running. */
  private completed(sessionId: string, live: Live, turnId: string, reason: string): void {
    if (live.turn?.turnId !== turnId) return
    this.setState(sessionId, live, { interrupted: reason === 'aborted', reason })
    live.turn = undefined
  }

  /** The instance is gone (rule 6: replaced, left, its process ended): its seq, and the state its registration gave. */
  gone(instanceId: string): void {
    this.taken.delete(instanceId)
    for (const [sessionId, live] of this.live) if (live.instanceId === instanceId) this.live.delete(sessionId)
  }

  /** The turn running in the session, as its holder's registration and events since say; undefined when none is. */
  running(sessionId: string): RunningTurn | undefined {
    return this.live.get(sessionId)?.turn
  }

  /** The highest `seq` taken from the instance; 0 before its first registration. */
  private seqOf(instanceId: string): number {
    return this.taken.get(instanceId) ?? 0
  }

  /** Typing of the turn running, as an update not committed; dropped when it is no turn known with a promptId. */
  private text(sessionId: string, live: Live, turnId: string, text: string): void {
    const promptId = live.turn?.turnId === turnId ? live.turn.promptId : null
    if (promptId === null) return
    this.generation.parts.ctx.use(sessions).update(sessionId, {
      kind: 'message_chunk',
      uuid: '',
      promptId,
      committed: false,
      content: { role: 'assistant', text, turnId },
    })
  }

  /** The session's state as the plugin knows it, told to the core; ending the turn running with `ended`. */
  private setState(sessionId: string, live: Live, ended: TurnEnd | undefined): void {
    // Only `waiting` says on what (the protocol's reader drops the field from any other activity).
    const shown: { readonly status: string; readonly waitingFor?: string } = live.activity
    this.generation.parts.ctx.use(sessions).setState(sessionId, {
      state: live.activity.status,
      waitingFor: shown.waitingFor ?? null,
      promptId: live.turn?.promptId ?? null,
      ...(ended === undefined ? {} : { ended }),
    })
  }
}

/** A running turn, with no promptId as null. */
function runningTurn(turnId: string, promptId: string | undefined): RunningTurn {
  return { turnId, promptId: promptId ?? null }
}
