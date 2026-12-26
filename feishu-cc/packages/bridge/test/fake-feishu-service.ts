// The fake `feishu` service (spec §8.9 "测试", M5 ticket 32): what a plugin under test reaches in place of the `feishu`
// plugin, with no Feishu, no SDK and no keychain. The fixture `feishu` of test/fixtures/fake-feishu-plugins/
// (FAKE_FEISHU_ROOT) provides it: named as the real plugin is, publishing its two hooks, listing its deps and providing
// its service, so that a test puts that root in the plugin roots and a plugin that uses the service or subscribes to
// feishu.connection or feishu.inbound runs as it is. One per test file, as a module is; feishu-world.ts's world()
// resets it.
//
// It records every call of its actions, and of a stream's handle, in order (`taken`), and each does by default what the
// real plugin does against Feishu, on Feishu's side as the local fake Feishu keeps it too (`side`, fake-feishu-side.ts):
// a message sent or replied gets an ID, its chat and its topic; a patch goes out one at a time per message, a newer
// frame of its merge key replacing the one of that key that waits, which resolves superseded; a stream makes a card
// entity, sends the message that shows it, and hands back a handle whose writes and closes, done in the order they
// came, make the card show what they carry; an upload reads its file and gets a key; a download saves the resource
// Feishu's side serves into the attachment cache, named as the plugin names it; history pages through the messages
// Feishu's side holds. A call first checks its arguments as the plugin does (a TypeError, before anything else). A test
// makes the next calls of an action come to what it queues (`next`): a value, an error (a FeishuError of any kind;
// `refuse` makes the one the plugin makes of Feishu's refusal with a code), or a promise it settles when it likes; or it
// holds the next call (`hold`) until it lets it go, the call then doing what it does by default. A card over Feishu's
// 30 KB is refused too-large, as Feishu's side refuses it.
//
// It simulates what comes from Feishu through the latest generation of its fixture, by the plugin's own code: a
// person's message of a one-to-one chat handed to the core's entry (receive.ts, `handOn`: inbound.claim, and the reply
// to a message that paired the computer), a group's message told to feishu.inbound (receive.ts, `publish`), a click on
// a card button handed to inbound.click and answered as the plugin answers Feishu (clicks.ts, `clickCard`), and a change
// of the connection told to feishu.connection (connection.ts, `announce`). It tells feishu.connection nothing by
// itself, reports no status, and has no send queue: no bucket but a patch's, no rate, no priority, no retry and no
// stop; `transient` and `stopped` come only when a test queues them.

import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Attachment, Claimed, FactoryInput, Json, Message, Withdrawn } from '../src/host/contract.ts'
import { PAGE_SIZE } from '../src/plugins/feishu/actions.ts'
import { isObject, refusal } from '../src/plugins/feishu/api.ts'
import { Attachments, extensionOf } from '../src/plugins/feishu/attachments.ts'
import { changes, entityCard, streamingCard } from '../src/plugins/feishu/cardkit.ts'
import { clickCard, clickMenu } from '../src/plugins/feishu/clicks.ts'
import { announce } from '../src/plugins/feishu/connection.ts'
import type {
  Card,
  ConnectionChange,
  FeishuService,
  GroupMessage,
  HistoryPage,
  Patched,
  Replied,
  Sent,
  StreamHandle,
} from '../src/plugins/feishu/contract.ts'
import { messageIdOf, SEGMENT, uuidOf } from '../src/plugins/feishu/messages.ts'
import type { CardResponse, FeishuCtx, IntakeParts } from '../src/plugins/feishu/plugin.ts'
import { withdrawn } from '../src/plugins/feishu/recall.ts'
import { handOn, publish } from '../src/plugins/feishu/receive.ts'
import { replier } from '../src/plugins/feishu/replied.ts'
import { Streaming } from '../src/plugins/feishu/stream.ts'
import { bytesOf } from './fake-feishu-http.ts'
import { FeishuSide, type ListQuery, type Posted, Refused } from './fake-feishu-side.ts'

/** The root of the fixture that provides the fake `feishu` service. */
export const FAKE_FEISHU_ROOT = fileURLToPath(new URL('fixtures/fake-feishu-plugins/', import.meta.url))

/** The actions of the `feishu` service, and the two of a stream's handle. */
export type Action = keyof FeishuService | 'write' | 'close'

/** What each action resolves with. */
export interface Values {
  readonly send: Sent
  readonly reply: Replied
  readonly patch: Patched
  readonly stream: StreamHandle
  readonly upload: string
  readonly download: string
  readonly react: string
  readonly unreact: undefined
  readonly history: HistoryPage
  readonly write: undefined
  readonly close: undefined
}

/** What a test makes a call come to: a value it resolves with, an error it rejects with, or a promise it follows. */
export type Outcome<T> = T | Error | Promise<T>

/** A call of an action as it came, its arguments as they were given; a call of a stream's handle names its card. */
export interface Call {
  readonly action: Action
  readonly args: readonly unknown[]
  readonly cardId?: string
}

/** A person's message of a one-to-one chat: who sent it, and what else the test sets; the rest takes a default. */
export interface MessageFields {
  readonly sender: string
  /** By default `om_in_<n>`. */
  readonly messageId?: string
  /** By default the one-to-one chat of the bot and the sender (FeishuSide, chatOf). */
  readonly chatId?: string
  /** By default null: the main chat. */
  readonly threadId?: string | null
  /** By default now, on the generation's clock. */
  readonly createTime?: number
  /** By default the latest `connected` the test simulated; else a minute before the message, so that it is live. */
  readonly connectedAt?: number
  readonly text?: string
  readonly attachments?: readonly Attachment[]
}

/** A group's message: who sent it, and what else the test sets; the rest takes a default, its chat `oc_group`. */
export type GroupFields = Omit<MessageFields, 'connectedAt'>

/** A click on a card button: who clicked, the message that shows the card, and the button's value (spec §8.7). */
export interface Click {
  readonly operator: string
  readonly messageId: string
  readonly value: Json
  /** What the form the button submits holds, by the name of each field; none for any other button. */
  readonly form?: Readonly<Record<string, Json>>
}

/** What a generation's stream and download reach: its attachment cache, and its record of the cards that stream. */
interface Reach {
  readonly attachments: Attachments
  readonly streaming: Streaming
}

/** One generation of the fixture, through which the fake reaches the core: its `ctx`, and its intake's parts. */
interface Generation {
  readonly ctx: FeishuCtx
  readonly parts: IntakeParts
}

/** What a test queued for the next call of an action: what it comes to, or a hold until the test lets it go. */
type Queued = { readonly outcome: unknown } | { readonly until: Promise<undefined> }

/** How a stream's handle has its fake do a write or a close, once `after`, the handle's call before, settled. */
type Handled = (action: 'write' | 'close', args: readonly Card[], after: Promise<unknown>) => Promise<undefined>

/** A message's patches, as its bucket sends them: one out at a time, a newer frame of a merge key replacing a waiting one. */
class Lane {
  private busy: boolean
  private readonly waiting: { readonly key: string; readonly go: (turn: boolean) => void }[]

  constructor() {
    this.busy = false
    this.waiting = []
  }

  /** Resolves true once the frame of the merge key `key` goes out; false when a newer frame of its key replaced it. */
  turn(key: string): Promise<boolean> {
    if (!this.busy) {
      this.busy = true
      return Promise.resolve(true)
    }
    const replaced = this.waiting.findIndex((frame) => frame.key === key)
    if (replaced !== -1) this.waiting.splice(replaced, 1)[0]?.go(false)
    const { promise, resolve } = Promise.withResolvers<boolean>()
    this.waiting.push({ key, go: resolve })
    return promise
  }

  /** The frame out is done: the first that waits goes. */
  done(): void {
    const next = this.waiting.shift()
    if (next === undefined) this.busy = false
    else next.go(true)
  }
}

/** A stream's handle as the fake hands it back: each write and close recorded at once, and done after the one before. */
class FakeStream implements StreamHandle {
  readonly messageId: string
  readonly cardId: string
  private readonly handled: Handled
  /** The handle's latest call. */
  private last: Promise<unknown>

  constructor(messageId: string, cardId: string, handled: Handled) {
    this.messageId = messageId
    this.cardId = cardId
    this.handled = handled
    this.last = Promise.resolve()
  }

  write(card: Card): Promise<void> {
    return this.next('write', [card])
  }

  close(card?: Card): Promise<void> {
    return this.next('close', card === undefined ? [] : [card])
  }

  private next(action: 'write' | 'close', args: readonly Card[]): Promise<undefined> {
    const done = this.handled(action, args, this.last)
    this.last = done
    return done
  }
}

/** The fake `feishu` service: what was called, what Feishu's side holds, and what the test makes come. */
export class FakeFeishuService {
  /** Feishu's side: what reached it, and what it serves. A new one at each reset. */
  side: FeishuSide
  /** Every call, in order. */
  readonly taken: Call[]
  private readonly queued: Map<Action, Queued[]>
  /** The patches of each message, by its ID. */
  private readonly lanes: Map<string, Lane>
  /** The latest generation of the fixture; none before its setup() ran. */
  private generation: Generation | undefined
  /** How the latest generation tells feishu.replied. */
  private replied: ReturnType<typeof replier> | undefined
  /** When the connection last came up, as the test simulated it; none before. */
  private connectedAt: number | undefined
  /** How many messages the test simulated, which name the ones it gave no ID. */
  private received: number

  constructor() {
    this.side = new FeishuSide()
    this.taken = []
    this.queued = new Map()
    this.lanes = new Map()
    this.generation = undefined
    this.connectedAt = undefined
    this.received = 0
  }

  /** Forgets every call, outcome, generation and connection, with a new Feishu's side. */
  reset(): void {
    this.side = new FeishuSide()
    this.taken.length = 0
    this.queued.clear()
    this.lanes.clear()
    this.generation = undefined
    this.connectedAt = undefined
    this.received = 0
  }

  /** The next calls of `action`, one each, come to `outcomes`, in order, before it does what it does by default again. */
  next<A extends Action>(action: A, ...outcomes: Outcome<Values[A]>[]): void {
    this.queue(
      action,
      outcomes.map((outcome) => ({ outcome })),
    )
  }

  /**
   * The next call of `action` is refused by Feishu with `code`, and `msg` when given: it rejects with the FeishuError the
   * plugin makes of that refusal (api.ts, `refusal`), of kind `streaming` for 200810, `too-large` for 200860 and
   * `permanent` for any other.
   */
  refuse(action: Action, code: number, msg?: string): void {
    this.queue(action, [{ outcome: refusal(400, msg === undefined ? { code } : { code, msg }) }])
  }

  /** Holds the next call of `action` until the function this returns is called; it then does what it does by default. */
  hold(action: Action): () => void {
    const { promise, resolve } = Promise.withResolvers<undefined>()
    this.queue(action, [{ until: promise }])
    return () => {
      resolve(undefined)
    }
  }

  /** The arguments of each call of `action`, in order. */
  calls(action: Action): (readonly unknown[])[] {
    return this.taken.filter((call) => call.action === action).map((call) => call.args)
  }

  /**
   * The `feishu` service as one generation of the fixture provides it, with the generation's own attachment cache and
   * record of the cards that stream (stream.ts, Streaming); the fake simulates what comes from Feishu through this
   * generation from now on.
   */
  bind(ctx: FeishuCtx, { cacheDir, clock, log, store }: FactoryInput<'feishu'>): FeishuService {
    const reach: Reach = { attachments: new Attachments(cacheDir, clock, log), streaming: new Streaming(clock) }
    const actions: FeishuService = {
      send: (...args) => this.send(args),
      reply: (...args) => this.reply(args),
      patch: (...args) => this.patch(args),
      stream: (...args) => this.stream(reach, args),
      upload: (...args) => this.upload(args),
      download: (...args) => this.download(reach, args),
      react: (...args) => this.react(args),
      unreact: (...args) => this.unreact(args),
      history: (...args) => this.history(args),
    }
    const streaming = (messageId: string): boolean => reach.streaming.has(messageId)
    this.generation = { ctx, parts: { clock, log, store, actions, streaming } }
    this.replied = replier(ctx, clock, log)
    return actions
  }

  /**
   * A person's message of a one-to-one chat, handed to the core's entry as the plugin hands one (receive.ts, `handOn`):
   * inbound.claim called at once; a message that paired the computer, or tried to, replied to through the generation's
   * actions. Resolves with what claim answered; rejects as it threw.
   */
  message(fields: MessageFields): Promise<Claimed> {
    const { ctx, parts } = this.bound()
    const createTime = fields.createTime ?? parts.clock.now()
    const message: Message = {
      ...this.read(fields, createTime),
      connectedAt: fields.connectedAt ?? this.connectedAt ?? createTime - 60_000,
    }
    return handOn(ctx, parts, message)
  }

  /** The service as the latest generation provides it, for a test to do what a plugin beside the one it is of does. */
  service(): FeishuService {
    return this.bound().parts.actions as FeishuService
  }

  /** A person recalls the message `messageId`, handed to the core as the plugin hands a recall (recall.ts). */
  recall(messageId: string): Withdrawn {
    const { ctx, parts } = this.bound()
    return withdrawn(ctx, parts, messageId)
  }

  /** A group's message, told to feishu.inbound as the plugin tells one (receive.ts, `publish`); settles once it was. */
  group(fields: GroupFields): Promise<void> {
    const { ctx, parts } = this.bound()
    const message: GroupMessage = this.read({ chatId: 'oc_group', ...fields }, fields.createTime ?? parts.clock.now())
    return publish(ctx, parts, message)
  }

  /**
   * A click on a card button, handed to inbound.click and answered as the plugin answers Feishu's card callback
   * (clicks.ts, `clickCard`): resolves with that answer; undefined for none.
   */
  click({ operator, messageId, value, form }: Click): Promise<CardResponse | undefined> {
    const { ctx, parts } = this.bound()
    const callback = {
      operator: { open_id: operator },
      action: { tag: 'button', value, ...(form === undefined ? {} : { form_value: form }) },
      context: { open_message_id: messageId },
    }
    return clickCard(ctx, parts, callback)
  }

  /**
   * A click by `operator` on the item `eventKey` of the bot's menu, made at `createTime` (now by default), handed to
   * inbound.menu as the plugin hands one (clicks.ts, `clickMenu`).
   */
  menu(operator: string, eventKey: string, createTime = this.bound().parts.clock.now()): Promise<void> {
    const { ctx, parts } = this.bound()
    this.received += 1
    const event = {
      event_id: `ev_menu_${String(this.received)}`,
      create_time: String(createTime),
      operator: { operator_id: { open_id: operator } },
      event_key: eventKey,
    }
    return clickMenu(ctx, parts, event, this.connectedAt ?? createTime - 60_000)
  }

  /** The connection changed: told to feishu.connection as the plugin tells it (connection.ts, `announce`). */
  connection(change: ConnectionChange): Promise<void> {
    const { ctx, parts } = this.bound()
    if (change.state === 'connected') this.connectedAt = change.at
    return announce(ctx, parts.clock, parts.log, change)
  }

  private queue(action: Action, items: readonly Queued[]): void {
    this.queued.set(action, [...(this.queued.get(action) ?? []), ...items])
  }

  /** The latest generation; the test fails when the fixture has not started. */
  private bound(): Generation {
    assert.ok(this.generation, 'the fake feishu service is bound: its fixture has started')
    return this.generation
  }

  /** The fields of a simulated message, with their defaults, placed on Feishu's side. */
  private read(fields: GroupFields, createTime: number): GroupMessage {
    this.received += 1
    const message = {
      messageId: fields.messageId ?? `om_in_${String(this.received)}`,
      sender: fields.sender,
      chatId: fields.chatId ?? this.side.chatOf(fields.sender),
      threadId: fields.threadId ?? null,
      createTime,
      text: fields.text ?? '',
      attachments: fields.attachments ?? [],
    }
    this.side.place(message.messageId, message.chatId, message.threadId)
    return message
  }

  private record(action: Action, args: readonly unknown[], cardId?: string): void {
    this.taken.push(cardId === undefined ? { action, args } : { action, args, cardId })
  }

  /**
   * What a call of `action` that passed its checks comes to: what the test queued for it, or what `own` does, at once or
   * once the test lets it go. Feishu's side refusing is the FeishuError the plugin makes of it.
   */
  private async settle<T>(action: Action, own: () => T | Promise<T>): Promise<T> {
    const queued = this.queued.get(action)?.shift()
    if (queued !== undefined && 'outcome' in queued) {
      const outcome = queued.outcome as Outcome<T>
      if (outcome instanceof Error) throw outcome
      return await outcome
    }
    if (queued !== undefined) await queued.until
    try {
      return await own()
    } catch (error) {
      if (error instanceof Refused) throw refusal(400, { code: error.code, msg: error.message })
      throw error
    }
  }

  private async send(args: Parameters<FeishuService['send']>): Promise<Sent> {
    this.record('send', args)
    const [target, content, { uuid = randomUUID() } = {}] = args
    const checked = uuidOf('send', uuid)
    return this.settle('send', () => this.side.send(target, content, checked))
  }

  /** A reply reaches Feishu's side; one put into a topic is told to feishu.replied, as the plugin tells it (replied.ts). */
  private put(...args: Parameters<FeishuSide['reply']>): Posted {
    const posted = this.side.reply(...args)
    const { messageId, threadId } = posted
    if (threadId !== null) this.replied?.({ messageId, threadId })
    return posted
  }

  private async reply(args: Parameters<FeishuService['reply']>): Promise<Replied> {
    this.record('reply', args)
    const [messageId, , content, { inThread = false, uuid = randomUUID() } = {}] = args
    const replied = messageIdOf('reply', messageId)
    const checked = uuidOf('reply', uuid)
    return this.settle('reply', () => {
      const posted = this.put(replied, content, inThread, checked)
      return { messageId: posted.messageId, chatId: posted.chatId ?? null, threadId: posted.threadId }
    })
  }

  /**
   * Called at once, a patch goes out when its message's lane is free, after those before it; a newer one of its merge
   * key, the message's ID unless the caller gives one, replaces it while it waits, and it resolves superseded.
   */
  private async patch(args: Parameters<FeishuService['patch']>): Promise<Patched> {
    this.record('patch', args)
    const [messageId, card, { coalesce = messageId } = {}] = args
    const lane = this.lane(messageIdOf('patch', messageId))
    if (!(await lane.turn(coalesce))) return 'superseded'
    try {
      return await this.settle('patch', (): Patched => {
        this.side.patch(messageId, card)
        return 'sent'
      })
    } finally {
      lane.done()
    }
  }

  private lane(messageId: string): Lane {
    const lane = this.lanes.get(messageId) ?? new Lane()
    this.lanes.set(messageId, lane)
    return lane
  }

  /**
   * A card entity of `card` in streaming mode, and the message that shows it, sent or replied as `to` says; the card
   * streams from then on (Streaming), and the handle writes it.
   */
  private async stream(reach: Reach, args: Parameters<FeishuService['stream']>): Promise<StreamHandle> {
    this.record('stream', args)
    const [to, card, { uuid = randomUUID() } = {}] = args
    const checked = uuidOf('stream', uuid)
    if ('reply' in to) messageIdOf('stream', to.reply)
    return this.settle('stream', () => {
      const cardId = this.side.create(streamingCard(card))
      const content = { card: entityCard(cardId) }
      const { messageId } =
        'reply' in to
          ? this.put(to.reply, content, to.inThread === true, checked)
          : this.side.send(to, content, checked)
      reach.streaming.open(messageId)
      return new FakeStream(messageId, cardId, (action, cards, after) =>
        this.handled(reach, { messageId, cardId }, action, cards, after),
      )
    })
  }

  /**
   * A write or a close of the stream of `ids`, recorded now and done once `after` settled: the card entity shows the
   * card it carries, in streaming mode; a close then turns streaming off. The record of the cards that stream follows
   * as the plugin's does (stream.ts, Entity.took): a whole card written, or a text written while the card did not stream
   * (the plugin turns streaming on again first), turns it on; a close, off.
   */
  private async handled(
    reach: Reach,
    ids: { readonly messageId: string; readonly cardId: string },
    action: 'write' | 'close',
    cards: readonly Card[],
    after: Promise<unknown>,
  ): Promise<undefined> {
    this.record(action, cards, ids.cardId)
    await Promise.allSettled([after])
    return this.settle(action, () => {
      const entity = this.side.entity(ids.cardId)
      const [card] = cards
      if (card !== undefined) {
        const calls = changes(entity.card, streamingCard(card))
        const opens = calls.some((call) => call.kind === 'card') || (calls.length > 0 && !entity.streaming)
        entity.replace(streamingCard(card))
        if (opens) reach.streaming.open(ids.messageId)
      }
      if (action === 'close') {
        entity.configure({ streaming_mode: false })
        reach.streaming.close(ids.messageId)
      }
      return undefined
    })
  }

  /** Reads the file at `path` first, rejecting as the file system says, as the plugin does before any request. */
  private async upload(args: Parameters<FeishuService['upload']>): Promise<string> {
    this.record('upload', args)
    const [path, kind] = args
    await readFile(path)
    return this.settle('upload', () => this.side.upload(kind))
  }

  /**
   * After a sweep of the attachment cache, saves the resource Feishu's side serves into it as the plugin does
   * (attachments.ts): `<message ID>/<key><extension>`. Any answer but 200 is Feishu's refusal.
   */
  private async download(reach: Reach, args: Parameters<FeishuService['download']>): Promise<string> {
    this.record('download', args)
    const [messageId, key] = args
    if (!SEGMENT.test(messageId) || !SEGMENT.test(key))
      throw new TypeError(`download: not a Feishu ID and key: ${messageId}, ${key}`)
    reach.attachments.sweep()
    return this.settle('download', () => {
      const reply = this.side.resource(messageId, key)
      const status = reply.status ?? 200
      if (status !== 200) throw refusal(status, isObject(reply.json) ? reply.json : undefined)
      const headers = Object.fromEntries(Object.entries(reply.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
      return reach.attachments.save(messageId, `${key}${extensionOf(headers)}`, bytesOf(reply))
    })
  }

  private async react(args: Parameters<FeishuService['react']>): Promise<string> {
    this.record('react', args)
    const [messageId, emoji] = args
    const id = messageIdOf('react', messageId)
    return this.settle('react', () => this.side.react(id, emoji))
  }

  private async unreact(args: Parameters<FeishuService['unreact']>): Promise<void> {
    this.record('unreact', args)
    const [messageId, reactionId] = args
    const id = messageIdOf('unreact', messageId)
    await this.settle('unreact', () => {
      this.side.unreact(id, reactionId)
      return undefined
    })
  }

  /**
   * A page of PAGE_SIZE messages, as the plugin asks Feishu for one (actions.ts, `history`): a chat's from `since` on,
   * in whole seconds, oldest first; a topic's newest first. The cursor is the offset of the next page, as Feishu's
   * page_token is on Feishu's side.
   */
  private async history(args: Parameters<FeishuService['history']>): Promise<HistoryPage> {
    this.record('history', args)
    const [source, cursor] = args
    return this.settle('history', () => {
      const from = Number(cursor ?? 0)
      const asked: ListQuery =
        'thread' in source
          ? { container: 'thread', id: source.thread, start: 0, descending: true, size: PAGE_SIZE, from }
          : {
              container: 'chat',
              id: source.chat,
              start: Math.floor(source.since / 1000) * 1000,
              descending: false,
              size: PAGE_SIZE,
              from,
            }
      const { items, more } = this.side.page(asked)
      return { messages: items, cursor: more ? String(from + PAGE_SIZE) : null }
    })
  }
}

/** The fake `feishu` service of this test file. */
export const fakeService = new FakeFeishuService()
