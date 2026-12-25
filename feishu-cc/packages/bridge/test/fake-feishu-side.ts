// Feishu's side, as both fakes of Feishu keep it (spec §8.9 "测试", M5 ticket 32): the local fake Feishu's open API half
// (fake-feishu-http.ts), which the real plugin reaches over HTTP, and the fake `feishu` service
// (fake-feishu-service.ts), which a plugin under test reaches in its place. One model, so that a test reads what
// reached Feishu the same way whichever of the two it runs against, as the contract tests do (feishu-contract.test.ts):
// the messages the bot sent and replied, each in its chat and topic; the cards put in place of sent ones; the card
// entities of CardKit; the files uploaded; the resources Feishu serves; and the messages its list API pages through.
//
// What Feishu does with them is modelled as its documents say (2026-12-16), as far as a test of the plugins meets it:
// a message to a user goes to the one-to-one chat of the bot and that user; a reply goes in the topic of the message it
// replies to, or starts one with that message first when asked to (reply_in_thread); a card entity is refused when its
// card is over 30 KB (200860), its requests each carry a sequence greater than any before on it (300317 for one that is
// not), and its text is written only while it streams (300309). Where the documents give no code the fake still has to
// refuse with one: an element a card does not have, or a request it cannot read, is refused as an invalid parameter
// (10002). Not modelled: deduplication by uuid, the time a card streams before Feishu turns it off by itself, the
// messages the bot sent in the list API's pages, and any limit of rate or size of messages.

import type { Json } from '../src/host/contract.ts'
import { isObject, type JsonObject } from '../src/plugins/feishu/api.ts'
import type { Card, Content, Sent, Target, UploadKind } from '../src/plugins/feishu/contract.ts'
import type { Reply } from './fake-feishu-http.ts'

/** The most JSON a card takes, in bytes: 30 KB, as Feishu's documents give its limit (spec §8.8). */
export const CARD_LIMIT = 30 * 1024

/** Feishu's answer to a resource it does not hold. */
export const MISSING_RESOURCE: Reply = { status: 400, json: { code: 234003, msg: 'File not in msg.' } }

/** Feishu's code for a parameter it cannot take, which the fakes give for any request they cannot read. */
export const INVALID_PARAM = 10002

/** Feishu refusing a request, with its code and its message: each fake answers it as Feishu would. */
export class Refused extends Error {
  readonly code: number

  constructor(code: number, msg: string) {
    super(msg)
    this.code = code
  }
}

/** A message the bot sent or replied, as it reached Feishu. */
export interface Posted {
  readonly messageId: string
  /** Its chat; undefined for a reply to a message Feishu's side was not told of. */
  readonly chatId: string | undefined
  /** Its topic; null for a message of no topic. */
  readonly threadId: string | null
  /** The message it replied to; undefined for one sent. */
  readonly replyTo: string | undefined
  /** What it holds, as the caller of the `feishu` service gave it. */
  readonly content: Content
  readonly uuid: string
}

/** A card put in place of a sent message's card (`patch`), as it reached Feishu. */
export interface CardUpdate {
  readonly messageId: string
  readonly card: Card
}

/** What the list API is asked for: whose messages, from when, in which order, and which of them. */
export interface ListQuery {
  /** A topic's messages, by its thread_id, or a chat's, by its chat_id. */
  readonly container: 'thread' | 'chat'
  readonly id: string | null
  /** A chat's messages from this time on, in ms; a topic's are filtered by no time. */
  readonly start: number
  /** Newest first, or else oldest first. */
  readonly descending: boolean
  /** How many, from the `from`-th of those found. */
  readonly size: number
  readonly from: number
}

/** A page of the list API: its messages, and whether more follow them. */
export interface ListPage {
  readonly items: readonly JsonObject[]
  readonly more: boolean
}

/** Where a message is: its chat, when known, and its topic. */
interface Place {
  readonly chatId: string | undefined
  readonly threadId: string | null
}

/**
 * A card entity of CardKit: the card it shows, which is in streaming mode while its config's streaming_mode is true, and
 * the sequence of the latest request on it.
 */
export class CardEntity {
  private shown: JsonObject
  private spent: number

  constructor(card: JsonObject) {
    this.shown = fitted(card)
    this.spent = 0
  }

  /** The card it shows. */
  get card(): JsonObject {
    return this.shown
  }

  /** Whether it streams: what its card's config says. */
  get streaming(): boolean {
    const config = this.shown['config']
    return isObject(config) && config['streaming_mode'] === true
  }

  /** The sequence of the latest request on it that was checked; 0 before the first. */
  get sequence(): number {
    return this.spent
  }

  /**
   * Checks the `sequence` of a request on it: refused unless it is a positive int32 (10002) greater than any before
   * (300317), and spent once checked, whether the request is then taken or refused.
   */
  spend(sequence: Json | undefined): void {
    if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 1 || sequence > 2 ** 31 - 1)
      throw new Refused(INVALID_PARAM, 'invalid param: sequence')
    if (sequence <= this.spent)
      throw new Refused(300317, 'The sequence number for operating on the card did not increment consecutively')
    this.spent = sequence
  }

  /** It shows `card` instead, its config and its streaming mode included. */
  replace(card: JsonObject): void {
    this.shown = fitted(card)
  }

  /** The text element `element` holds `content` instead: only while it streams (300309). */
  text(element: string, content: string): void {
    if (!this.streaming) throw new Refused(300309, 'Card streaming closed')
    const found = { value: false }
    const card = rewrite(this.shown, element, content, found)
    if (!found.value || !isObject(card)) throw new Refused(INVALID_PARAM, `invalid param: no element ${element}`)
    this.shown = fitted(card)
  }

  /** Its config takes the fields of `config`, the others left as they were. */
  configure(config: JsonObject): void {
    const old = this.shown['config']
    this.shown = { ...this.shown, config: { ...(isObject(old) ? old : {}), ...config } }
  }
}

/** Feishu's side of the bot's app, as the fakes keep it. */
export class FeishuSide {
  /** Every message the bot sent or replied, in order. */
  readonly posted: Posted[] = []
  /** Every card put in place of a sent message's, in order. */
  readonly updates: CardUpdate[] = []
  /** The card entities, by ID. */
  readonly cards = new Map<string, CardEntity>()
  /** The bot's reactions on messages now, by reaction ID: the message and the emoji. */
  readonly reactions = new Map<string, { readonly messageId: string; readonly emoji: string }>()
  /** What Feishu serves of a message's resources, by `<message ID>/<key>`; one it does not hold is refused. */
  readonly resources = new Map<string, Reply>()
  /** The messages the list API pages through, each a message item as Feishu's list API gives it. */
  readonly messages: JsonObject[] = []
  /** Where each message the side knows of is, by its ID. */
  private readonly places = new Map<string, Place>()
  /** How many IDs of messages, topics and card entities the side gave. */
  private given = 0
  /** How many files were uploaded. */
  private uploaded = 0

  /** The chat_id of the one-to-one chat of the bot and the user `user`, by open_id. */
  chatOf(user: string): string {
    return `oc_p2p_${user}`
  }

  /** The message `messageId`, which a person sent, is in the chat `chatId` and the topic `threadId`. */
  place(messageId: string, chatId: string, threadId: string | null): void {
    this.places.set(messageId, { chatId, threadId })
  }

  /** The bot sends `content` to `target`: to a user, in their one-to-one chat. */
  send(target: Target, content: Content, uuid: string): Sent {
    const chatId = 'chat' in target ? target.chat : this.chatOf(target.user)
    const { messageId } = this.post({ chatId, threadId: null, replyTo: undefined, content, uuid })
    return { messageId, chatId }
  }

  /**
   * The bot replies `content` to the message `messageId`: in its topic, when it is in one; else in a topic it starts
   * with that message first, when `inThread`; else in its chat, in no topic.
   */
  reply(messageId: string, content: Content, inThread: boolean, uuid: string): Posted {
    const place = this.places.get(messageId)
    const threadId = place?.threadId ?? (inThread ? this.topic(messageId, place?.chatId) : null)
    return this.post({ chatId: place?.chatId, threadId, replyTo: messageId, content, uuid })
  }

  /** The bot puts `card` in place of the card of the message `messageId`. */
  patch(messageId: string, card: Card): void {
    this.updates.push({ messageId, card })
  }

  /** A card entity made of `card`; refused when the card is over CARD_LIMIT (200860). */
  create(card: JsonObject): string {
    const entity = new CardEntity(card)
    const cardId = this.id('card')
    this.cards.set(cardId, entity)
    return cardId
  }

  /** The card entity `cardId`; refused when there is none (200740). */
  entity(cardId: string): CardEntity {
    const entity = this.cards.get(cardId)
    if (entity === undefined) throw new Refused(200740, 'The card entity does not exist')
    return entity
  }

  /** The key of a file uploaded as `kind`. */
  upload(kind: UploadKind): string {
    this.uploaded += 1
    return `${kind === 'image' ? 'img' : 'file'}_v3_${String(this.uploaded)}`
  }

  /** The bot reacts to the message `messageId` with `emoji`: the reaction's ID, which ends in `==` as Feishu's do. */
  react(messageId: string, emoji: string): string {
    const id = `${this.id('reaction')}==`
    this.reactions.set(id, { messageId, emoji })
    return id
  }

  /** The bot takes its reaction off the message; refused when the message has no such reaction. */
  unreact(messageId: string, reactionId: string): void {
    if (this.reactions.get(reactionId)?.messageId !== messageId)
      throw new Refused(INVALID_PARAM, 'invalid param: reaction_id')
    this.reactions.delete(reactionId)
  }

  /** What Feishu answers to a download of the resource `key` of the message `messageId`. */
  resource(messageId: string, key: string): Reply {
    return this.resources.get(`${messageId}/${key}`) ?? MISSING_RESOURCE
  }

  /**
   * A page of the list API: the messages of the chat (from `start` on, oldest first unless `descending`) or of the topic
   * (a topic is filtered by no time), `size` of them from the `from`-th.
   */
  page({ container, id, start, descending, size, from }: ListQuery): ListPage {
    const sign = descending ? -1 : 1
    const found = this.messages
      .filter((m) =>
        container === 'thread' ? m['thread_id'] === id : m['chat_id'] === id && Number(m['create_time']) >= start,
      )
      .sort((a, b) => sign * (Number(a['create_time']) - Number(b['create_time'])))
    return { items: found.slice(from, from + size), more: from + size < found.length }
  }

  /** A message the bot posted, with an ID of its own. */
  private post(fields: Omit<Posted, 'messageId'>): Posted {
    const posted = { messageId: this.id('om_bot'), ...fields }
    this.posted.push(posted)
    this.places.set(posted.messageId, { chatId: posted.chatId, threadId: posted.threadId })
    return posted
  }

  /** A topic started with the message `root` first, which is in it from then on. */
  private topic(root: string, chatId: string | undefined): string {
    const threadId = this.id('omt_bot')
    this.places.set(root, { chatId, threadId })
    return threadId
  }

  /** A new ID with `prefix`. */
  private id(prefix: string): string {
    this.given += 1
    return `${prefix}_${String(this.given)}`
  }
}

/** `card`; refused when its JSON is over CARD_LIMIT (200860). */
function fitted(card: JsonObject): JsonObject {
  if (Buffer.byteLength(JSON.stringify(card)) > CARD_LIMIT) throw new Refused(200860, 'Card content exceeds limit.')
  return card
}

/** `node` with the content of each object whose element_id is `element` set to `content`; `found` says if one was. */
function rewrite(node: Json, element: string, content: string, found: { value: boolean }): Json {
  if (isList(node)) return node.map((item) => rewrite(item, element, content, found))
  if (!isObject(node)) return node
  if (node['element_id'] === element) {
    found.value = true
    return { ...node, content }
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, rewrite(value, element, content, found)]))
}

/** Whether a JSON value is a list. */
function isList(value: Json): value is readonly Json[] {
  return Array.isArray(value)
}
