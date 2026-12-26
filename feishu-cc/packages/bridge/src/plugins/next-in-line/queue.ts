// The sessions that wait for the person, and when the phone rings for them (spec §12). The plugin's store holds, under
// `stop:<session>`, the stop of each session that waits, from the moment the bridge saw it, so that a restarted bridge
// goes on with it; under `rung`, that the phone rang since the person left the computer; and what the board keeps
// (board.ts). One round of work at a time: it reads the transcripts of the new stops, rings when that is due, and has
// the card show the queue. A change asks for a round soon; else one comes every TICK_MS, as time alone sets a session
// aside, or makes a ring due.

import {
  bindings,
  type FactoryInput,
  type Session,
  sessions,
  type SessionState,
  takeover,
} from '../../host/contract.ts'
import type { PluginCtx } from '@excitedjs/dreamux-kernel'
import { feishu } from '../feishu/contract.ts'
import { latestAnswer } from '../takeover/cards.ts'
import { Board } from './board.ts'
import { askedAbout, lineOf, SYSTEM } from './brief.ts'
import { queueCard, rootCard } from './cards.ts'
import type { Back } from './contract.ts'
import {
  asStop,
  awaySince,
  isToAsk,
  type Line,
  lineUp,
  newStop,
  type Presence,
  rangSince,
  readInto,
  type Stop,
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
const RUNG = 'rung'

/** The services the plugin calls. */
export const DEPS = [sessions, bindings, takeover, feishu] as const

/** Whether the person is at the computer; rejects when that cannot be told. */
export type AskPresence = () => Promise<Presence>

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
  private round: { readonly at: number; readonly cancel: () => void } | undefined
  private running: boolean
  /** The model is asked about one session at a time: each is a process that takes some ten seconds. */
  private asking: boolean
  /** When the next round is due, for what changed while one ran. */
  private again: number | undefined
  /** The stops whose transcript is to be read, by session, each from when on: its last entries may still be coming. */
  private readonly unread = new Map<string, number>()
  /** The sessions whose latest turn was interrupted, as they said it: `$.turn.abort` leaves no mark in a transcript. */
  private readonly interrupted = new Set<string>()

  constructor(parts: Parts) {
    this.parts = parts
    this.running = false
    this.asking = false
    const { ctx, store, clock, log, config } = parts
    const user = config.security.allowlist[0]
    this.board =
      user === undefined
        ? undefined
        : new Board({ feishu: ctx.use(feishu), store, clock, log, user, signal: ctx.signal })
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
    this.look()
    void this.tellPresence()
  }

  stop(): void {
    this.round?.cancel()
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
    if (now.state === 'busy') this.ended(sessionId)
    else {
      this.keep(sessionId, { ...newStop(now, this.parts.clock.now()), ending: this.endingOf(sessionId) })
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
    if (!this.isOver()) await this.ring(board)
    if (this.isOver()) return
    const line = this.line()
    this.parts.report({
      message: `叫号机：${String(line.waiting.length)} 个会话在等，${String(line.aside.length)} 个停了两小时以上`,
    })
    await board.show(queueCard(line, this.parts.clock.now()))
    const next = this.line().waiting.find(({ stop }) => isToAsk(stop, this.parts.clock.now()))
    if (next !== undefined && !this.asking) void this.ask(next)
  }

  /**
   * Has the model say in a line what the session wants, which the card shows once it did; the card and the phone wait for
   * neither. That it is asked is kept before: a bridge started again does not pay for the same twice.
   */
  private async ask({ session: { sessionId }, stop }: Waiting): Promise<void> {
    this.asking = true
    this.keep(sessionId, { ...stop, askedFor: stop.since })
    const line = await this.briefOf(sessionId)
    this.asking = false
    if (this.isOver()) return
    const now = this.stopOf(sessionId)
    if (now?.askedFor === stop.since) this.keep(sessionId, { ...now, brief: line })
    this.soon()
  }

  /** What the model says the session wants; null when it says nothing, or that failed. */
  private async briefOf(sessionId: string): Promise<string | null> {
    try {
      return lineOf(await this.said(sessionId))
    } catch (error) {
      if (!this.isOver()) this.parts.log.write('warn', 'next-in-line.not-asked', { session: sessionId, error })
      return null
    }
  }

  private async said(sessionId: string): Promise<string | undefined> {
    const known = this.parts.ctx.use(sessions)
    const answer = latestAnswer(await known.history(sessionId, null))
    if (answer === undefined || this.isOver() || !this.isAdmitted(sessionId)) return undefined
    return known.ask(sessionId, SYSTEM, askedAbout(answer))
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
   * Has the card sent anew when the person is away and somebody waits whom nothing else tells of, once until they are
   * back. That it did is kept before it is sent, as a setting changed meanwhile replaces this generation.
   */
  private async ring(board: Board): Promise<void> {
    const { config, store, clock } = this.parts
    const after = config.reminder.away_after
    const rung = store.get(RUNG) !== undefined
    if (after === 'off' || (!rung && unheard(this.line(), clock.now()).length === 0)) return
    const seen = await this.seen()
    if (this.isOver() || seen === undefined) return
    const away = awaySince(seen, after, clock.now())
    if (away === undefined) store.delete(RUNG)
    else if (!rung) this.ringSince(board, away, seen)
  }

  /** The person is away since `away`, and the phone did not ring from here yet. */
  private ringSince(board: Board, away: number, seen: Presence): void {
    const { store, clock, log } = this.parts
    const line = this.line()
    const due = unheard(line, clock.now()).length
    if (due === 0 || rangSince(line, away)) return
    store.set(RUNG, clock.now())
    board.renew()
    log.write('info', 'next-in-line.rang', { detail: { due, waiting: line.waiting.length, ...seen } })
  }

  /** Whether the person is there; undefined when that cannot be told: then nothing rings. */
  private async seen(): Promise<Presence | undefined> {
    try {
      return await this.parts.presence()
    } catch (error) {
      if (!this.isOver()) this.parts.log.write('warn', 'next-in-line.no-presence', { error })
      return undefined
    }
  }

  /** Writes down what can be told of the person here, once: what a LaunchAgent may read is not what a terminal may. */
  private async tellPresence(): Promise<void> {
    const seen = await this.seen()
    if (seen !== undefined && !this.isOver())
      this.parts.log.write('info', 'next-in-line.presence', { detail: { ...seen } })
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
    const { ctx } = this.parts
    const { sessionId } = session
    const takenOver = ctx.use(takeover).get(sessionId)?.enabled === true
    return { session, stop, takenOver, topic: ctx.use(bindings).get(sessionId) }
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
