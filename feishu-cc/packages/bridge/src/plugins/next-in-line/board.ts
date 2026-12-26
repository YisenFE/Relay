// Where the queue is shown (spec §12.2): a topic of its own in the one-to-one chat, made once, with one card that is
// changed in place, which no phone rings for. To have it ring the card is sent anew, and the one before it shrinks to a
// line. What was sent is in the plugin's store, by the person, with the key Feishu knows each message by, written down
// before it is sent: a bridge started again goes on with the same topic and sends nothing twice.

import { randomUUID } from 'node:crypto'
import type { Clock, Json, PluginLog, Store } from '../../host/contract.ts'
import type { Topic } from '../../ui/card.ts'
import type { Card, FeishuService } from '../feishu/contract.ts'
import { refused } from '../render/sheet.ts'
import { pastQueue, rootCard } from './cards.ts'

const BOARD = 'board:'
const OLD = 'old:'

/** The card that shows the queue. */
interface Shown {
  /** Feishu's key against sending it twice. */
  readonly uuid: string
  /** Null until it is sent. */
  readonly messageId: string | null
  /** When it was sent, in ms. */
  readonly at: number
  /** What it shows, as JSON. */
  readonly json: string
}

interface Saved {
  readonly uuid: string
  /** The topic's first message; null until it is sent. */
  readonly root: { readonly messageId: string; readonly chatId: string } | null
  readonly threadId: string | null
  readonly card: Shown
}

export interface BoardParts {
  readonly feishu: FeishuService
  readonly store: Store
  readonly clock: Clock
  readonly log: PluginLog
  /** The person whose chat it is. */
  readonly user: string
  /** Aborted once the generation is disposed: its store answers no more. */
  readonly signal: AbortSignal
}

export class Board {
  private readonly parts: BoardParts

  constructor(parts: BoardParts) {
    this.parts = parts
  }

  /** The topic of the queue; undefined before it is there. */
  get topic(): Topic | undefined {
    const { root, threadId } = this.saved()
    return root === null || threadId === null ? undefined : { chatId: root.chatId, threadId }
  }

  /** The next `show` sends the card anew, for the phone to ring. */
  renew(): void {
    const { store } = this.parts
    const saved = this.saved()
    const { messageId, at } = saved.card
    if (messageId !== null) store.set(`${OLD}${messageId}`, at)
    this.keep({ ...saved, card: unsent() })
  }

  /** Has the queue's card show `card`; rejects when Feishu could not be reached. */
  async show(card: Card): Promise<void> {
    await this.shrink()
    const shown = this.saved().card
    const json = JSON.stringify(card)
    if (this.isOver() || (shown.messageId !== null && shown.json === json)) return
    if (shown.messageId !== null && (await this.patched(shown.messageId, card))) {
      this.keep({ ...this.saved(), card: { ...shown, json } })
      return
    }
    if (!this.isOver()) await this.post(card, json)
  }

  /** Puts `card` there; false when Feishu will not have it changed, as after 14 days: a new one is due then. */
  private async patched(messageId: string, card: Card): Promise<boolean> {
    try {
      await this.parts.feishu.patch(messageId, card)
      return !this.isOver()
    } catch (error) {
      if (this.isOver() || !refused(error)) throw error
      this.parts.log.write('warn', 'next-in-line.not-patched', { error })
      this.keep({ ...this.saved(), card: unsent() })
      return false
    }
  }

  /** Sends the card in the topic, which the first one makes. */
  private async post(card: Card, json: string): Promise<void> {
    const { feishu, clock } = this.parts
    const root = this.saved().root ?? (await this.begin())
    if (this.isOver()) return
    const saved = this.saved()
    const options = { inThread: true, uuid: saved.card.uuid } as const
    try {
      const { messageId, threadId } = await feishu.reply(root.messageId, root.chatId, { card }, options)
      if (this.isOver()) return
      this.keep({ ...saved, threadId, card: { ...saved.card, messageId, at: clock.now(), json } })
    } catch (error) {
      // The topic is gone, its first message recalled: the next try makes another. One that never was there is not made
      // over and over.
      if (!this.isOver() && refused(error) && saved.threadId !== null) this.keep(unmade())
      throw error
    }
    if (saved.threadId === null) await this.open(root.messageId)
  }

  private async begin(): Promise<NonNullable<Saved['root']>> {
    const { feishu, user } = this.parts
    const saved = this.saved()
    // Before it is sent: a bridge started again meanwhile sends it with the same key.
    this.keep(saved)
    const root = await feishu.send({ user }, { card: rootCard() }, { uuid: saved.uuid })
    if (!this.isOver()) this.keep({ ...saved, root })
    return root
  }

  /** Gives the first message its way into the topic; the queue does not need it. */
  private async open(messageId: string): Promise<void> {
    const { feishu, log } = this.parts
    try {
      await feishu.patch(messageId, rootCard(this.topic))
    } catch (error) {
      log.write('warn', 'next-in-line.root-not-opened', { error })
    }
  }

  /** Shrinks the cards a newer one was sent for; what Feishu could not be reached with is tried again. */
  private async shrink(): Promise<void> {
    const { feishu, store, clock, log } = this.parts
    for (const { key, value } of store.list()) {
      if (!key.startsWith(OLD)) continue
      try {
        await feishu.patch(key.slice(OLD.length), pastQueue(Number(value), clock.now()))
      } catch (error) {
        if (this.isOver() || !refused(error)) throw error
        log.write('warn', 'next-in-line.not-shrunk', { error })
      }
      if (this.isOver()) return
      store.delete(key)
    }
  }

  /** Whether the generation is over; asked anew after every wait. */
  private isOver(): boolean {
    return this.parts.signal.aborted
  }

  private saved(): Saved {
    return (this.parts.store.get(`${BOARD}${this.parts.user}`) as Saved | undefined) ?? unmade()
  }

  private keep(saved: Saved): void {
    this.parts.store.set(`${BOARD}${this.parts.user}`, saved as unknown as Json)
  }
}

function unmade(): Saved {
  return { uuid: randomUUID(), root: null, threadId: null, card: unsent() }
}

function unsent(): Shown {
  return { uuid: randomUUID(), messageId: null, at: 0, json: '' }
}
