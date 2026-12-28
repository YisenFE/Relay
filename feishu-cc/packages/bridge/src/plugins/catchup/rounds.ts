// The rounds of pulling what was sent while the computer was offline (spec §13.2). One moment is kept in the plugin's
// store, until when nothing was missed (`online`), moved on every BEAT_MS while Feishu is connected. A round reads the
// main chat and the topic of each session taken over from a little before that moment up to when Feishu was reached
// again, and hands each message to the core's entry as one sent offline; the entry knows the ones it has seen, so that
// reading a message twice does nothing. Only a round that read everything moves the moment on: one cut short is done
// again from the start.

import type {
  BindingsService,
  Clock,
  InboundService,
  Json,
  PluginLog,
  SessionsService,
  Store,
  TakeoverService,
} from '../../host/contract.ts'
import { isObject } from '../feishu/api.ts'
import type { FeishuService, HistorySource } from '../feishu/contract.ts'
import { type Normalized, readListed } from '../feishu/normalize.ts'
import { refused } from '../render/sheet.ts'

/** How often the moment is moved on, and how long after a round that failed the next one is. */
export const BEAT_MS = 30_000

/** How far before that moment a round reads: a connection can be dead for minutes before anyone notices. */
export const OVERLAP_MS = 300_000

/** How far back a round reads at most: the core forgets a message 7 days after it was settled (spec §4.2). */
export const WINDOW_MS = 604_800_000

const ONLINE = 'online'
const CHAT = 'chat'

/** Whether Feishu is connected, and since when nothing sent is offline; handed on from generation to generation. */
export interface Link {
  up: boolean
  /** When Feishu was last reached again: what was sent before it, and is not known yet, was sent offline. */
  cutoff: number
}

export interface RoundParts {
  readonly clock: Clock
  readonly log: PluginLog
  readonly store: Store
  /** The person whose main chat is read; undefined before the computer is paired. */
  readonly user: string | undefined
  readonly feishu: FeishuService
  readonly sessions: SessionsService
  readonly bindings: BindingsService
  readonly takeover: TakeoverService
  readonly inbound: InboundService
  /** Aborted once the generation is disposed: nothing is begun after. */
  readonly signal: AbortSignal
}

export class Rounds {
  /** Whether a round runs now. */
  running: boolean
  private readonly parts: RoundParts
  private readonly link: Link
  /** Tells the other plugins that a round read everything. */
  private readonly completed: () => Promise<void>
  /** Whether something may have been missed since the last round that read everything. */
  private behind: boolean
  private lastBeat: number
  private cancel: (() => void) | undefined

  constructor(parts: RoundParts, link: Link, completed: () => Promise<void>) {
    this.parts = parts
    this.link = link
    this.completed = completed
    this.running = false
    this.behind = true
    this.lastBeat = parts.clock.now()
    this.cancel = undefined
  }

  /** The generation runs: the beat starts, and, when Feishu is connected already, what the one before left undone. */
  begin(): void {
    this.schedule()
    if (this.link.up) void this.run()
  }

  /** Feishu was reached again at `cutoff`: a round, or one more after the one that runs. */
  start(cutoff: number): void {
    this.link.cutoff = cutoff
    this.lastBeat = this.parts.clock.now()
    this.behind = true
    void this.run()
  }

  stop(): void {
    this.cancel?.()
  }

  private schedule(): void {
    this.cancel = this.parts.clock.setTimeout(() => {
      this.schedule()
      this.beat()
    }, BEAT_MS)
  }

  /** A beat that comes much too late comes after a sleep, which it must not take for time online. */
  private beat(): void {
    const now = this.parts.clock.now()
    const slept = now - this.lastBeat > 2 * BEAT_MS
    this.lastBeat = now
    if (!this.link.up) return
    if (slept) this.start(now)
    else if (this.running) return
    else if (this.behind) void this.run()
    else this.parts.store.set(ONLINE, now)
  }

  /** A round, unless one runs; and one more when Feishu was reached again meanwhile. */
  private async run(): Promise<void> {
    if (this.running) return
    this.running = true
    const { cutoff } = this.link
    const whole = await this.round(cutoff)
    this.running = false
    if (this.parts.signal.aborted) return
    if (this.link.cutoff !== cutoff) {
      await this.run()
      return
    }
    this.behind = !whole
    if (whole) await this.announce()
  }

  private async announce(): Promise<void> {
    try {
      await this.completed()
    } catch (error) {
      this.parts.log.write('warn', 'catchup.announce-failed', { error })
    }
  }

  /** One round, of what was sent before `cutoff`; whether it read everything. */
  private async round(cutoff: number): Promise<boolean> {
    const { log, store } = this.parts
    const online = store.get(ONLINE)
    let whole = true
    if (typeof online === 'number') {
      const since = Math.max(online - OVERLAP_MS, cutoff - WINDOW_MS)
      for (const source of this.sources(since)) whole = (await this.pull(source, since, cutoff)) && whole
    }
    if (this.parts.signal.aborted || !whole) return false
    store.set(ONLINE, cutoff)
    log.write('info', 'catchup.completed', { detail: { cutoff } })
    return true
  }

  /**
   * What a round reads: the main chat, once its chat_id is known, and the topic of each session taken over in it. Not a
   * group's: Feishu lets the bot read none without `im:message.group_msg`, and in one, what the person says to
   * colleagues is said to no session.
   */
  private sources(since: number): HistorySource[] {
    const { bindings, feishu, sessions, store, takeover, user } = this.parts
    if (user === undefined) return []
    const bound = sessions
      .all()
      .flatMap(({ sessionId }) => bindings.get(sessionId) ?? [])
      .filter(({ chatId }) => !feishu.isGroup(chatId))
    // Each of these topics is in the main chat; its chat_id is kept for when none is left.
    const chat = bound[0]?.chatId ?? store.get(CHAT)
    const topics = bound.filter(({ sessionId }) => takeover.get(sessionId)?.enabled === true)
    const threads = topics.map(({ threadId }) => ({ thread: threadId }))
    if (typeof chat !== 'string') return threads
    store.set(CHAT, chat)
    return [{ chat, since }, ...threads]
  }

  /**
   * Hands the core what `source` holds from `since` to `cutoff`, oldest first; whether the round may go on as if it was
   * read: a source Feishu refuses, such as a topic deleted, is given up, or it would hold every round back.
   */
  private async pull(source: HistorySource, since: number, cutoff: number): Promise<boolean> {
    try {
      const messages = (await this.read(source, since))
        .filter(({ createTime }) => createTime >= since && createTime < cutoff)
        .toSorted((a, b) => a.createTime - b.createTime)
      for (const message of messages) await this.parts.inbound.claim({ ...message, connectedAt: cutoff })
      return true
    } catch (error) {
      if (!this.parts.signal.aborted)
        this.parts.log.write('warn', 'catchup.pull-failed', { error, detail: { ...source } })
      return refused(error)
    }
  }

  /** The person's messages of `source`: a topic, which comes newest first, only as far back as `since`. */
  private async read(source: HistorySource, since: number): Promise<Normalized[]> {
    const found: Normalized[] = []
    let cursor: string | undefined
    for (;;) {
      const page = await this.parts.feishu.history(source, cursor)
      found.push(...page.messages.flatMap((item) => this.message(item)))
      if (page.cursor === null || ('thread' in source && page.messages.some((item) => sentBefore(item, since))))
        return found
      cursor = page.cursor
    }
  }

  /** An item of Feishu's list as a message; none for what no person sent, and, with a line of the log, for one unreadable. */
  private message(item: Json): Normalized[] {
    try {
      const message = readListed(item)
      return message === undefined ? [] : [message]
    } catch (error) {
      this.parts.log.write('warn', 'catchup.unreadable', { error })
      return []
    }
  }
}

/** Whether `item` of Feishu's list, whoever sent it, was sent before `since`. */
function sentBefore(item: Json, since: number): boolean {
  return isObject(item) && Number(item['create_time']) < since
}
