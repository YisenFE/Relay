// Where the queue is shown (spec §12.2): a topic of its own in the one-to-one chat, made once, with one card that is
// changed in place, which no phone rings for. To have it ring the card is sent anew, and the one before it, which shows
// the queue until then, shrinks to a line. What was sent is in the plugin's store, by the person, with the key Feishu
// knows each message by, written down before it is sent: a bridge started again goes on with the same topic and sends
// nothing twice.

import { randomUUID } from 'node:crypto'
import type { Clock, Json, PluginLog, Store } from '../../host/contract.ts'
import type { Topic } from '../../ui/card.ts'
import type { Card, FeishuService } from '../feishu/contract.ts'
import { answeredWith, refused } from '../render/sheet.ts'
import { pastQueue, rootCard } from './cards.ts'

const BOARD = 'board:'
const OLD = 'old:'

/** Feishu's codes for a card that can be changed no more: recalled, deleted, or sent 14 days ago. */
const FIXED = [230011, 230110, 230031]

/** Its codes for a topic nobody can write in any more: the first message recalled, or no such topic. */
const GONE = [230011, 230019]

/** A card there. */
interface Shown {
  readonly messageId: string
  /** When it was sent, in ms. */
  readonly at: number
  /** What it shows, as JSON. */
  readonly json: string
}

/** A card on its way. */
interface Next {
  /** Feishu's key against sending it twice. */
  readonly uuid: string
  /** What it held the first time it was sent, which is what is there if that came through; null before. */
  readonly json: string | null
}

/** The topic's first message. */
interface Root {
  readonly messageId: string
  readonly chatId: string
}

interface Saved {
  readonly uuid: string
  /** The topic's first message; null until it is sent. */
  readonly root: Root | null
  readonly threadId: string | null
  /** Whether the first message has its way into the topic, or is to have none. */
  readonly isOpened: boolean
  /** The card that shows the queue; null while there is none. */
  readonly card: Shown | null
  /** The one to take its place; null while none is to. */
  readonly next: Next | null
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

  /** Whether the card is to be sent anew, for the phone to ring, and was not yet. */
  get isRenewing(): boolean {
    const { card, next } = this.saved()
    return card !== null && next !== null
  }

  /** The card is to be sent anew. */
  renew(): void {
    const saved = this.saved()
    this.keep({ ...saved, next: saved.next ?? unsent() })
  }

  /** The card stays as it is: the person came back before it was sent. */
  forgo(): void {
    if (this.isRenewing) this.keep({ ...this.saved(), next: null })
  }

  /** Has the topic show `card`, in place unless it `rings`; rejects when Feishu could not be reached or refused. */
  async show(card: Card, rings: boolean): Promise<void> {
    if (this.saved().card === null || rings) await this.post(card)
    if (!this.isOver()) await this.update(card)
    if (!this.isOver()) await this.open()
    if (!this.isOver()) await this.shrink()
  }

  /** Has the card there show `card`; one that can be changed no more is followed by a new one. */
  private async update(card: Card): Promise<void> {
    const shown = this.saved().card
    const json = JSON.stringify(card)
    if (shown === null || shown.json === json) return
    try {
      await this.parts.feishu.patch(shown.messageId, card)
      if (!this.isOver()) this.keep({ ...this.saved(), card: { ...shown, json } })
    } catch (error) {
      if (this.isOver() || !answeredWith(error, FIXED)) throw error
      this.parts.log.write('warn', 'next-in-line.card-fixed', { error })
      this.keep({ ...this.saved(), card: null })
      await this.post(card)
    }
  }

  /** Sends the card in the topic, which the first one makes; a topic nobody can write in any more is made again next. */
  private async post(card: Card): Promise<void> {
    const root = this.saved().root ?? (await this.begin())
    if (this.isOver()) return
    try {
      await this.reply(root, card)
    } catch (error) {
      // One that never was there is not made over and over.
      if (!this.isOver() && this.topic !== undefined && answeredWith(error, GONE)) this.keep(unmade())
      throw error
    }
  }

  private async reply(root: Root, card: Card): Promise<void> {
    const { feishu, clock } = this.parts
    const next = this.saved().next ?? unsent()
    const json = next.json ?? JSON.stringify(card)
    this.keep({ ...this.saved(), next: { ...next, json } })
    const options = { inThread: true, uuid: next.uuid } as const
    const { messageId, threadId } = await feishu.reply(root.messageId, root.chatId, { card }, options)
    if (this.isOver()) return
    this.retire()
    this.keep({ ...this.saved(), threadId, card: { messageId, at: clock.now(), json }, next: null })
  }

  private async begin(): Promise<Root> {
    const { feishu, user } = this.parts
    const saved = this.saved()
    // Before it is sent: a bridge started again meanwhile sends it with the same key.
    this.keep(saved)
    const root = await feishu.send({ user }, { card: rootCard() }, { uuid: saved.uuid })
    if (!this.isOver()) this.keep({ ...saved, root })
    return root
  }

  /** A newer card took the place of the one there, which is to shrink. */
  private retire(): void {
    const { card } = this.saved()
    if (card !== null) this.parts.store.set(`${OLD}${card.messageId}`, card.at)
  }

  /** Gives the first message its way into the topic. */
  private async open(): Promise<void> {
    const { root, isOpened } = this.saved()
    if (root === null || isOpened) return
    await this.tidy(root.messageId, rootCard(this.topic))
    if (!this.isOver()) this.keep({ ...this.saved(), isOpened: true })
  }

  /** Shrinks the cards a newer one was sent for. */
  private async shrink(): Promise<void> {
    const { store, clock } = this.parts
    for (const { key, value } of store.list()) {
      if (!key.startsWith(OLD)) continue
      await this.tidy(key.slice(OLD.length), pastQueue(Number(value), clock.now()))
      if (this.isOver()) return
      store.delete(key)
    }
  }

  /** Changes a message the queue does not need: one Feishu refuses stays as it is, else it is to be tried again. */
  private async tidy(messageId: string, card: Card): Promise<void> {
    try {
      await this.parts.feishu.patch(messageId, card)
    } catch (error) {
      if (this.isOver() || !refused(error)) throw error
      this.parts.log.write('warn', 'next-in-line.not-tidied', { error })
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
  return { uuid: randomUUID(), root: null, threadId: null, isOpened: false, card: null, next: null }
}

function unsent(): Next {
  return { uuid: randomUUID(), json: null }
}
