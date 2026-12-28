// What the person sees in Feishu of each message (spec §4.4 "在哪里提示", "会话正忙时的小卡片", §11.4). One function,
// `settle`, brings a message's card in line with the core's row as it stands when it runs: it closes a card the message
// has moved on from, posts or renews the small card of one that waits, with its mark, and posts the notice of one that
// did not run. So it does not matter which event asked for it, or whether one was missed: every event, the start and
// the connection coming back only ask for it again. The messages are settled one at a time each, and never in a hook's
// handler, whose queue Feishu being slow would hold up for the other plugins.

import {
  type BindingsService,
  type Clock,
  type DeliveryService,
  type Inbound,
  type InboundService,
  type PluginLog,
  type Session,
  type SessionsService,
  type StuckCommand,
} from '../../host/contract.ts'
import type { Card, FeishuService } from '../feishu/contract.ts'
import { ANSWERED } from './answer.ts'
import { answerCard, lineCard, noticeCard, printedBy, resultCard, waitingCard } from './cards.ts'
import { CHOICE } from './choose.ts'
import { became } from './command.ts'
import { awaitsPick, sentOffline } from './contract.ts'
import { type Shown, ShownCards, stands } from './shown.ts'
import { guarded, isHandedIn, personWait, WAITING, waits, whyOf } from './words.ts'

/** The mark on a message that waits: "稍等" (docs/research/feishu-recall-and-reaction.md). */
export const MARK = 'OneSecond'

/**
 * How long a message handed to an idle session, or waiting for something short, waits before its card is shown: most
 * run at once, and a card that comes and goes says nothing.
 */
export const GRACE_MS = 3_000

/** What a message waits for that is said at once: a session being resumed, or opened. */
const AT_ONCE: ReadonlySet<Inbound['waitingFor']> = new Set(['resume', 'spawn'])

export interface NoticeParts {
  readonly clock: Clock
  readonly log: PluginLog
  readonly shown: ShownCards
  /** The person whose main chat takes what has no topic; undefined before the computer is paired. */
  readonly user: string | undefined
  readonly feishu: FeishuService
  readonly inbound: InboundService
  readonly delivery: DeliveryService
  readonly sessions: SessionsService
  readonly bindings: BindingsService
}

/** What the card of a message that waits says. */
interface WaitLine {
  readonly text: string
  readonly atOnce: boolean
  readonly offer: 'discard' | 'now' | null
}

/** The key of the grace of a message once it is handed in. */
function handed(key: string): string {
  return `${key}>`
}

/** Whether a turn of the conversation runs, not only an agent in the background. */
function runsTurn(session: Session | undefined): boolean {
  return session?.state === 'busy' && session.promptId !== null
}

/** What a message waits for that the terminal may not have yet. */
function queued(waitingFor: Inbound['waitingFor']): WaitLine {
  const text = waitingFor === null ? '排队中' : WAITING[waitingFor]
  return { text, atOnce: AT_ONCE.has(waitingFor), offer: 'discard' }
}

/** What a prompt waits for that the terminal has. */
function handedIn(session: Session | undefined): WaitLine {
  if (runsTurn(session)) return { text: 'Claude 做完手头这一步就看到', atOnce: false, offer: 'now' }
  const text = session?.state === 'waiting' ? `${personWait(session.waitingFor)}，处理完它就看到` : '正在交给 Claude'
  return { text, atOnce: false, offer: null }
}

export class Notices {
  private readonly parts: NoticeParts
  /** What is being settled of each message, and what waits behind it. */
  private readonly tails = new Map<string, Promise<void>>()
  /** The messages whose GRACE_MS runs, each with what cancels it, or has passed (undefined). */
  private readonly graces = new Map<string, (() => void) | undefined>()

  constructor(parts: NoticeParts) {
    this.parts = parts
  }

  /** Settles `key` once what was asked for before is done. A failure is logged: the next event asks again. */
  ask(key: string): void {
    const tail = (this.tails.get(key) ?? Promise.resolve()).then(async () => this.settled(key))
    this.tails.set(key, tail)
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key)
    })
  }

  /** Settles every message of the session that still waits: how many are before it, or what it waits for, changed. */
  askWaiting(sessionId: string): void {
    for (const row of this.parts.delivery.queue(sessionId)) if (waits(row)) this.ask(row.key)
  }

  /** Settles whatever may have been missed: at the start, and once Feishu is reached again. */
  askAll(): void {
    for (const key of this.parts.shown.keys()) this.ask(key)
    for (const { sessionId } of this.parts.sessions.all()) {
      this.askWaiting(sessionId)
      for (const row of this.parts.inbound.list(sessionId, 'delivered'))
        if (row.noticeCard === null && resultCard(row) !== undefined) this.ask(row.key)
    }
    this.parts.inbound.replayNotices()
  }

  /** The card `cardId` became the header card of a session: what a message said on it is told in the topic. */
  askOn(cardId: string): void {
    const { shown } = this.parts
    for (const key of shown.keys()) if (shown.get(key)?.cardId === cardId) this.ask(key)
  }

  /** A message recalled too late (spec §4.4 "撤回即取消"). */
  alreadySent(key: string): Promise<void> {
    return this.say(key, '这句话已经发出，撤回不影响执行。')
  }

  /** The terminal has been running a message long (spec §4.4 "M6 加的行"). */
  stuck({ key, elapsedMs }: StuckCommand): Promise<void> {
    const minutes = String(Math.floor(elapsedMs / 60_000))
    // A prompt lets those behind it in; only a slash command has to run alone.
    const kept = this.parts.inbound.get(key)?.kind === 'slash' ? '话' : '斜杠命令'
    return this.say(key, `终端还没执行完上一条（已 ${minutes} 分钟）。它执行完之前，后面的${kept}都等着。`)
  }

  /** Stops the timers. */
  stop(): void {
    for (const cancel of this.graces.values()) cancel?.()
    this.graces.clear()
  }

  private async settled(key: string): Promise<void> {
    try {
      await this.settle(key)
    } catch (error) {
      this.parts.log.write('warn', 'notice.failed', { error, detail: { key } })
    }
  }

  private async settle(key: string): Promise<void> {
    const { inbound, shown } = this.parts
    const row = inbound.get(key)
    if (row === undefined) {
      shown.delete(key)
      return
    }
    const card = await this.unmarked(key)
    if (!waits(row)) this.forgetGrace(key)
    if (card !== undefined && !stands(card, row)) await this.close(card, row)
    const old = shown.get(key)?.cardId
    const wasHeader = this.isHeader(old)
    await this.tell(key)
    // Only now that it was told elsewhere: until then the card is how a later start knows that it was not. One that
    // became a header card only as this was told is asked about again (`askOn`), its mark still to be taken off.
    if (wasHeader && shown.get(key)?.cardId === old) shown.delete(key)
  }

  /** The card the message `key` has; its mark is taken off once that is the header card of a session. */
  private async unmarked(key: string): Promise<Shown | undefined> {
    const card = this.parts.shown.get(key)
    if (card?.reactionId == null || !this.isHeader(card.cardId)) return card
    await this.unmark(key, card.reactionId)
    const left = { ...card, reactionId: null }
    this.parts.shown.set(key, left)
    return left
  }

  /**
   * Has the person know of the message `key` as it stands, unless they do. What stood on the form's card when that became the header
   * card of the session it opened (spec §15.1) is painted over, and told again: this plugin writes nothing there.
   */
  private async tell(key: string): Promise<void> {
    const row = this.parts.inbound.get(key)
    if (row === undefined) return
    const card = this.parts.shown.get(key)
    if (waits(row)) await this.wait(row, this.isHeader(card?.cardId) ? undefined : card)
    else if (row.noticeCard !== null && !this.isHeader(row.noticeCard)) return
    else if (isNoticed(row)) await this.notify(row)
    else await this.tellResult(row)
  }

  /** Whether the topic of a session is under the card `cardId`. */
  private isHeader(cardId: string | undefined): boolean {
    return cardId !== undefined && this.parts.bindings.byRoot(cardId) !== undefined
  }

  /**
   * Closes the card `row` has moved on from, and takes its mark off. A message that waited and was taken back, by the
   * person or as the turn was interrupted, is told of on that very card; anything else gets a notice of its own, which
   * the phone shows.
   */
  private async close(card: Shown, row: Inbound): Promise<void> {
    const { bindings, feishu, shown } = this.parts
    if (card.reactionId !== null) await this.unmark(row.key, card.reactionId)
    // Asked only now: it may have become one as the mark was taken off.
    if (this.isHeader(card.cardId)) return
    if (row.state === 'rejected' && row.reason?.code === 'interrupted') {
      await feishu.patch(card.cardId, noticeCard(row))
      this.record(row, card.cardId)
      return
    }
    const topic = card.cardId === row.originCard ? bindings.get(row.sessionId ?? '') : undefined
    await feishu.patch(card.cardId, lineCard(row, closing(card, row), topic))
    shown.delete(row.key)
    if (row.state === 'discarded') this.parts.inbound.setNotice(row, card.cardId)
  }

  /** Shows that `row` waits, and for what: a card and a mark at first, the card alone renewed after. */
  private async wait(row: Inbound, card: Shown | undefined): Promise<void> {
    const { feishu, shown } = this.parts
    const line = this.lineOf(row)
    const now = { state: row.state, attempt: row.attempt, line: line.text }
    const made = waitingCard(row, line.text, line.offer)
    if (card !== undefined) {
      if (card.line === line.text && card.attempt === row.attempt) return
      // Most are in at once: a card that says so for a moment, and then that it ran, says nothing.
      if (isHandedIn(row) && !this.gracePassed(row)) return
      await feishu.patch(card.cardId, made)
      shown.set(row.key, { ...card, ...now })
      return
    }
    if (!line.atOnce && !this.gracePassed(row)) return
    const cardId = await this.post(row, made)
    if (cardId === undefined) return
    shown.set(row.key, { cardId, ...now, reactionId: null })
    const reactionId = await this.mark(row.key)
    shown.set(row.key, { cardId, ...now, reactionId })
  }

  /**
   * What `row` waits for, the button its card has, and whether to say so at once: that a slash command waits for a turn
   * or for what is before it, a resume, or a new session. A prompt waits for no turn: the terminal takes it.
   */
  private lineOf(row: Inbound): WaitLine {
    if (row.state === 'queued') return queued(row.waitingFor)
    const session = this.parts.sessions.get(row.sessionId ?? '')
    return isHandedIn(row) ? handedIn(session) : this.handedOut(row, session)
  }

  /** What `row` waits for that the terminal was not seen to take. */
  private handedOut(row: Inbound, session: Session | undefined): WaitLine {
    const ahead = this.parts.delivery.queue(row.sessionId ?? '').findIndex(({ key }) => key === row.key)
    const isSlash = row.kind === 'slash'
    const line = (text: string, atOnce: boolean): WaitLine => ({ text, atOnce, offer: 'discard' })
    if (ahead > 0) return line(`排队中，前面还有 ${String(ahead)} 条`, isSlash)
    if (session?.state === 'waiting') return line(`${personWait(session.waitingFor)}，处理完就发送`, true)
    if (isSlash && runsTurn(session)) return line('排队中，等当前回合结束', true)
    return line('排队中，等终端来取', false)
  }

  /**
   * Whether GRACE_MS passed since this was first asked of `row`, counted anew once it is handed in; the first time starts
   * it, which settles the message again.
   */
  private gracePassed(row: Inbound): boolean {
    const [key, other] = isHandedIn(row) ? [handed(row.key), row.key] : [row.key, handed(row.key)]
    this.endGrace(other)
    if (this.graces.has(key)) return this.graces.get(key) === undefined
    const cancel = this.parts.clock.setTimeout(() => {
      this.graces.set(key, undefined)
      this.ask(row.key)
    }, GRACE_MS)
    this.graces.set(key, cancel)
    return false
  }

  private forgetGrace(key: string): void {
    this.endGrace(key)
    this.endGrace(handed(key))
  }

  private endGrace(key: string): void {
    this.graces.get(key)?.()
    this.graces.delete(key)
  }

  /**
   * Tells the person that `row` did not run, or may not have. One the person took back themselves before it had a card
   * is only recorded as told: they know. A command answered without the terminal gets its answer.
   */
  private async notify(row: Inbound): Promise<void> {
    if (isVetoed(row, ANSWERED)) return this.answer(row)
    const { inbound, log } = this.parts
    if (row.state === 'discarded') {
      inbound.setNotice(row, row.key)
      return
    }
    const { key, sessionId, state, reason, result } = row
    const forOthers = this.isInGroup(row) ? guarded(row) : undefined
    if (forOthers !== undefined) await this.tellAlone(row, lineCard(row, whyOf(row)))
    const cardId = await this.post(row, noticeCard(forOthers ?? row))
    log.write('info', 'notice.posted', { detail: { key, sessionId, state, reason, result } })
    if (cardId !== undefined) this.record(row, cardId)
  }

  /**
   * Shows what the command `row` was answered with (answer.ts), asked for as the card goes out: not from the veto, which
   * Feishu being slow would hold up. Nothing when Feishu must not be told of the session any more; with nobody to answer
   * just now, it is asked again as the connection comes back or the bridge starts.
   */
  private async answer(row: Inbound): Promise<void> {
    const { inbound, sessions } = this.parts
    const answer = row.sessionId === null ? undefined : await sessions.answer(row.sessionId, row.text)
    if (row.sessionId === null || !this.isShown(row.sessionId)) {
      inbound.setNotice(row, row.key)
      return
    }
    const cardId = answer === undefined ? undefined : await this.postOwn(row, answerCard(answer, row.sessionId))
    if (cardId !== undefined) inbound.setNotice(row, cardId)
  }

  /**
   * Shows what a slash command did, unless it opened a turn, which shows itself. Nothing when the topic has gone on to
   * another conversation, as after a `/clear`: that is told of there already; nor when Feishu must not be told of the
   * session.
   */
  private async tellResult(row: Inbound): Promise<void> {
    const { inbound } = this.parts
    if (resultCard(row) === undefined || row.sessionId === null) return
    const said = this.isShown(row.sessionId) ? await this.whatItDid(row) : undefined
    // Asked again: the transcript took a moment to read.
    if (said === undefined || !this.isShown(row.sessionId)) {
      inbound.setNotice(row, row.key) // Done with: it is not to come up should the session get a topic again.
      return
    }
    const cardId = said.isOwn ? await this.postOwn(row, said.card) : await this.post(row, said.card)
    if (cardId !== undefined) inbound.setNotice(row, cardId)
  }

  /** The card of what the slash command `row` did; undefined when it opened a turn. */
  private async whatItDid(row: Inbound): Promise<{ readonly card: Card; readonly isOwn: boolean } | undefined> {
    const done = await became(row, this.parts.sessions, this.parts.clock)
    if (done.turn) return undefined
    const card = resultCard(row, done.printed)
    return card && { card, isOwn: printedBy(row, done.printed) !== '' }
  }

  /** Whether others read what is told of `row`: its session's topic is in a group, or the card of its request is. */
  private isInGroup({ sessionId, spawn }: Inbound): boolean {
    const { bindings, feishu } = this.parts
    const topic = sessionId === null ? undefined : bindings.get(sessionId)
    return topic === undefined ? spawn?.shared === true : feishu.isGroup(topic.chatId)
  }

  /**
   * Posts `card`, what a command said of the session or the account; from a group it goes to the one-to-one chat, and
   * the topic is told so.
   */
  private async postOwn(row: Inbound, card: Card): Promise<string | undefined> {
    if (!this.isInGroup(row)) return this.post(row, card)
    await this.tellAlone(row, card)
    return this.post(row, lineCard(row, '结果发在单聊里了。'))
  }

  /** Sends `card` about `row` to the one-to-one chat, once however often it is tried. */
  private async tellAlone({ key, attempt }: Inbound, card: Card): Promise<void> {
    const { feishu, user } = this.parts
    if (user !== undefined) await feishu.send({ user }, { card }, { uuid: `own-${key}-${String(attempt)}` })
  }

  /** Whether the session has a topic, and Feishu may be told of it. */
  private isShown(sessionId: string): boolean {
    const { bindings, sessions } = this.parts
    const session = sessions.get(sessionId)
    const hidden = session !== undefined && !sessions.admits(session.cwd)
    return !hidden && bindings.get(sessionId) !== undefined
  }

  /** `cardId` is the notice of `row` as it stands: the core's to know, and the plugin's to close later. */
  private record(row: Inbound, cardId: string): void {
    const { state, attempt } = row
    this.parts.shown.set(row.key, { cardId, state, attempt, line: null, reactionId: null })
    this.parts.inbound.setNotice(row, cardId)
  }

  /** Posts a line about the message `key`; a failure is logged. */
  private async say(key: string, line: string): Promise<void> {
    const row = this.parts.inbound.get(key)
    if (row === undefined) return
    try {
      await this.post(row, lineCard(row, line))
    } catch (error) {
      this.parts.log.write('warn', 'notice.failed', { error, detail: { key } })
    }
  }

  /**
   * Posts `card` about `row` where the person looks for it (spec §4.4 "在哪里提示"): in its session's topic; with none,
   * in place of the card it came from; else in the main chat. Resolves with its message ID; undefined when nobody is
   * paired.
   */
  private async post(row: Inbound, card: Card): Promise<string | undefined> {
    const { originCard, sessionId } = row
    const { bindings, feishu, user } = this.parts
    const topic = sessionId === null ? undefined : bindings.get(sessionId)
    if (topic !== undefined)
      return (await feishu.reply(topic.rootMessageId, topic.chatId, { card }, { inThread: true })).messageId
    if (originCard !== null && !this.isHeader(originCard)) {
      await feishu.patch(originCard, card)
      // Become the header card meanwhile, it shows that again: this goes in the topic.
      return this.isHeader(originCard) ? this.post(row, card) : originCard
    }
    return user === undefined ? undefined : (await feishu.send({ user }, { card })).messageId
  }

  /** Marks the message `key` as waiting; null when it is no message of Feishu's, or Feishu does not take it, which the card makes up for. */
  private async mark(key: string): Promise<string | null> {
    if (key.startsWith('spawn:') || key.startsWith(CHOICE)) return null
    try {
      return await this.parts.feishu.react(key, MARK)
    } catch (error) {
      this.parts.log.write('info', 'notice.no-mark', { error, detail: { key } })
      return null
    }
  }

  /** Takes the mark off; a message recalled may not have it any more. */
  private async unmark(key: string, reactionId: string): Promise<void> {
    try {
      await this.parts.feishu.unreact(key, reactionId)
    } catch (error) {
      this.parts.log.write('info', 'notice.no-mark', { error, detail: { key } })
    }
  }
}

/** Whether this plugin kept `row` from the session, giving `why`. */
function isVetoed({ reason }: Inbound, why: string): boolean {
  return reason?.code === 'vetoed' && reason.text === why
}

/** Whether `row` stands where this plugin tells the person: `main-chat` tells of a pick, `catchup` of what came offline. */
function isNoticed(row: Inbound): boolean {
  return NOTICED.includes(row.state) && !awaitsPick(row) && !sentOffline(row)
}

const NOTICED: readonly Inbound['state'][] = ['rejected', 'dropped', 'failed', 'unknown', 'discarded']

/** What a card says once its message moved on to `row` as it stands; a form's card its session's topic is not under, that it is there. */
export function closing({ cardId, line, attempt }: Pick<Shown, 'cardId' | 'line' | 'attempt'>, row: Inbound): string {
  if (row.state === 'discarded') return line === null ? '好，不再发送。' : '已取消，不会执行。'
  if (line === null) return row.attempt > attempt ? '已重新发送。' : '后来查明，这句话已经执行了。'
  if (row.state === 'unknown') return '不确定执行了没有，见新的提示。'
  if (row.state !== 'submitting' && row.state !== 'delivered') return '没有执行，原因见新的提示。'
  return cardId === row.originCard ? '新会话开好了，回复在它的话题里。' : '已发送。'
}
