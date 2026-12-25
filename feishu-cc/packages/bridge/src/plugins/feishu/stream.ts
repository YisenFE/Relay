// The `feishu` service's stream (spec §8.8 "`stream` 的句柄"): the handle that writes a CardKit card while it streams,
// its frames in the send queue, and the plugin's record of the cards that are streaming (spec §8.7 "流式卡片").
//
// A write is a frame of the card entity's bucket (spec §8.2), merged by the card: while it waits, a newer write
// replaces it, and the replaced one settles as the newer does. When its turn comes, the frame compares its card with
// the one Feishu shows, as each call Feishu took left it, and sends the calls that brings (cardkit.ts,
// `changes`) one after another, holding the bucket from the first; each request takes the next sequence, a retry's
// too. A call Feishu refuses because the card's streaming is closed turns streaming on again, once a frame, and goes
// again; one refused because a card callback's interaction holds the card (200810) is retried as a temporary failure
// is, which is what Feishu's documents say to do. A call that fails ends its frame: the calls left are not sent, and
// the write rejects with that failure; the calls Feishu took before it are on the card it shows, and the next frame is
// compared with that. What a call wrote that no answer could be trusted for (a timeout, HTTP 5xx) is unknown there, so
// the next frame writes it again. A close is a frame too, whose last call turns streaming off.

import type { Clock } from '../../host/contract.ts'
import { type Api, type ApiRequest, type Judged, judgeJson, STREAMING, type Verdict } from './api.ts'
import {
  type Call,
  callRequest,
  cardBucket,
  changes,
  STREAMING_CLOSED,
  streamingCard,
  unsure,
  written,
} from './cardkit.ts'
import type { Card, FeishuError, Priority, StreamHandle } from './contract.ts'
import { type Frame, MORE, type Place, type SendQueue, SUPERSEDED } from './queue.ts'

/**
 * How long a card streams after it last turned streaming on, unless it is turned off first: Feishu turns it off by
 * itself 10 minutes after (spec §8.7 "流式卡片").
 */
export const STREAMING_MS = 600_000

/**
 * The cards the plugin is streaming (spec §8.7 "流式卡片"), by the ID of the message that shows each, one record per
 * generation of the plugin: a card is streaming from when its stream turned streaming on (the stream made, streaming
 * turned on again, or a whole card written, which carries streaming_mode true) until its stream turns it off, or until
 * STREAMING_MS after it was last turned on, when Feishu has turned it off by itself. The card callbacks ask it (ticket
 * 31): a click on a card that is streaming is answered with a toast alone.
 */
export class Streaming {
  private readonly clock: Clock
  /** Until when each card streams, by its message's ID; an entry whose time is up goes once the record is next read. */
  private readonly until: Map<string, number>

  constructor(clock: Clock) {
    this.clock = clock
    this.until = new Map()
  }

  /** The card of the message `messageId` turned streaming on now: it streams for STREAMING_MS from now. */
  open(messageId: string): void {
    this.live().set(messageId, this.clock.now() + STREAMING_MS)
  }

  /** The card of the message `messageId` turned streaming off. */
  close(messageId: string): void {
    this.until.delete(messageId)
  }

  /** Whether the card of the message `messageId` is streaming now. */
  has(messageId: string): boolean {
    return this.live().has(messageId)
  }

  /** The entries, without those whose time is up: Feishu has turned those cards' streaming off by itself. */
  private live(): Map<string, number> {
    const now = this.clock.now()
    for (const [messageId, until] of this.until) if (until <= now) this.until.delete(messageId)
    return this.until
  }
}

/** The card entity of a stream as its frames share it: the card Feishu shows, the sequence, and the streaming record. */
class Entity {
  /** What `stream` made: the card entity, the message that shows it, and the record of the cards that stream. */
  private readonly made: StreamOf
  /**
   * The card Feishu shows: at first the card the entity was made of, and then as each call Feishu took left it, a text's
   * content written or the whole card in place, whether the rest of its frame went or not; what a call wrote that no
   * answer could be trusted for is unknown (cardkit.ts, `unsure`).
   */
  private shown: Card
  /** The sequence of the latest request on the card entity: 0 before the first. */
  private sequence: number

  constructor(made: StreamOf) {
    this.made = made
    this.shown = made.card
    this.sequence = 0
  }

  /** The calls that make the card show `card`, when one is given, and then turn its streaming off when `closing`. */
  calls(card: Card | undefined, closing: boolean): Call[] {
    const writes = card === undefined ? [] : changes(this.shown, card)
    return closing ? [...writes, { kind: 'mode', streaming: false }] : writes
  }

  /** `call` as a request, with the next sequence. */
  request(call: Call): ApiRequest {
    this.sequence += 1
    return callRequest(this.made.cardId, call, this.sequence)
  }

  /**
   * Feishu took `call`: a text's content or a whole card is on the card it shows from now on; a whole card or the mode
   * turned on has the card stream from now on, and the mode turned off no more (Streaming).
   */
  took(call: Call): void {
    if (call.kind === 'text') {
      this.shown = written(this.shown, call)
      return
    }
    if (call.kind === 'card') this.shown = call.card
    const { streaming, messageId } = this.made
    if (call.kind === 'mode' && !call.streaming) streaming.close(messageId)
    else streaming.open(messageId)
  }

  /**
   * No answer that could be trusted came to `call`, a timeout or HTTP 5xx: Feishu may have taken it or not, so what it
   * wrote is unknown on the card Feishu shows, and the next frame writes it again; a retry that Feishu answers puts it
   * back (`took`). The record of the cards that stream is left as it was.
   */
  doubted(call: Call): void {
    this.shown = unsure(this.shown, call)
  }
}

/** A frame's answer once Feishu took every call it had. */
const DONE: Verdict<'done'> = { kind: 'answer', value: 'done' }

/**
 * One write or close of a stream, as the send queue sends it (queue.ts, Frame): when its turn comes, the calls that
 * make the card show its card, and then the close, sent one after another, the bucket held from the first.
 */
class CardFrame implements Frame<'done'> {
  /** It holds its bucket from its first call to its last (queue.ts, Frame). */
  readonly holds: boolean
  private readonly entity: Entity
  /** The card it makes the card show, in streaming mode; none for a close that writes nothing. */
  private readonly card: Card | undefined
  private readonly closing: boolean
  /** The calls it has left, worked out when its turn first comes. */
  private calls: Call[] | undefined
  /** Whether it has turned the card's streaming on again: once a frame. */
  private reopened: boolean

  constructor(entity: Entity, card: Card | undefined, closing: boolean) {
    this.holds = true
    this.entity = entity
    this.card = card
    this.closing = closing
    this.calls = undefined
    this.reopened = false
  }

  /** Sends its next call: answered MORE while it has calls left, `done` after the last. */
  async attempt(api: Api): Promise<Judged<'done' | typeof MORE>> {
    const calls = (this.calls ??= this.entity.calls(this.card, this.closing))
    const [call] = calls
    if (call === undefined) return DONE
    const verdict = await api.attempt(this.entity.request(call), judgeJson)
    if (verdict.kind === 'answer') return this.took(calls, call)
    if (verdict.kind === 'refused') return this.refused(calls, verdict.error)
    if (verdict.kind === 'transient') this.entity.doubted(call)
    return verdict
  }

  /** Feishu took `call`, the first of `calls`: the next goes, or the frame is done. */
  private took(calls: Call[], call: Call): Verdict<'done' | typeof MORE> {
    this.entity.took(call)
    calls.shift()
    return calls.length > 0 ? { kind: 'answer', value: MORE } : DONE
  }

  /**
   * What Feishu refusing the first of `calls` with `error` comes to: when the card's streaming is closed, streaming
   * turned on first and the call again; when a card callback's interaction holds the card (200810), a temporary failure,
   * retried as the queue retries one (Feishu's documents: wait for the interaction to end, then retry); else the refusal.
   */
  private refused(calls: Call[], error: FeishuError): Verdict<typeof MORE> {
    if (this.closed(error)) return this.reopen(calls)
    if (error.code === STREAMING) return { kind: 'transient', why: error.message }
    return { kind: 'refused', error }
  }

  /** Whether `error` says the card's streaming is closed, before this frame turned it on again. */
  private closed(error: FeishuError): boolean {
    return !this.reopened && STREAMING_CLOSED.includes(Number(error.code))
  }

  /** Streaming goes on again before the call it closed, which then goes again. */
  private reopen(calls: Call[]): Verdict<typeof MORE> {
    this.reopened = true
    calls.unshift({ kind: 'mode', streaming: true })
    return { kind: 'answer', value: MORE }
  }
}

/** What a stream is made of: what `stream` made, and where its frames go. */
export interface StreamOf {
  readonly queue: SendQueue
  readonly streaming: Streaming
  readonly cardId: string
  readonly messageId: string
  /** The card the card entity was made of, in streaming mode: what Feishu shows at first. */
  readonly card: Card
  /** The priority of its frames, in its card entity's bucket. */
  readonly priority: Priority
}

/** The handle `stream` resolves with (contract.ts, StreamHandle). */
export class Stream implements StreamHandle {
  readonly messageId: string
  readonly cardId: string
  private readonly queue: SendQueue
  private readonly entity: Entity
  private readonly place: Place
  /** The promise of the newest frame that carries a card, as its write's caller holds it: a frame it replaced follows it. */
  private newest: Promise<void>

  constructor(made: StreamOf) {
    this.messageId = made.messageId
    this.cardId = made.cardId
    this.queue = made.queue
    this.entity = new Entity(made)
    this.place = { ...cardBucket(made.cardId), priority: made.priority }
    this.newest = Promise.resolve()
  }

  write(card: Card): Promise<void> {
    return this.carry(new CardFrame(this.entity, streamingCard(card), false))
  }

  /**
   * With `card`, a frame merged as a write is, whose last call turns streaming off; without, a frame of that call alone,
   * which goes after every frame before it and replaces none.
   */
  async close(card?: Card): Promise<void> {
    if (card !== undefined) return this.carry(new CardFrame(this.entity, streamingCard(card), true))
    await this.queue.send(new CardFrame(this.entity, undefined, true), this.place)
  }

  /**
   * Queues `frame`, which carries a card, merged by the card: a newer frame that replaces it while it waits is the one
   * whose outcome is its outcome (spec §8.8).
   */
  private carry(frame: CardFrame): Promise<void> {
    const outcome = this.queue.send(frame, { ...this.place, coalesce: this.cardId })
    const settled = outcome.then((value) => (value === SUPERSEDED ? this.newest : undefined))
    this.newest = settled
    return settled
  }
}
