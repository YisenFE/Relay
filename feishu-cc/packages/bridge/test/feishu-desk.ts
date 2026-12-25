// A fake open API port that answers as Feishu's messages API and CardKit do (`Desk`, on test/fixtures/open-api.ts), for
// the tests of the send queue and of what goes through it (feishu-queue.test.ts, feishu-stream.test.ts), and the
// helpers those tests share to let the queue and the fake clock run. Nothing waits on the real clock.

import assert from 'node:assert/strict'
import { type ApiRequest, type ApiResponse, TOKEN_PATH } from '../src/plugins/feishu/api.ts'
import { CARDS_PATH } from '../src/plugins/feishu/cardkit.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { FakeOpenApi, granted, json } from './fixtures/open-api.ts'
import type { FakeClock } from './helpers.ts'

/** Feishu's answer to a card updated, or a card entity written. */
export const UPDATED = json({ code: 0, msg: 'success', data: {} })

/** A request the desk took (the token's aside), when, and its JSON body ({} for none). */
export interface Taken {
  readonly request: ApiRequest
  readonly at: number
  readonly body: Readonly<Record<string, unknown>>
}

/** How the desk answers a request it was told to: with a response, failing as the port fails, or holding it. */
export type Scripted = ApiResponse | FeishuError | 'hold'

/** The JSON body of `request`, {} when it has none. */
export function bodyOf(request: ApiRequest): Readonly<Record<string, unknown>> {
  if (typeof request.body !== 'string') return {}
  const parsed: unknown = JSON.parse(request.body)
  assert.ok(typeof parsed === 'object' && parsed !== null)
  return Object.fromEntries(Object.entries(parsed))
}

/**
 * Feishu's answer to the n-th request: a card entity made gets `card_<n>`; a message sent gets `om_<n>` and its chat,
 * oc_<user> for a user ou_<user>; a reply gets `om_<n>` and, in a topic, the topic `omt_<n>`; anything else code 0.
 */
function feishu(request: ApiRequest, n: number): ApiResponse {
  const body = bodyOf(request)
  const messageId = `om_${String(n)}`
  if (request.path === CARDS_PATH) return json({ code: 0, msg: 'success', data: { card_id: `card_${String(n)}` } })
  if (request.path.endsWith('/reply')) {
    const thread = body['reply_in_thread'] === true ? { thread_id: `omt_${String(n)}` } : {}
    return json({ code: 0, data: { message_id: messageId, chat_id: 'oc_r', ...thread } })
  }
  if (request.method !== 'POST') return UPDATED
  const receiver = String(body['receive_id'])
  const chat = request.path.endsWith('open_id') ? receiver.replace('ou_', 'oc_') : receiver
  return json({ code: 0, data: { message_id: messageId, chat_id: chat } })
}

/**
 * The fake open API as Feishu's messages API and CardKit answer (`feishu`), the token `t-1` at once: a test tells it how
 * to answer the next requests (`next`), lets a held one go (`release`), and reads what came, and when (`taken`), which
 * it may empty without the numbering of the answers starting again.
 */
export class Desk {
  readonly fake: FakeOpenApi
  readonly taken: Taken[]
  private readonly clock: FakeClock
  private readonly script: Scripted[]
  private readonly held: ((response?: ApiResponse) => void)[]
  /** How many requests it took, the token's aside. */
  private count: number

  constructor(clock: FakeClock) {
    this.fake = new FakeOpenApi()
    this.taken = []
    this.clock = clock
    this.script = []
    this.held = []
    this.count = 0
    this.fake.answer = (request) => (request.path === TOKEN_PATH ? granted('t-1') : this.take(request))
  }

  /** Answers the next requests with `answers`, in order; those after them as Feishu would. */
  next(...answers: Scripted[]): void {
    this.script.push(...answers)
  }

  /** Answers the oldest held request: with `response`, or as Feishu would. */
  release(response?: ApiResponse): void {
    const answer = this.held.shift()
    assert.ok(answer, 'a request is held')
    answer(response)
  }

  /** What each request it took says: the text of a message or a reply, the card's `n` of a patch. */
  said(): unknown[] {
    return this.taken.map(({ request, body }) => {
      const content: unknown = JSON.parse(String(body['content']))
      assert.ok(typeof content === 'object' && content !== null)
      if (request.method === 'PATCH') return 'n' in content ? content.n : undefined
      return 'text' in content ? content.text : undefined
    })
  }

  private take(request: ApiRequest): ApiResponse | Promise<ApiResponse> {
    this.taken.push({ request, at: this.clock.now(), body: bodyOf(request) })
    this.count += 1
    const n = this.count
    const scripted = this.script.shift()
    if (scripted === 'hold') {
      return new Promise((resolve) => {
        this.held.push((response) => {
          resolve(response ?? feishu(request, n))
        })
      })
    }
    if (scripted instanceof FeishuError) throw scripted
    return scripted ?? feishu(request, n)
  }
}

/** Lets what is queued run: the port's answers and the continuations after them. */
export function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/** What `promise` has come to once what is queued has run: its value, or 'pending'. */
export async function by<T>(promise: Promise<T>): Promise<T | 'pending'> {
  return Promise.race([promise, settle().then(() => 'pending' as const)])
}

/** What `promise` rejected with: a FeishuError. */
export async function failure(promise: Promise<unknown>): Promise<FeishuError> {
  try {
    await promise
  } catch (error) {
    assert.ok(error instanceof FeishuError, String(error))
    return error
  }
  return assert.fail('it did not reject')
}

/** When each request the desk took came, in ms from `start`. */
export function times(desk: Desk, start: number): number[] {
  return desk.taken.map(({ at }) => at - start)
}

/** Lets what is queued run, moves the clock `ms` on, and lets what that set off run. */
export async function walk(clock: FakeClock, ms: number): Promise<void> {
  await settle()
  clock.advance(ms)
  await settle()
}
