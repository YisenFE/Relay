// A fake open API port (src/plugins/feishu/api.ts, `OpenApi`) in place of the real shell of
// src/plugins/feishu/open-api.ts: it records every request, the token request included, and answers as the test says,
// by default a token for the token request and an empty answer of code 0 for any other. The `feishu` fixture plugin
// (test/fixtures/feishu-plugins/feishu/) reaches the open API through `openApi`, one per test file as a module is, which
// each test resets first; a test of the plugin's logic makes one of its own.

import assert from 'node:assert/strict'
import type { ApiRequest, ApiResponse, OpenApi } from '../../src/plugins/feishu/api.ts'
import { TOKEN_PATH } from '../../src/plugins/feishu/api.ts'

/** How the fake answers a request: with a response, or by rejecting, as the port does when no answer came. */
export type Answering = (request: ApiRequest) => ApiResponse | Promise<ApiResponse>

/** A response of `status` whose body is `value` as JSON, with `headers` beside the JSON content type. */
export function json(value: unknown, status = 200, headers: Readonly<Record<string, string>> = {}): ApiResponse {
  return {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
    body: new TextEncoder().encode(JSON.stringify(value)),
  }
}

/** The JSON body of `request`, which must have one: the token request's, for instance. */
export function jsonOf(request: ApiRequest | undefined): unknown {
  assert.ok(typeof request?.body === 'string', 'a request with a JSON body')
  return JSON.parse(request.body)
}

/** The token endpoint's answer granting `token` for `expire` seconds. */
export function granted(token: string, expire = 7200): ApiResponse {
  return json({ code: 0, msg: 'ok', tenant_access_token: token, expire })
}

/** The default: the token `t-<n>` for the n-th token request, an empty answer of code 0 for any other request. */
function byDefault(fake: FakeOpenApi): Answering {
  return (request) =>
    request.path === TOKEN_PATH ? granted(`t-${String(fake.tokens())}`) : json({ code: 0, data: {} })
}

/**
 * How many requests a FakeOpenApi takes before it fails the next: a caller that sends without end (a mutant of the send
 * queue that never ends a request does so) would starve the event loop of its test, the test's own timeout included,
 * on answers that come at once; it fails on an assertion instead.
 */
const MOST_REQUESTS = 10_000

export class FakeOpenApi {
  /** Every request, in order, as the port got it: the token request, and the others with their token. */
  readonly requests: ApiRequest[] = []
  /** How the next request is answered; the default unless a test sets another. */
  answer: Answering
  /** The port, to hand the plugin's constructor. */
  readonly port: OpenApi = (request) => {
    this.requests.push(request)
    assert.ok(this.requests.length <= MOST_REQUESTS, `${String(MOST_REQUESTS)} requests: one that sends without end`)
    return Promise.resolve().then(() => this.answer(request))
  }

  constructor() {
    this.answer = byDefault(this)
  }

  /** Answers by default again, and forgets the requests. */
  reset(): void {
    this.requests.length = 0
    this.answer = byDefault(this)
  }

  /** How many token requests came. */
  tokens(): number {
    return this.requests.filter((request) => request.path === TOKEN_PATH).length
  }

  /** The requests other than the token's, in order. */
  calls(): ApiRequest[] {
    return this.requests.filter((request) => request.path !== TOKEN_PATH)
  }
}

export const openApi = new FakeOpenApi()
