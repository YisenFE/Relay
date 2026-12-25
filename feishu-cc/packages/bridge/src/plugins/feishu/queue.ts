// The send queue (spec §8.2), and the one place where a request of the open API waits and is tried again. A request
// goes as a frame of a bucket (spec §2 "桶"). A bucket sends one request at a time, the next only once the one before
// has come back, and at most `rate` a second; it picks the frame of the highest priority, and of those the one that
// came first. A frame that failed for now keeps its place and goes again once its retry is due, and the bucket waits
// for it if it is still the one picked then; a rate limit stops the whole bucket for as long as Feishu says. One whose
// token Feishu did not take goes again with a new one as the rate allows, once: invalid again, it is refused. A frame
// with a merge key (spec §2 "合并键") replaces the frame of its key that waits in its bucket, and is waited for by
// a frame of its key whose request is out. When the plugin stops, what was not sent is given up (`stopped`).
//
// A direct call (history, downloads, uploads: spec §8.2 "哪些请求进队列") is a bucket of its own, with no rate and
// nothing else in it: it waits for nothing but its own rate limits and retries, and the plugin's stop leaves it be.

import type { Clock } from '../../host/contract.ts'
import { type Api, type ApiRequest, type Judge, type Judged, stillInvalid } from './api.ts'
import { FeishuError, PRIORITIES, type Priority } from './contract.ts'

/** The waits before the three retries of a temporary failure (spec §8.2). */
export const RETRY_MS: readonly number[] = [1000, 2000, 4000]

/** The span over which a bucket's rate counts its sends: a second (spec §8.2 "每秒 5 条"). */
export const RATE_SPAN_MS = 1000

/** A frame's answer when the frame has another request to send (a stream's frame of several calls, spec §8.8). */
export const MORE: unique symbol = Symbol('more')

/** What a frame of a merge key resolves with when a newer frame of its key replaced it (spec §8.2 "合并键"). */
export const SUPERSEDED: unique symbol = Symbol('superseded')

/**
 * What the queue sends: a frame, one request at a time. `attempt` sends its next request once, through the open API
 * (Api.attempt), and says what came of it: its answer is the frame's value once the frame is done, or MORE while it has
 * another request, which goes next as its bucket's rate allows. A frame that `holds` keeps its bucket from its first
 * send until it ends: nothing else of the bucket goes in between, and no newer frame of its key replaces it (a stream's
 * frame of several calls, spec §8.8). Every other frame goes back to its place when it waits for a retry.
 */
export interface Frame<T> {
  attempt(api: Api): Promise<Judged<T | typeof MORE>>
  readonly holds?: boolean
}

/** A frame of one request, answered as `judge` reads Feishu's answer. */
export class Single<T> implements Frame<T> {
  private readonly request: ApiRequest
  private readonly judge: Judge<T>

  constructor(request: ApiRequest, judge: Judge<T>) {
    this.request = request
    this.judge = judge
  }

  attempt(api: Api): Promise<Judged<T>> {
    return api.attempt(this.request, this.judge)
  }
}

/**
 * Where a frame waits (spec §8.2): the bucket named `bucket`, which sends at most `rate` requests a second, at
 * `priority`; with a merge key, `coalesce`, a newer frame of that key in the same bucket replaces it while it waits.
 */
export interface Place {
  readonly bucket: string
  readonly rate: number
  readonly priority: Priority
  readonly coalesce?: string
}

/** What one send of an item came to: done, more to send, a verdict to act on, or a fault of the program. */
type Step = Judged<'done' | 'more'> | { readonly kind: 'broken'; readonly error: unknown }

/** An item of a bucket, as the bucket sees it whatever its frame answers. */
interface Item {
  /** Its priority's place in PRIORITIES: 0 goes first. */
  readonly rank: number
  readonly key: string | undefined
  readonly holds: boolean
  /** When it may be sent again: a retry waits until then. */
  due: number
  /** The retries its current request has had. */
  retries: number
  /** Whether its last send found the token invalid, so that the send before this one went with a new token. */
  renewed: boolean
  /** Sends its next request once; once it is done, its caller has the answer. */
  send(api: Api): Promise<Judged<'done' | 'more'>>
  /** A newer frame of its key replaced it. */
  supersede(): void
  fail(error: unknown): void
}

/** The give-up of a request the queue did not send because the plugin stopped (spec §8.8 "错误"). */
function stopped(): FeishuError {
  return new FeishuError('stopped', '插件停下了，这个请求不再发')
}

/** A frame in a bucket, and the promise its caller holds. */
class Entry<T> implements Item {
  readonly rank: number
  readonly key: string | undefined
  readonly holds: boolean
  due: number
  retries: number
  renewed: boolean
  private readonly frame: Frame<T>
  private readonly settled: PromiseWithResolvers<T | typeof SUPERSEDED>

  constructor(
    frame: Frame<T>,
    priority: Priority,
    key: string | undefined,
    settled: PromiseWithResolvers<T | typeof SUPERSEDED>,
  ) {
    this.frame = frame
    this.rank = PRIORITIES.indexOf(priority)
    this.key = key
    this.holds = frame.holds === true
    this.due = Number.NEGATIVE_INFINITY
    this.retries = 0
    this.renewed = false
    this.settled = settled
  }

  async send(api: Api): Promise<Judged<'done' | 'more'>> {
    const verdict = await this.frame.attempt(api)
    if (verdict.kind !== 'answer') return verdict
    if (verdict.value === MORE) return { kind: 'answer', value: 'more' }
    this.settled.resolve(verdict.value)
    return { kind: 'answer', value: 'done' }
  }

  supersede(): void {
    this.settled.resolve(SUPERSEDED)
  }

  fail(error: unknown): void {
    this.settled.reject(error)
  }
}

/** One send of `item`; a fault of the program (the port threw something else than a FeishuError) as a step too. */
async function sent(item: Item, api: Api): Promise<Step> {
  try {
    return await item.send(api)
  } catch (error) {
    return { kind: 'broken', error }
  }
}

/** A bucket (spec §2 "桶"): the frames that count against one of Feishu's rate limits, sent one at a time. */
class Bucket {
  private readonly api: Api
  private readonly clock: Clock
  /** How many requests it may send a second; Infinity for a direct call's. */
  private readonly rate: number
  /** Its items not yet settled, in the order they came, the one out and the one holding it among them. */
  private items: Item[]
  /** The item whose request is out. */
  private flying: Item | undefined
  /** The item that holds it until it ends (Frame.holds). */
  private held: Item | undefined
  /** Until when a rate limit stops it. */
  private pausedUntil: number
  /** When its latest sends went, `rate` of them at most. */
  private readonly sends: number[]
  /** Cancels the timer set for its next send. */
  private wake: (() => void) | undefined
  private stopped: boolean

  constructor(api: Api, clock: Clock, rate: number) {
    this.api = api
    this.clock = clock
    this.rate = rate
    this.items = []
    this.flying = undefined
    this.held = undefined
    this.pausedUntil = Number.NEGATIVE_INFINITY
    this.sends = []
    this.wake = undefined
    this.stopped = false
  }

  /**
   * Puts `frame` last at `priority`. With a merge key, it replaces the frame of that key that waits here, which
   * resolves with SUPERSEDED; one whose request is out, or that holds the bucket, it waits for. Resolves with the
   * frame's value once Feishu answered it; rejects with a FeishuError, or with what the program threw.
   */
  add<T>(frame: Frame<T>, priority: Priority): Promise<T>
  add<T>(frame: Frame<T>, priority: Priority, key: string | undefined): Promise<T | typeof SUPERSEDED>
  add<T>(frame: Frame<T>, priority: Priority, key?: string): Promise<T | typeof SUPERSEDED> {
    const settled = Promise.withResolvers<T | typeof SUPERSEDED>()
    const replaced = this.items.find((item) => item.key !== undefined && item.key === key && this.waits(item))
    if (replaced !== undefined) this.supersede(replaced)
    this.items.push(new Entry(frame, priority, key, settled))
    this.pump()
    return settled.promise
  }

  /** Whether it still matters at `now`: it has items, or its rate still counts a send. */
  live(now: number): boolean {
    return this.items.length > 0 || this.sends.some((at) => now < at + RATE_SPAN_MS)
  }

  /** Gives up every item whose request is not out; the one out settles as it comes back, and nothing goes after. */
  stop(): void {
    this.stopped = true
    this.wake?.()
    this.wake = undefined
    for (const item of this.items) if (item !== this.flying) this.fail(item, stopped())
  }

  /** Whether `item` waits: its request is not out, and it does not hold the bucket. */
  private waits(item: Item): boolean {
    return item !== this.flying && item !== this.held
  }

  /**
   * The scheduling, the one entry of the bucket: sends the item that goes next, the holding one or else the first of
   * the highest priority, once it may go; or sets a timer for then.
   */
  private pump(): void {
    if (this.stopped || this.flying !== undefined) return
    this.wake?.()
    this.wake = undefined
    const next = this.next()
    if (next === undefined) return
    const now = this.clock.now()
    const at = Math.max(this.pausedUntil, next.due, this.freeAt())
    if (at <= now) {
      void this.fly(next)
      return
    }
    this.wake = this.clock.setTimeout(() => {
      this.pump()
    }, at - now)
  }

  /** The item that goes next: the one holding the bucket, or the first of the highest priority. */
  private next(): Item | undefined {
    if (this.held !== undefined) return this.held
    let next: Item | undefined
    for (const item of this.items) if (next === undefined || item.rank < next.rank) next = item
    return next
  }

  /** When the rate lets the next send go: at once, or a second after the oldest of its last `rate` sends. */
  private freeAt(): number {
    const [oldest] = this.sends
    return oldest !== undefined && this.sends.length >= this.rate ? oldest + RATE_SPAN_MS : Number.NEGATIVE_INFINITY
  }

  /** Sends `item`'s next request, and acts on what came back. */
  private async fly(item: Item): Promise<void> {
    this.flying = item
    if (item.holds) this.held = item
    this.count()
    const step = await sent(item, this.api)
    this.flying = undefined
    this.after(item, step)
    this.pump()
  }

  /** Counts a send against the rate. */
  private count(): void {
    this.sends.push(this.clock.now())
    if (this.sends.length > this.rate) this.sends.shift()
  }

  /** What follows `step`, `item`'s request having come back. */
  private after(item: Item, step: Step): void {
    const renewed = item.renewed
    item.renewed = step.kind === 'renew'
    switch (step.kind) {
      case 'answer':
        this.answered(item, step.value)
        return
      case 'refused':
      case 'broken':
        this.fail(item, step.error)
        return
      case 'wait':
        this.pausedUntil = this.clock.now() + step.ms
        this.back(item)
        return
      case 'transient':
        this.retry(item, step.why)
        return
      case 'renew':
        this.renew(item, renewed)
    }
  }

  /**
   * `item`'s token was invalid: it goes again in its place, with a new token, as the rate allows (spec §8.2); refused,
   * when it was `renewed` already, the send before this one having gone with a new token.
   */
  private renew(item: Item, renewed: boolean): void {
    if (renewed) this.fail(item, stillInvalid())
    else this.back(item)
  }

  /** `item` answered: done, or with another request, which gets retries of its own. */
  private answered(item: Item, value: 'done' | 'more'): void {
    if (value === 'done') {
      this.end(item)
      return
    }
    item.retries = 0
    this.back(item)
  }

  /** `item` failed for now: it waits for its next retry, or fails for good once the retries ran out. */
  private retry(item: Item, why: string): void {
    const ms = RETRY_MS[item.retries]
    if (ms === undefined) {
      this.fail(item, new FeishuError('transient', `${why}，重试 ${String(item.retries)} 次后仍失败`))
      return
    }
    item.retries += 1
    item.due = this.clock.now() + ms
    this.back(item)
  }

  /**
   * `item` waits again in its place: given up when the bucket has stopped; replaced, unless it holds the bucket, when
   * a newer frame of its key came while its request was out.
   */
  private back(item: Item): void {
    if (this.stopped) {
      this.fail(item, stopped())
      return
    }
    if (item === this.held || item.key === undefined) return
    if (this.items.some((other) => other !== item && other.key === item.key)) this.supersede(item)
  }

  private supersede(item: Item): void {
    this.end(item)
    item.supersede()
  }

  private fail(item: Item, error: unknown): void {
    this.end(item)
    item.fail(error)
  }

  private end(item: Item): void {
    this.items = this.items.filter((other) => other !== item)
    if (this.held === item) this.held = undefined
  }
}

/**
 * The send queue of one generation of the plugin (spec §8.2): its buckets by name, each kept while it matters; and the
 * direct calls, each a bucket of its own.
 */
export class SendQueue {
  private readonly api: Api
  private readonly clock: Clock
  private readonly buckets: Map<string, Bucket>
  /** The bucket a name's requests go to instead, once the name's own bucket no longer matters (`alias`). */
  private readonly aliases: Map<string, string>
  private stopped: boolean

  constructor(api: Api, clock: Clock) {
    this.api = api
    this.clock = clock
    this.buckets = new Map()
    this.aliases = new Map()
    this.stopped = false
  }

  /**
   * Queues `frame` where `place` says. Resolves with the frame's value once Feishu answered it, or with SUPERSEDED when
   * a newer frame of its merge key replaced it; rejects with a FeishuError: `transient` when the retries ran out,
   * `permanent` or `streaming` when Feishu refused, `stopped` when the plugin stopped first. A rate limit is waited out.
   */
  send<T>(frame: Frame<T>, place: Place & { readonly coalesce: string }): Promise<T | typeof SUPERSEDED>
  send<T>(frame: Frame<T>, place: Place): Promise<T>
  send<T>(frame: Frame<T>, place: Place): Promise<T | typeof SUPERSEDED> {
    if (this.stopped) return Promise.reject(stopped())
    return this.bucket(place.bucket, place.rate).add(frame, place.priority, place.coalesce)
  }

  /**
   * A direct call (spec §8.2 "哪些请求进队列"): `request` in a bucket of its own, sent until Feishu answers it as `judge`
   * takes an answer, every rate limit waited out and a temporary failure retried as a queued one is. The plugin's stop
   * leaves it be.
   */
  direct<T>(request: ApiRequest, judge: Judge<T>): Promise<T> {
    return new Bucket(this.api, this.clock, Number.POSITIVE_INFINITY).add(new Single(request, judge), 'P1')
  }

  /**
   * From now on, what is queued for the bucket `name` goes to the bucket `to` instead, once `name`'s own bucket no
   * longer matters: so the requests already in it are not overtaken.
   */
  alias(name: string, to: string): void {
    this.aliases.set(name, to)
  }

  /** The plugin stops: every bucket gives up what it did not send, and whatever comes from now on is refused. */
  stop(): void {
    this.stopped = true
    for (const bucket of this.buckets.values()) bucket.stop()
  }

  /** The bucket of `name`: its own while it matters, else its alias's when it has one. */
  private bucket(name: string, rate: number): Bucket {
    this.prune()
    const to = this.aliases.get(name)
    if (to === undefined || this.buckets.has(name)) return this.named(name, rate)
    return this.named(to, rate)
  }

  /** The bucket named `name`, made with `rate` when there is none. */
  private named(name: string, rate: number): Bucket {
    const found = this.buckets.get(name)
    if (found !== undefined) return found
    const made = new Bucket(this.api, this.clock, rate)
    this.buckets.set(name, made)
    return made
  }

  /** Forgets the buckets that no longer matter, so that the buckets of messages long patched do not pile up. */
  private prune(): void {
    const now = this.clock.now()
    for (const [name, bucket] of this.buckets) if (!bucket.live(now)) this.buckets.delete(name)
  }
}
