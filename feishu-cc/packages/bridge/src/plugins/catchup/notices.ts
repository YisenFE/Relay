// The notice of what was sent while the computer was offline (spec §13.3): one card for each topic, and one for the main
// chat, that lists the messages and when they were sent. They come as the core says it did not run them, be it that a
// round pulled them or that Feishu sent them again; a card waits until no more came for a while and no round runs. The
// core keeps which message was told of (`noticeCard`), so that a restart tells what was not told, and nothing twice.

import { type Inbound, momentOf } from '../../host/contract.ts'
import { card, markdown, plain } from '../../ui/card.ts'
import type { Card } from '../feishu/contract.ts'
import { quote } from '../inbound/cards.ts'
import { sentOffline } from '../inbound/contract.ts'
import { refused } from '../render/sheet.ts'
import type { RoundParts } from './rounds.ts'

/** How long after the last message a card is sent. */
export const SETTLE_MS = 3000

/** How long after Feishu could not be reached a card is tried again. */
export const RETRY_MS = 30_000

/** How many messages a card lists, the latest: a card holds 30 KB (spec §10.4). */
export const LISTED = 30

export class OfflineNotices {
  private readonly parts: RoundParts
  /** Whether a round runs, which may bring more. */
  private readonly pulling: () => boolean
  /** The messages to tell of. */
  private readonly keys = new Set<string>()
  private telling: boolean
  private cancel: (() => void) | undefined

  constructor(parts: RoundParts, pulling: () => boolean) {
    this.parts = parts
    this.pulling = pulling
    this.telling = false
    this.cancel = undefined
  }

  add(key: string): void {
    this.keys.add(key)
    this.later(SETTLE_MS)
  }

  stop(): void {
    this.cancel?.()
  }

  private later(ms: number): void {
    if (this.parts.signal.aborted) return
    this.cancel?.()
    this.cancel = this.parts.clock.setTimeout(() => {
      if (this.telling || this.pulling()) this.later(SETTLE_MS)
      else void this.tell()
    }, ms)
  }

  /** Tells of every message not told of yet, a card for each place. */
  private async tell(): Promise<void> {
    this.telling = true
    const { bindings, inbound } = this.parts
    const rows = [...this.keys]
      .flatMap((key) => inbound.get(key) ?? [])
      .filter((row) => sentOffline(row) && row.noticeCard === null)
      .toSorted((a, b) => a.createTime - b.createTime)
    this.keys.clear()
    const topicOf = ({ sessionId }: Inbound) => (sessionId === null ? undefined : bindings.get(sessionId)?.sessionId)
    for (const [sessionId, own] of Map.groupBy(rows, topicOf)) await this.tellIn(sessionId, own)
    this.telling = false
  }

  /** One card for `rows`, in the topic of `sessionId` or, with none, in the main chat. */
  private async tellIn(sessionId: string | undefined, rows: readonly Inbound[]): Promise<void> {
    const { clock, inbound, log } = this.parts
    try {
      const cardId = await this.post(sessionId, offlineCard(rows, clock.now()))
      for (const row of rows) inbound.setNotice(row, cardId)
      log.write('info', 'offline.told', { detail: { sessionId: sessionId ?? null, messages: rows.length } })
    } catch (error) {
      this.notTold(error, rows)
    }
  }

  /** `rows` could not be told of: tried again later, unless Feishu refused the card; the next start asks once more. */
  private notTold(error: unknown, rows: readonly Inbound[]): void {
    if (this.parts.signal.aborted) return
    this.parts.log.write('warn', 'offline.not-told', { error, detail: { messages: rows.length } })
    if (refused(error)) return
    for (const { key } of rows) this.keys.add(key)
    this.later(RETRY_MS)
  }

  private async post(sessionId: string | undefined, made: Card): Promise<string> {
    const { bindings, feishu, user } = this.parts
    const topic = sessionId === undefined ? undefined : bindings.get(sessionId)
    if (topic !== undefined)
      return (await feishu.reply(topic.rootMessageId, topic.chatId, { card: made }, { inThread: true })).messageId
    if (user === undefined) throw new Error('nobody is paired, so there is no main chat')
    return (await feishu.send({ user }, { card: made })).messageId
  }
}

/** The card that lists `rows`, oldest first, as of `now`. */
export function offlineCard(rows: readonly Inbound[], now: number): Card {
  const count = String(rows.length)
  const left = rows.length - LISTED
  const lines = rows.slice(-LISTED).map((row) => `${momentOf(row.createTime, now)} ${plain(quote(row))}`)
  if (left > 0) lines.unshift(`更早的 ${String(left)} 条没有列出`)
  const why = `下面 ${count} 条是电脑离线时发的，没有执行。还需要的话，请重新发送。`
  return card([markdown(why), markdown(lines.join('\n'))], {
    title: '电脑离线时发的话没有执行',
    tone: 'orange',
    summary: `电脑离线时发的 ${count} 条没有执行`,
  })
}
