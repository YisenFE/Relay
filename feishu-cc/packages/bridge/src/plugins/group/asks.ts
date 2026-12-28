// What the `group` plugin keeps in its store (spec §15.4):
//   `ask:<card>`     a request of a group, by the card that answers it, which becomes the header card of its session;
//   `took:<message>` a message taken in, so that Feishu sending it again asks nothing twice;
//   `dir:<chat>`     the directory last chosen for the group;
//   `heard:<topic>`  the message the session of the topic was given last, and the one before it, from which on what
//                    others said is new to it; the same for a message sent again.
// Requests, messages and topics untouched for KEPT_MS go as another comes.

import type { Attachment, Store } from '../../host/contract.ts'

/** How long what is kept of a request, a message or a topic stays: 30 days. */
export const KEPT_MS = 2_592_000_000

/** A request: the message that mentioned the bot, outside any session's topic. */
export interface Ask {
  readonly messageId: string
  readonly chatId: string
  /** The topic it was said in; null for one said in the chat itself. */
  readonly threadId: string | null
  /** The topic its card is in. */
  readonly topic: string
  readonly createTime: number
  /** What was asked, without the mention. */
  readonly text: string
  readonly attachments: readonly Attachment[]
  /** Whether its session was asked for. */
  readonly started: boolean
  readonly at: number
}

/** What the session of a topic was given last: the row's key, its message, and the message given before it. */
interface Heard {
  readonly key: string
  readonly messageId: string
  readonly after: string | null
}

export class Asks {
  private readonly store: Store

  constructor(store: Store) {
    this.store = store
  }

  /** Whether `messageId` comes for the first time; it does no more. What is too old at `now` goes. */
  take(messageId: string, now: number): void {
    for (const { key, value } of this.store.list())
      if (/^(ask|took|heard):/.test(key) && now - (value as { at: number }).at > KEPT_MS) this.store.delete(key)
    this.store.set(`took:${messageId}`, { at: now })
  }

  took(messageId: string): boolean {
    return this.store.get(`took:${messageId}`) !== undefined
  }

  get(card: string): Ask | undefined {
    return this.store.get(`ask:${card}`) as Ask | undefined
  }

  set(card: string, ask: Ask): void {
    this.store.set(`ask:${card}`, { ...ask, attachments: ask.attachments.map((one) => ({ ...one })) })
  }

  /** The latest request whose card is in `topic`, with that card. */
  inTopic(topic: string): readonly [card: string, ask: Ask] | undefined {
    const found = this.store
      .list()
      .filter(({ key }) => key.startsWith('ask:'))
      .map(({ key, value }) => [key.slice('ask:'.length), value as Ask] as const)
      .filter(([, ask]) => ask.topic === topic)
    return found.toSorted(([, a], [, b]) => a.at - b.at).at(-1)
  }

  dirOf(chatId: string): string | undefined {
    return this.store.get(`dir:${chatId}`) as string | undefined
  }

  setDir(chatId: string, cwd: string): void {
    this.store.set(`dir:${chatId}`, cwd)
  }

  /**
   * The session of `topic` is given the message `messageId` as the row `key`: the message it was given before, null for
   * none, which is the same when the row is sent again.
   */
  hears(topic: string, key: string, messageId: string, now: number): string | null {
    const last = this.store.get(`heard:${topic}`) as Heard | undefined
    const after = last?.key === key ? last.after : (last?.messageId ?? null)
    this.store.set(`heard:${topic}`, { key, messageId, after, at: now })
    return after
  }
}
