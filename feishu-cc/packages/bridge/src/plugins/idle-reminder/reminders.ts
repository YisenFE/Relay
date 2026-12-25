// The waits of the sessions and their reminders (spec §12). The plugin's store holds, under `wait:<session>`, the wait of
// each session that waits for the person, from the moment it began, with what became of its reminders, so that a
// restarted bridge goes on with it and does not remind of it again; and, under `close:<message>`, a card that is to lose
// its buttons, until Feishu took that. One check every TICK_MS sends what is due: the computer's sleep stops a timer,
// not the clock it reads.

import {
  type Binding,
  bindings,
  type CardAction,
  type CardAnswer,
  config,
  type FactoryInput,
  type History,
  type Session,
  sessions,
  type SessionState,
  takeover,
} from '../../host/contract.ts'
import type { PluginCtx } from '@excitedjs/dreamux-kernel'
import { argument } from '../../ui/card.ts'
import { excerpt } from '../../ui/excerpt.ts'
import { type Card, feishu } from '../feishu/contract.ts'
import { refused } from '../render/sheet.ts'
import { latestAnswer } from '../takeover/cards.ts'
import { minutesText, pastCard, type Reminder, reminderCard } from './cards.ts'
import { asWait, counts, dueAt, lastAt, newWait, thresholdOf, type Wait } from './wait.ts'

/** How often what is due is looked for. */
export const TICK_MS = 15_000

/** The same after Feishu could not be reached. */
export const RETRY_MS = 60_000

/** What "30 分钟后再提醒" puts a reminder off by. */
export const SNOOZE_MS = 1_800_000

/**
 * A session that went idle this long after the last thing said in it is an old conversation opened again, not one that
 * waits for the person.
 */
export const OLD_MS = 3_600_000

/** How much of the latest answer a reminder shows, in characters. */
const ANSWER_LENGTH = 200

const WAIT = 'wait:'
const CLOSE = 'close:'

const GOES_ON = '会话已经继续，不用处理了。'
const ENDED = '这个会话在电脑上已经关了，或者没再用 feishu-cc。'
const NOT_IN_FEISHU = '这个目录已设为不进飞书，不再提醒。'
const TAKEN = '已在飞书接管，到它的话题里说话。'
const AGAIN = '后来又提醒了一次，看最新的那张。'

/** The services the plugin calls. */
export const DEPS = [sessions, bindings, takeover, config, feishu] as const

export interface Parts extends Pick<FactoryInput<'security' | 'reminder'>, 'store' | 'clock' | 'log' | 'config'> {
  readonly ctx: PluginCtx<readonly [], typeof DEPS, readonly []>
  /** The account's home, which `~` stands for in the configuration. */
  readonly home: string
}

export class Reminders {
  private readonly parts: Parts
  private cancel: (() => void) | undefined
  /** The sessions whose latest turn was interrupted, as they said it: `$.turn.abort` leaves no mark in a transcript. */
  private readonly interrupted = new Set<string>()

  constructor(parts: Parts) {
    this.parts = parts
  }

  /**
   * Goes on from what the store holds: the sessions as they are now, then a check every TICK_MS. After a restart of the
   * bridge the core knows no session's state until its adapter says it: its wait stays as it was until then.
   */
  start(): void {
    if (this.stopped) return
    this.look()
    this.arm(TICK_MS, true)
  }

  /** Takes in what every session does now. */
  look(): void {
    for (const { sessionId, liveness, state, waitingFor } of this.parts.ctx.use(sessions).list())
      if (liveness !== 'attached') this.ended(sessionId)
      else if (state !== null) this.observe(sessionId, { state, waitingFor })
  }

  /** Whether this generation is over: its store and services answer no more. */
  private get stopped(): boolean {
    return this.parts.ctx.signal.aborted
  }

  stop(): void {
    this.cancel?.()
  }

  /** The session does `now`: its wait begins, goes on while it waits for the same, or is over. */
  observe(sessionId: string, now: Pick<SessionState, 'state' | 'waitingFor'>): void {
    const { store, clock, config: read } = this.parts
    const wait = this.waitOf(sessionId)
    if (wait?.state === now.state && wait.waitingFor === now.waitingFor) return
    if (wait !== undefined) this.end(sessionId, wait, GOES_ON)
    if (counts(now.state, read.reminder) && this.admitted(sessionId))
      store.set(`${WAIT}${sessionId}`, { ...newWait(now, clock.now()), ending: this.endingOf(sessionId) })
  }

  /** A turn of the session ended, which may come before the session says it is idle, or after. */
  turnEnded(sessionId: string, interrupted: boolean): void {
    if (interrupted) this.interrupted.add(sessionId)
    else this.interrupted.delete(sessionId)
    const wait = this.waitOf(sessionId)
    if (wait?.card === null) this.keep(sessionId, { ...wait, ending: this.endingOf(sessionId) })
  }

  private endingOf(sessionId: string): Wait['ending'] {
    return this.interrupted.has(sessionId) ? 'interrupted' : null
  }

  /** Nothing the bridge can reach holds the session open any more. */
  ended(sessionId: string): void {
    const wait = this.waitOf(sessionId)
    if (wait !== undefined) this.end(sessionId, wait, ENDED)
  }

  /** The session was taken over: the person knows it waits, so its reminders start over from now. */
  taken(sessionId: string): void {
    const wait = this.waitOf(sessionId)
    if (wait === undefined) return
    if (wait.card !== null) this.close(sessionId, wait.card, TAKEN)
    this.keep(sessionId, { ...wait, card: null, sent: 0, takenAt: this.parts.clock.now(), later: null })
  }

  /** "30 分钟后再提醒". */
  snooze(action: CardAction): CardAnswer {
    return this.pressed(action, (reminder) => {
      const later = reminder.now + SNOOZE_MS
      this.keep(reminder.session.sessionId, { ...reminder.wait, later })
      return this.answer(reminder, '好，30 分钟后再提醒')
    })
  }

  /** "别再提醒". */
  mute(action: CardAction): CardAnswer {
    return this.pressed(action, (reminder) => {
      const { sessionId } = reminder.session
      const failed = this.write(sessionId, 'off')
      if (failed !== undefined) return failed
      this.keep(sessionId, { ...reminder.wait, later: null })
      return this.answer(reminder, '以后不再提醒这个会话。想恢复，点“改提醒时间”选一个')
    })
  }

  /** "改提醒时间": the card with the lengths of time to choose from. */
  choose(action: CardAction): CardAnswer {
    return this.pressed(action, (reminder) => ({ card: reminderCard({ ...reminder, choosing: true }) }))
  }

  /** A length of time chosen: this session's threshold from now on, and this wait's, counted from now. */
  threshold(action: CardAction): CardAnswer {
    const minutes = argument(action.value, 'minutes')
    if (typeof minutes !== 'number') return {}
    return this.pressed(action, (reminder) => {
      const { sessionId } = reminder.session
      const failed = this.write(sessionId, `${String(minutes)}m`)
      if (failed !== undefined) return failed
      const ms = minutes * 60_000
      this.keep(sessionId, { ...reminder.wait, sent: 0, later: reminder.now + ms })
      return this.answer(reminder, `这个会话改成等 ${minutesText(ms)}提醒，这一次从现在算起`)
    })
  }

  /** What a press on the live card of a session comes to; a card that is live no more is closed. */
  private pressed({ value, cardId }: CardAction, press: (reminder: Reminder) => CardAnswer): CardAnswer {
    const id = argument(value, 'sessionId')
    const sessionId = typeof id === 'string' ? id : ''
    const session = this.parts.ctx.use(sessions).get(sessionId)
    const wait = this.waitOf(sessionId)
    if (!this.admitted(sessionId)) return { card: pastCard(undefined, NOT_IN_FEISHU) }
    if (session === undefined || wait === undefined || !isLive(wait, cardId))
      return { card: pastCard(session, GOES_ON) }
    return press({
      session,
      wait: { ...wait, card: cardId },
      takenOver: this.takenOver(sessionId),
      now: this.parts.clock.now(),
    })
  }

  private answer(reminder: Reminder, said: string): CardAnswer {
    return { toast: { kind: 'success', text: said }, card: reminderCard({ ...reminder, said }) }
  }

  /**
   * Writes the session's own threshold to config.yaml; what to answer when that is refused. The reload it queues
   * replaces this generation, so what follows a press is done before anything is awaited.
   */
  private write(sessionId: string, value: string): CardAnswer | undefined {
    const path = ['reminder', 'per_session', sessionId]
    const written = this.parts.ctx.use(config).update([{ path, value }])
    return written.ok ? undefined : { toast: { kind: 'error', text: `没改成：${written.reason}` } }
  }

  private arm(ms: number, first = false): void {
    this.cancel = this.parts.clock.setTimeout(() => {
      void this.tick(first)
    }, ms)
  }

  /** One check of everything, the next armed once it is over; the `first` also looks at the cards still out. */
  private async tick(first: boolean): Promise<void> {
    let reached = true
    try {
      reached = await this.checkAll(first)
    } catch (error) {
      if (!this.stopped) this.parts.log.write('error', 'idle-reminder.check-failed', { error })
    }
    if (!this.stopped) this.arm(reached ? TICK_MS : RETRY_MS)
  }

  /** Whether Feishu was reached for all there was to send. */
  private async checkAll(first: boolean): Promise<boolean> {
    let reached = true
    for (const { key, value } of this.parts.store.list()) {
      if (this.stopped) return true
      if (key.startsWith(CLOSE)) await this.put(key, value as Card)
      else if (!(await this.check(key.slice(WAIT.length), first))) reached = false
    }
    return reached
  }

  /**
   * Reminds of the session's wait when it is due. Its transcript has the last word: what was said in it since, while
   * the bridge was not there to see it, began another wait. False when Feishu was not reached.
   */
  private async check(sessionId: string, first: boolean): Promise<boolean> {
    const session = this.parts.ctx.use(sessions).get(sessionId)
    const wait = this.waitOf(sessionId)
    if (session === undefined || wait === undefined) return true
    if (!this.admitted(sessionId)) {
      this.end(sessionId, wait, NOT_IN_FEISHU)
      return true
    }
    if (this.placeOf(sessionId) === undefined) return true
    const looked = first && wait.card !== null
    return looked || this.due(session, wait) ? this.checkDue(session, wait) : true
  }

  /** `check` of a wait that is due, or whose card is to be looked at. */
  private async checkDue(session: Session, wait: Wait): Promise<boolean> {
    const { sessionId } = session
    const history = await this.parts.ctx.use(sessions).history(sessionId, null)
    if (this.stopped || !same(wait, this.waitOf(sessionId))) return true
    const current = this.caughtUp(sessionId, wait, lastAt(history))
    if (!this.due(session, current)) return true
    if (worthless(current, history)) {
      this.parts.store.delete(`${WAIT}${sessionId}`)
      return true
    }
    return this.remind(session, { ...current, ...latestTurn(current, history) })
  }

  /** The wait, begun again at `at`, the last thing in its transcript, when that came after its start or its reminder. */
  private caughtUp(sessionId: string, wait: Wait, at: number | undefined): Wait {
    if (at === undefined || at <= (wait.remindedAt ?? wait.since)) return wait
    if (wait.card !== null) this.close(sessionId, wait.card, GOES_ON)
    const begun = { ...newWait(wait, at), ending: this.endingOf(sessionId) }
    this.keep(sessionId, begun)
    return begun
  }

  /**
   * Sends the reminder. That it did is kept before, so that a generation that takes over meanwhile, a setting changed,
   * does not send it again; and taken back when Feishu was not reached, which is false.
   */
  private async remind(session: Session, wait: Wait): Promise<boolean> {
    const now = this.parts.clock.now()
    const { sessionId } = session
    const sent = wait.sent + 1
    const reminded: Wait = { ...wait, sent, remindedAt: now, takenAt: null, later: null, card: null }
    const card = reminderCard({ session, wait: reminded, takenOver: this.takenOver(sessionId), now })
    this.keep(sessionId, reminded)
    try {
      const messageId = await this.send(sessionId, card)
      if (!this.stopped) this.landed(sessionId, reminded, messageId ?? null, wait.card)
      return true
    } catch (error) {
      if (this.stopped) return true
      this.parts.log.write('warn', 'idle-reminder.not-sent', { session: sessionId, error })
      if (refused(error)) this.landed(sessionId, reminded, null, wait.card)
      else this.missed(sessionId, reminded, wait)
      return refused(error)
    }
  }

  /** Feishu was not reached with `reminded`: the wait is as it was `before`; its card is closed when it ended meanwhile. */
  private missed(sessionId: string, reminded: Wait, before: Wait): void {
    if (same(reminded, this.waitOf(sessionId))) this.keep(sessionId, before)
    else if (before.card !== null) this.close(sessionId, before.card, GOES_ON)
  }

  /** The wait `reminded` has the card `card` in place of `before`; unless it ended meanwhile, which closes both. */
  private landed(sessionId: string, reminded: Wait, card: string | null, before: string | null): void {
    const goesOn = same(reminded, this.waitOf(sessionId))
    if (goesOn) this.keep(sessionId, { ...reminded, card })
    if (before !== null) this.close(sessionId, before, goesOn ? AGAIN : GOES_ON)
    if (card !== null && !goesOn) this.close(sessionId, card, GOES_ON)
  }

  /** Whether Feishu may be told of the session (`security.dirs`); not of one the core does not know. */
  private admitted(sessionId: string): boolean {
    const known = this.parts.ctx.use(sessions)
    const session = known.get(sessionId)
    return session !== undefined && known.admits(session.cwd)
  }

  /**
   * Where the session's reminders go: its topic when it is taken over, else the main chat; undefined for none yet, and
   * for a session Feishu must not be told of. Asked again as a reminder is sent.
   */
  private placeOf(sessionId: string): Binding | { readonly user: string } | undefined {
    if (!this.admitted(sessionId)) return undefined
    if (this.takenOver(sessionId)) return this.parts.ctx.use(bindings).get(sessionId)
    const user = this.parts.config.security.allowlist[0]
    return user === undefined ? undefined : { user }
  }

  /** Sends `card` there: its message ID; undefined when there is nowhere to send it. */
  private async send(sessionId: string, card: Card): Promise<string | undefined> {
    const service = this.parts.ctx.use(feishu)
    const place = this.placeOf(sessionId)
    if (place === undefined) return undefined
    if ('user' in place) return (await service.send(place, { card })).messageId
    return (await service.reply(place.rootMessageId, place.chatId, { card }, { inThread: true })).messageId
  }

  private due(session: Session, wait: Wait): boolean {
    const at = dueAt(wait, this.thresholdOf(session), this.parts.config.reminder)
    return at !== undefined && at <= this.parts.clock.now()
  }

  private thresholdOf(session: Session) {
    const { config: read, home } = this.parts
    return thresholdOf(session, this.takenOver(session.sessionId), read.reminder, home)
  }

  private takenOver(sessionId: string): boolean {
    return this.parts.ctx.use(takeover).get(sessionId)?.enabled === true
  }

  private waitOf(sessionId: string): Wait | undefined {
    return asWait(this.parts.store.get(`${WAIT}${sessionId}`))
  }

  private keep(sessionId: string, wait: Wait): void {
    this.parts.store.set(`${WAIT}${sessionId}`, { ...wait })
  }

  private end(sessionId: string, wait: Wait, why: string): void {
    this.parts.store.delete(`${WAIT}${sessionId}`)
    if (wait.card !== null) this.close(sessionId, wait.card, why)
  }

  /** Has the card `messageId` say `why` it no longer holds, with no button; a check tries again what Feishu missed. */
  private close(sessionId: string, messageId: string, why: string): void {
    const key = `${CLOSE}${messageId}`
    const session = this.admitted(sessionId) ? this.parts.ctx.use(sessions).get(sessionId) : undefined
    const card = pastCard(session, why)
    this.parts.store.set(key, card)
    void this.put(key, card)
  }

  private async put(key: string, card: Card): Promise<void> {
    const { ctx, store, log } = this.parts
    try {
      await ctx.use(feishu).patch(key.slice(CLOSE.length), card)
    } catch (error) {
      if (this.stopped) return
      log.write('warn', 'idle-reminder.not-closed', { error, detail: { key } })
      if (!refused(error)) return
    }
    if (!this.stopped) store.delete(key)
  }
}

/**
 * Whether `cardId` is the card of the wait's last reminder. When the plugin was replaced while that was on its way, no
 * card is written down: one pressed is it.
 */
function isLive({ card, remindedAt, takenAt }: Wait, cardId: string): boolean {
  return card === cardId || (card === null && remindedAt !== null && takenAt === null)
}

/** Whether the wait is as it was when it was read. */
function same(before: Wait, now: Wait | undefined): boolean {
  return JSON.stringify(before) === JSON.stringify(now)
}

/** The latest turn as the reminder shows it: the start of what Claude said last, and how the turn ended. */
function latestTurn({ ending }: Wait, history: History | undefined): Pick<Wait, 'answer' | 'ending'> {
  const answer = excerpt(latestAnswer(history) ?? '', ANSWER_LENGTH)
  return { answer: answer === '' ? null : answer, ending: ending ?? history?.ended ?? null }
}

/** An idle session nobody waits on: nothing was ever answered in it, or an old conversation was only opened again. */
function worthless(wait: Wait, history: History | undefined): boolean {
  if (wait.state !== 'idle' || wait.sent > 0 || history === undefined) return false
  if (latestAnswer(history) === undefined) return true
  const at = lastAt(history)
  return wait.later === null && wait.takenAt === null && at !== undefined && wait.since - at > OLD_MS
}
