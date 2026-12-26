// The sessions that wait for the person (spec §12). The plugin's store holds, under `stop:<session>`, the stop of each,
// from the moment the bridge saw it, so that a restarted bridge goes on with it; under `told:<session>`, when the
// phone last rang for it in its topic; and what the others keep there: the board, where the queue is shown (board.ts),
// the bell, when the phone is to ring (bell.ts), and the asker, which has a model say what a session wants (asker.ts).
// One round of work at a time: it reads the transcripts of the new stops, has the card show the queue, sent anew when it
// is to ring, and has the model asked. A change asks for a round soon; else one comes every TICK_MS, as time alone sets
// a session aside, or makes a ring due.

import {
  bindings,
  type FactoryInput,
  type Session,
  sessions,
  type SessionState,
  takeover,
} from '../../host/contract.ts'
import type { PluginCtx } from '@excitedjs/dreamux-kernel'
import type { Topic } from '../../ui/card.ts'
import { feishu } from '../feishu/contract.ts'
import { ASKED, Asker } from './asker.ts'
import { type AskPresence, Bell } from './bell.ts'
import { Board } from './board.ts'
import { queueCard, rootCard } from './cards.ts'
import type { Back } from './contract.ts'
import {
  asStop,
  COMING_MS,
  isToAsk,
  type Line,
  lineUp,
  newStop,
  readInto,
  type Stop,
  type Told,
  unheard,
  type Waiting,
} from './stops.ts'

/** How often there is a round with nothing changed. */
export const TICK_MS = 15_000

/** The same after Feishu could not be reached. */
export const RETRY_MS = 60_000

/** How long after a stop its transcript is read: the last entries of a turn come a moment after its end. */
export const SETTLE_MS = 2000

/** How long after another change the card follows: several come together. */
export const SOON_MS = 200

const STOP = 'stop:'
const TOLD = 'told:'

/** The services the plugin calls. */
export const DEPS = [sessions, bindings, takeover, feishu] as const

export interface Parts extends Pick<
  FactoryInput<'security' | 'reminder'>,
  'store' | 'clock' | 'log' | 'config' | 'report'
> {
  readonly ctx: PluginCtx<readonly [], typeof DEPS, readonly []>
  readonly presence: AskPresence
}

export class Queue {
  private readonly parts: Parts
  /** Undefined before pairing: there is nobody to show it to. */
  private readonly board: Board | undefined
  private readonly bell: Bell
  private readonly asker: Asker
  private round: { readonly at: number; readonly cancel: () => void } | undefined
  private running: boolean
  /** When the next round is due, for what changed while one ran. */
  private again: number | undefined
  /** The stops whose transcript is to be read, by session, each from when on: its last entries may still be coming. */
  private readonly unread = new Map<string, number>()
  /** The sessions whose latest turn was interrupted, as they said it: `$.turn.abort` leaves no mark in a transcript. */
  private readonly interrupted = new Set<string>()
  /** The sessions seen to run: when one of them stops, that is seen too. */
  private readonly seen = new Set<string>()

  constructor(parts: Parts) {
    this.parts = parts
    this.running = false
    const { ctx, store, clock, log, config, presence } = parts
    const { signal } = ctx
    this.bell = new Bell({ store, clock, log, presence, after: config.reminder.away_after, signal })
    this.asker = new Asker({
      sessions: ctx.use(sessions),
      signal,
      store,
      log,
      isAdmitted: (sessionId) => this.isAdmitted(sessionId),
      done: () => {
        this.soon()
      },
    })
    const user = config.security.allowlist[0]
    this.board =
      user === undefined ? undefined : new Board({ feishu: ctx.use(feishu), store, clock, log, user, signal })
  }

  /** Whether this generation is over: its store and services answer no more. Asked anew after every wait. */
  private isOver(): boolean {
    return this.parts.ctx.signal.aborted
  }

  /**
   * Goes on from what the store holds. What a session went through while the bridge was away is not told: every
   * transcript is read again.
   */
  start(): void {
    if (this.isOver()) return
    for (const [sessionId] of this.stops()) this.unread.set(sessionId, 0)
    this.sweep()
    this.look()
    void this.bell.tell()
  }

  /** Forgets what is kept of the sessions the core forgot. */
  private sweep(): void {
    const { ctx, store } = this.parts
    for (const { key } of store.list()) {
      const prefix = [ASKED, TOLD].find((one) => key.startsWith(one))
      if (prefix === undefined) continue
      const session = ctx.use(sessions).get(key.slice(prefix.length))
      if (session?.forgottenAt !== null) store.delete(key)
    }
  }

  stop(): void {
    this.round?.cancel()
    this.bell.stop()
  }

  /** The phone rang at `at` in the topic of `sessionId`, for what it now waits with. */
  rang(sessionId: string, at: number): void {
    this.bell.heard(at)
    this.told(sessionId, at)
  }

  /** The person was told of `sessionId` in its topic at `at`: as its topic is made, by the opening note. */
  told(sessionId: string, rangAt = this.parts.clock.now()): void {
    const { store, clock } = this.parts
    store.set(`${TOLD}${sessionId}`, { rangAt, toldAt: clock.now() })
    this.soon()
  }

  /** Takes in what every session does now. */
  look(): void {
    for (const { sessionId, liveness, state, waitingFor } of this.parts.ctx.use(sessions).list())
      if (liveness !== 'attached') this.ended(sessionId)
      else if (state !== null) this.observe(sessionId, { state, waitingFor })
    this.soon()
  }

  /** The session does `now`: it stops, is still stopped for the same, or goes on. */
  observe(sessionId: string, now: Pick<SessionState, 'state' | 'waitingFor'>): void {
    const stop = this.stopOf(sessionId)
    if (stop?.state === now.state && stop.waitingFor === now.waitingFor) return
    if (now.state === 'busy') {
      this.seen.add(sessionId)
      if (stop !== undefined) this.interrupted.delete(sessionId)
      this.asker.forget(sessionId)
      this.ended(sessionId)
    } else {
      // Held up on something, it is in a turn, which was not the one interrupted.
      const ending = now.state === 'idle' ? this.endingOf(sessionId) : null
      this.keep(sessionId, { ...newStop(now, this.parts.clock.now(), !this.seen.has(sessionId)), ending })
      this.readLater(sessionId)
    }
  }

  /** A turn of the session ended, which may come before the session says it is idle, or after. */
  turnEnded(sessionId: string, interrupted: boolean): void {
    if (interrupted) this.interrupted.add(sessionId)
    else this.interrupted.delete(sessionId)
    const stop = this.stopOf(sessionId)
    if (stop === undefined) return
    this.keep(sessionId, { ...stop, ending: this.endingOf(sessionId) })
    this.readLater(sessionId)
  }

  private readLater(sessionId: string): void {
    this.unread.set(sessionId, this.parts.clock.now() + SETTLE_MS)
    this.soon(SETTLE_MS)
  }

  private endingOf(sessionId: string): Stop['ending'] {
    return this.interrupted.has(sessionId) ? 'interrupted' : null
  }

  /** The session goes on, or nothing the bridge can reach holds it open any more. */
  ended(sessionId: string): void {
    if (this.stopOf(sessionId) === undefined) return
    this.unread.delete(sessionId)
    this.parts.store.delete(`${STOP}${sessionId}`)
    this.soon()
  }

  /** Asks for a round within `ms`. */
  soon(ms = SOON_MS): void {
    const at = this.parts.clock.now() + ms
    if (this.running) this.again = Math.min(at, this.again ?? at)
    else this.arm(at)
  }

  /** `/next`: the way to the queue, at the bottom of the main chat; true, handled. */
  async lead(): Promise<true> {
    const { ctx, config } = this.parts
    const user = config.security.allowlist[0]
    if (user !== undefined) await ctx.use(feishu).send({ user }, { card: rootCard(this.board?.topic) })
    return true
  }

  /** The way back to the queue from the topic of `sessionId`; undefined when no other session waits. */
  back(sessionId: string): Back | undefined {
    const others = this.line().waiting.filter(({ session }) => session.sessionId !== sessionId).length
    const topic = this.board?.topic
    return topic === undefined || others === 0 ? undefined : { topic, waiting: others }
  }

  private arm(at: number): void {
    const { clock } = this.parts
    if (this.isOver() || this.board === undefined || (this.round !== undefined && this.round.at <= at)) return
    this.round?.cancel()
    const cancel = clock.setTimeout(
      () => {
        this.round = undefined
        void this.run(this.board)
      },
      Math.max(0, at - clock.now()),
    )
    this.round = { at, cancel }
  }

  /** One round; the next is armed once it is over. */
  private async run(board: Board | undefined): Promise<void> {
    if (board === undefined) return
    this.running = true
    let wait = TICK_MS
    try {
      await this.work(board)
    } catch (error) {
      if (!this.isOver()) this.parts.log.write('warn', 'next-in-line.round-failed', { error })
      wait = RETRY_MS
    }
    this.running = false
    this.arm(this.again ?? this.parts.clock.now() + wait)
    this.again = undefined
  }

  private async work(board: Board): Promise<void> {
    for (const [sessionId, from] of this.unread) await this.read(sessionId, from)
    const rings = !this.isOver() && (await this.rings(board))
    if (this.isOver()) return
    const line = this.line()
    this.parts.report({
      message: `叫号机：${String(line.waiting.length)} 个会话在等，${String(line.aside.length)} 个停了两小时以上`,
    })
    await board.show(queueCard(line, this.parts.clock.now()), rings)
    const next = this.isOver() ? undefined : this.line().waiting.find((one) => isToAsk(one, this.parts.clock.now()))
    if (next !== undefined) this.asker.ask(next)
  }

  /**
   * Takes in what the transcript says of the stop, once it is time; one that goes on or changes meanwhile is read again.
   * That of a session Feishu must not be told of waits until it may.
   */
  private async read(sessionId: string, from: number): Promise<void> {
    if (this.isOver() || !this.isAdmitted(sessionId)) return
    const early = from - this.parts.clock.now()
    if (early > 0) {
      this.soon(early)
      return
    }
    const history = await this.parts.ctx.use(sessions).history(sessionId, null)
    if (this.isOver() || this.unread.get(sessionId) !== from) return
    this.unread.delete(sessionId)
    const stop = this.stopOf(sessionId)
    if (stop !== undefined) this.keep(sessionId, readInto(stop, history, this.parts.clock.now()))
  }

  /**
   * Whether the card is to be sent anew now, for the phone to ring: the person is away, somebody waits whom nothing else
   * told of, and it did not ring since they left. That it rings is kept before it is sent, as a setting changed
   * meanwhile replaces this generation. One that could not be sent before they came back, or before it rang in a topic,
   * is not sent; one nobody waits for any more waits for the next who does.
   */
  private async rings(board: Board): Promise<boolean> {
    const line = this.line()
    if (unheard(line, this.parts.clock.now()).length === 0 && !board.isRenewing) return false
    const where = await this.bell.whereabouts()
    if (this.isOver() || where === 'unsure') return false
    if (where === 'there' || this.bell.heardSince(where.goneAt)) {
      board.forgo()
      return false
    }
    const due = unheard(line, this.parts.clock.now(), where.goneAt).length
    if (due === 0) return false
    if (!this.bell.rungSince(where.since)) {
      this.bell.rung({ due, waiting: line.waiting.length })
      board.renew()
    }
    return board.isRenewing
  }

  private line(): Line {
    const { ctx, clock } = this.parts
    const known = ctx.use(sessions)
    const all = this.stops().flatMap(([sessionId, stop]) => {
      const session = known.get(sessionId)
      return session === undefined || !known.admits(session.cwd) ? [] : [this.waiting(session, stop)]
    })
    return lineUp(all, clock.now())
  }

  private waiting(session: Session, stop: Stop): Waiting {
    const { ctx, clock, store } = this.parts
    const { sessionId } = session
    const topic = this.topicOf(sessionId)
    const taken = ctx.use(takeover).get(sessionId)
    const isNew = taken?.enabled === true && clock.now() - taken.since < COMING_MS
    return {
      session,
      stop,
      topic,
      isComing: topic === undefined && isNew,
      told: store.get(`${TOLD}${sessionId}`) as Told | undefined,
      asked: this.asker.of(sessionId, stop.since),
    }
  }

  /** The topic of a session taken over, once it has one. */
  private topicOf(sessionId: string): Topic | undefined {
    const { ctx } = this.parts
    return ctx.use(takeover).get(sessionId)?.enabled === true ? ctx.use(bindings).get(sessionId) : undefined
  }

  /** Whether Feishu may be told of the session (`security.dirs`); not of one the core does not know. */
  private isAdmitted(sessionId: string): boolean {
    const known = this.parts.ctx.use(sessions)
    const session = known.get(sessionId)
    return session !== undefined && known.admits(session.cwd)
  }

  private stops(): readonly (readonly [string, Stop])[] {
    return this.parts.store.list().flatMap(({ key, value }) => {
      const stop = key.startsWith(STOP) ? asStop(value) : undefined
      return stop === undefined ? [] : [[key.slice(STOP.length), stop] as const]
    })
  }

  private stopOf(sessionId: string): Stop | undefined {
    return asStop(this.parts.store.get(`${STOP}${sessionId}`))
  }

  private keep(sessionId: string, stop: Stop): void {
    this.parts.store.set(`${STOP}${sessionId}`, { ...stop })
  }
}
