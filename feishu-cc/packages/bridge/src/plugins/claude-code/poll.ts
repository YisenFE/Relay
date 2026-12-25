// POST /sessions/{id}/poll, the long poll (protocol rules 1, 4 and 14; spec §7.2 "长轮询和放手", "持有者没有响应"): every
// member's newest instance polls, with the role it believes it has. A poll is answered at once when rule 4 says so, and
// is otherwise held in memory, by session, for up to POLL_HOLD_MS. Held polls are looked at again, in a transaction of
// the core's, at the end of every transaction of the members (`Generation.change`): a registration, a leave, a `used`,
// the check every 2 s; when the core says the commands the session may list changed (`agent.adapter`'s
// `listableChanged`); and when a session's takeover or topic changed (`takeover.changed`, `binding.changed`). Those that rule 4 now answers are
// answered once that transaction committed. Past POLL_HOLD_MS a held poll is answered what it would be answered then;
// on the release signal (the generation retired, or the bridge stopping), the same, worked out from this generation's
// members in memory, outside any transaction, reporting nothing: never with an empty list of commands, which would have
// the mod drop what it holds (rule 8, its last sentence).
// The same look at the end of every transaction of the members tells the core whether each attached session's holder
// answers (`sessions.setHolding`, spec §4.4 "M6 加的行"): `answering` while the registered holder's newest instance
// polls, `handover` while the member chosen has not registered, `silent` once the holder has neither a poll held nor
// been answered a poll or a registration for SILENT_MS. Time passing is seen by the check every 2 s.

import { type Command, POLL_HOLD_MS, type PollRequest, pollRequest } from '@feishu-cc/mod/protocol'
import { bindings, delivery, type EndpointRequest, type Holding, sessions, takeover } from '../../host/contract.ts'
import { topicUrl } from '../../ui/card.ts'
import { commandOf } from './commands.ts'
import type { ClaudeCodeCtx, Generation } from './generation.ts'
import type { Members, Standing } from './members.ts'

/** The path template of a poll (protocol `pollPath`). */
export const POLL_TEMPLATE = '/sessions/{id}/poll'

/**
 * How long a holder may go with no poll held and none answered before it is judged not answering: twice the mod's
 * longest backoff, BACKOFF_CAP_MS (spec §4.4 "终端没有响应": a mod that works polls again at once, or a second after
 * an answer with nothing new, or after a backoff of at most 5 s).
 */
export const SILENT_MS = 10_000

/** The holder's answer (`pollResponse`), which goes out as JSON. */
type HolderAnswer = Readonly<{ kind: 'holder'; takeover: boolean; topicUrl?: string; commands: readonly Command[] }>

/** What a holder shows of its session in the terminal: whether it is taken over, and the link of its topic. */
export function shownOf(ctx: ClaudeCodeCtx, sessionId: string): Pick<HolderAnswer, 'takeover' | 'topicUrl'> {
  const topic = ctx.use(bindings).get(sessionId)
  const isTakenOver = ctx.use(takeover).get(sessionId)?.enabled === true
  return { takeover: isTakenOver, ...(topic === undefined ? {} : { topicUrl: topicUrl(topic) }) }
}

/** A poll's answer as the protocol words it on the wire (`pollResponse`). */
export type PollAnswer =
  | HolderAnswer
  | { readonly kind: 'standby'; readonly takeover?: boolean; readonly holderPid?: number }
  | { readonly kind: 'register' }
  | { readonly kind: 'replaced' }

/** Handles a poll of the session in the path: its answer, at once or once it is no longer held. */
export function poll(generation: Generation, request: EndpointRequest, release: AbortSignal): Promise<PollAnswer> {
  const read = pollRequest(request.body, '')
  const sessionId = String(request.params['id'])
  generation.stuck.polled(sessionId, read.instanceId, read.running)
  return generation.polls.arrive(sessionId, read, release)
}

/** What a poll's answer is judged on: the members, deciding the holder again (`Members`), or as they stand. */
type Judge = Pick<Members, 'standing' | 'holderPid'>

/** The members as they stand, judged changing nothing (`Members.standingNow`): what the release signal answers from. */
class AsTheyStand implements Judge {
  private readonly members: Members

  constructor(members: Members) {
    this.members = members
  }

  standing(sessionId: string, instanceId: string): Standing {
    return this.members.standingNow(sessionId, instanceId)
  }

  holderPid(sessionId: string): number | undefined {
    return this.members.holderPidNow(sessionId)
  }
}

/** A poll being held. */
interface Held {
  readonly sessionId: string
  readonly request: PollRequest
  /** Answered at the end of the next transaction, ready or not: its time is up, or the bridge is stopping. */
  due: boolean
  readonly resolve: (answer: PollAnswer) => void
  readonly reject: (error: unknown) => void
  /** Cancels its timer and stops listening to its release signal. */
  readonly stop: () => void
}

/** What the bridge heard of an instance lately, to tell whether it answers. */
interface Contact {
  /** Its polls held now. */
  held: number
  /** When it was last answered a poll or a registration. */
  answeredAt: number
}

/** The held polls of one generation, and whether each holder answers. */
export class Polls {
  private readonly generation: Generation
  private readonly held = new Set<Held>()
  private readonly contacts = new Map<string, Contact>()

  constructor(generation: Generation) {
    this.generation = generation
  }

  /**
   * A poll arrives: held, and looked at in a transaction of its own, which answers it at once when rule 4 says so; the
   * promise of its answer. A transaction that throws leaves nothing held and rejects it.
   */
  arrive(sessionId: string, request: PollRequest, release: AbortSignal): Promise<PollAnswer> {
    const { promise, resolve, reject } = Promise.withResolvers<PollAnswer>()
    const cancel = this.generation.parts.clock.setTimeout(() => {
      this.expire(held)
    }, POLL_HOLD_MS)
    const onRelease = (): void => {
      this.release(held)
    }
    const stop = (): void => {
      cancel()
      release.removeEventListener('abort', onRelease)
    }
    const held: Held = { sessionId, request, due: release.aborted, resolve, reject, stop }
    release.addEventListener('abort', onRelease)
    this.held.add(held)
    this.contact(request.instanceId).held += 1
    this.attempt(held, () => {
      this.generation.change(() => undefined)
    })
    return promise
  }

  /** The instance was answered a registration now. */
  registered(instanceId: string): void {
    this.contact(instanceId).answeredAt = this.generation.parts.clock.now()
  }

  /** The instance is gone (replaced, left, its process ended): nothing of it is kept. */
  gone(instanceId: string): void {
    this.contacts.delete(instanceId)
  }

  /** Looks at every held poll again, in a transaction of its own (`listableChanged`, `takeover.changed`, `binding.changed`). */
  recheck(): void {
    this.generation.change(() => undefined)
  }

  /**
   * At the end of a transaction of the members: each attached session's holding reported, and each held poll rule 4
   * now answers worked out. What answers them, to run once the transaction committed.
   */
  settle(members: Members): () => void {
    this.reportHolding(members)
    const answers: [Held, PollAnswer][] = []
    for (const held of this.held) {
      const answer = this.answerIfReady(members, held)
      if (answer !== undefined) answers.push([held, answer])
    }
    return () => {
      for (const [held, answer] of answers) this.deliver(held, answer)
    }
  }

  /**
   * `holding` for each session of the store that has a member chosen. Such a session is attached: a registration
   * reports it so, and the check reports it so while it has an eligible member (liveness.ts), which the member chosen
   * is; so the holding of a session that is not attached is never reported (spec §4.4 "持有者答不答").
   */
  private reportHolding(members: Members): void {
    for (const { sessionId } of members.store().places) {
      const holding = this.holdingOf(members, sessionId)
      if (holding !== undefined) this.generation.parts.ctx.use(sessions).setHolding(sessionId, holding)
    }
  }

  /** Whether the session's holder answers; undefined while no member is chosen. */
  private holdingOf(members: Members, sessionId: string): Holding | undefined {
    if (members.chosenOf(sessionId) === undefined) return undefined
    const holder = members.holderOf(sessionId)
    if (holder === undefined) return 'handover'
    return this.silent(holder) ? 'silent' : 'answering'
  }

  /** Whether the instance has no poll held, and was last answered SILENT_MS ago or more. */
  silent(instanceId: string): boolean {
    const contact = this.contacts.get(instanceId)
    if (contact?.held !== 0) return false
    return this.generation.parts.clock.now() - contact.answeredAt >= SILENT_MS
  }

  /** The answer rule 4 gives the held poll now, or at once when it is due; undefined while it is to stay held. */
  private answerIfReady(members: Judge, held: Held): PollAnswer | undefined {
    const { sessionId, request } = held
    switch (members.standing(sessionId, request.instanceId)) {
      case 'replaced':
        return { kind: 'replaced' }
      case 'unknown':
      case 'chosen':
        return { kind: 'register' }
      case 'standby':
        return held.due || request.role !== 'standby' ? this.standby(members, sessionId) : undefined
      case 'holder':
        return this.holderIfReady(held)
    }
  }

  /** The holder's answer, when rule 4 gives it now: its role, takeover or topic is not the bridge's, or a command is new. */
  private holderIfReady(held: Held): PollAnswer | undefined {
    const { request } = held
    const answer = this.holder(held.sessionId)
    if (held.due || request.role !== 'holder') return answer
    if (request.takeover !== answer.takeover || request.topicUrl !== answer.topicUrl) return answer
    return answer.commands.some((command) => !request.held.includes(command.id)) ? answer : undefined
  }

  /** The holder's answer: the takeover, the topic's link, and the aborts queued, then the commands the core may list, in order. */
  private holder(sessionId: string): HolderAnswer {
    const { ctx } = this.generation.parts
    const listed = ctx.use(delivery).listable(sessionId).map(commandOf)
    const commands = [...this.generation.aborts.listable(sessionId), ...listed]
    return { kind: 'holder', ...shownOf(ctx, sessionId), commands }
  }

  /** A standby's answer: the holder's pid and the takeover while there is a holder. */
  private standby(members: Judge, sessionId: string): PollAnswer {
    const holderPid = members.holderPid(sessionId)
    if (holderPid === undefined) return { kind: 'standby' }
    return { kind: 'standby', holderPid, takeover: shownOf(this.generation.parts.ctx, sessionId).takeover }
  }

  /** Its time is up: answered at the end of a transaction of its own. */
  private expire(held: Held): void {
    held.due = true
    this.attempt(held, () => {
      this.generation.change(() => undefined)
    })
  }

  /**
   * The release signal: answered at once what it would be answered when its time is up, from this generation's members
   * in memory as they stand, outside any transaction, changing nothing (spec §7.2 "长轮询和放手", "事务"): a process
   * that ended is left to the next check or generation to drop.
   */
  private release(held: Held): void {
    held.due = true
    this.attempt(held, () => {
      const answer = this.generation.peek((members) => this.answerIfReady(new AsTheyStand(members), held))
      if (answer !== undefined) this.deliver(held, answer)
    })
  }

  /** Runs `step` for the held poll; one that throws rejects the poll, which the host answers 500. */
  private attempt(held: Held, step: () => void): void {
    try {
      step()
    } catch (error) {
      if (!this.forget(held)) return
      held.reject(error)
    }
  }

  /** Answers the held poll, once. */
  private deliver(held: Held, answer: PollAnswer): void {
    if (!this.forget(held)) return
    const { instanceId } = held.request
    const contact = this.contacts.get(instanceId)
    if (contact !== undefined) contact.answeredAt = this.generation.parts.clock.now()
    held.resolve(answer)
  }

  /** Stops holding the poll; whether it was held. */
  private forget(held: Held): boolean {
    if (!this.held.delete(held)) return false
    held.stop()
    const contact = this.contacts.get(held.request.instanceId)
    if (contact !== undefined) contact.held -= 1
    return true
  }

  private contact(instanceId: string): Contact {
    const found = this.contacts.get(instanceId)
    if (found !== undefined) return found
    const made: Contact = { held: 0, answeredAt: this.generation.parts.clock.now() }
    this.contacts.set(instanceId, made)
    return made
  }
}
