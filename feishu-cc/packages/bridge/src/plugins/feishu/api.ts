// The open API as the `feishu` plugin calls it, not through the SDK (spec §8.9 "分层"): the port that sends one HTTP
// request, the access token the plugin fetches and keeps itself, and what an answer means (spec §8.2). One attempt is a
// request sent with the token in hand; its verdict is an answer, a rate limit to wait out, a temporary failure, a
// refusal, or an invalid token (99991663), which drops the token so that the next attempt fetches another. When an
// attempt goes, and what follows its verdict (the wait, the retries 1, 2 and 4 s apart, the attempt again with a new
// token, once), is the send queue's alone (queue.ts), for the queued requests and the direct calls alike: so an
// attempt again with a new token counts against its bucket's rate as any send does. Answers are classified by the `code` of their
// body, not only their HTTP status: some of Feishu's refusals come as HTTP 200 with an error code. The token endpoint
// refusing the credentials is also told to whoever made the Api, which stops the long connection (spec §16.3).

import type { Clock, Json } from '../../host/contract.ts'
import { FeishuError, type FeishuErrorKind } from './contract.ts'

/** One HTTP request to the open API. */
export interface ApiRequest {
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  /** The path under the open API's origin, the query included. */
  readonly path: string
  readonly headers: Readonly<Record<string, string>>
  /** A JSON text, or a multipart form; null for a GET or a DELETE. */
  readonly body: string | FormData | null
}

/** What the open API answered, whatever the status. */
export interface ApiResponse {
  readonly status: number
  /** By lower-case name. */
  readonly headers: Readonly<Record<string, string>>
  readonly body: Uint8Array
}

/**
 * The open API port (spec §8.9 "分层"): sends one request and resolves with the answer that came, any status; rejects
 * with a FeishuError of kind transient when none came: the network failed, or the time limit passed.
 */
export type OpenApi = (request: ApiRequest) => Promise<ApiResponse>

/** A JSON object, as Feishu's answers are. */
export type JsonObject = Readonly<Record<string, Json>>

/** Where an internal app's access token is fetched: its tenant_access_token (spec §8.2). */
export const TOKEN_PATH = '/open-apis/auth/v3/tenant_access_token/internal'

/** How long before Feishu says a token expires it is fetched again: 3 minutes (spec §8.9). */
export const TOKEN_MARGIN_MS = 180_000

/** Feishu's code for an access token it does not take (spec §8.2). */
export const TOKEN_INVALID = 99991663

/** Feishu's code for a request made too often (spec §8.2), the token's request included (spec §16.3). */
export const TOO_FREQUENT = 99991400

/**
 * Feishu's codes for a rate limit, beside HTTP 429 (spec §8.2): 99991400, and 230020, which the documents of sending and
 * updating messages give for "this operation triggers the frequency limit".
 */
export const RATE_LIMITED: readonly number[] = [TOO_FREQUENT, 230020]

/**
 * Feishu's code for a card that streaming and a card callback both want at once (spec §8.7, §8.8): a callback's update
 * of a card that is streaming, or a stream's write while a callback's interaction holds the card.
 */
export const STREAMING = 200810

/** Feishu's code for a card over its size limit, 30 KB (spec §8.8, §10.4): CardKit's documents give it. */
export const TOO_LARGE = 200860

/** How long a rate limit is waited out when Feishu's answer has no x-ogw-ratelimit-reset (spec §8.2). */
export const RATE_WAIT_MS = 1000

/** What one attempt of a request came to. */
export type Verdict<T> =
  | { readonly kind: 'answer'; readonly value: T }
  /** Rate limited: wait `ms`, then send it again. */
  | { readonly kind: 'wait'; readonly ms: number }
  /** No answer, or HTTP 5xx: worth trying again a little later. */
  | { readonly kind: 'transient'; readonly why: string }
  /** Feishu refused it: trying again would not help. */
  | { readonly kind: 'refused'; readonly error: FeishuError }

/**
 * What a response says, or an attempt came to: a verdict, or the token invalid (99991663), which the attempt dropped,
 * so that the request goes again with a new one.
 */
export type Judged<T> = Verdict<T> | { readonly kind: 'renew' }

/** The refusal of a request whose token Feishu did not take, fetched anew, either (spec §8.2). */
export function stillInvalid(): FeishuError {
  return new FeishuError('permanent', `访问令牌无效：重取之后飞书仍回错误码 ${String(TOKEN_INVALID)}`, TOKEN_INVALID)
}

/** Reads a response to a request: `judgeJson` or `judgeFile`. */
export type Judge<T> = (response: ApiResponse) => Judged<T>

/** The token in hand, and the time (on the plugin's clock) from which it is fetched again. */
interface Held {
  readonly token: string
  readonly until: number
}

/**
 * Told the code the token endpoint refused the credentials with (spec §16.3 "密钥被飞书拒绝"), each time it does: the
 * plugin stops its long connection (connection.ts, `Link.refuse`).
 */
export type Denied = (code: number) => void

/** The open API for one app: its access token, and the request it sends with it. */
export class Api {
  private readonly port: OpenApi
  private readonly clock: Clock
  private readonly denied: Denied
  /** The request of a token as the app `appId` with its secret, the one place the secret is kept. */
  private readonly asking: ApiRequest
  /** The token in hand; none before the first is fetched, nor once Feishu took it no more. */
  private held: Held | undefined
  /** The fetch of a token under way, which every attempt that needs a token meanwhile waits for. */
  private fetching: Promise<Verdict<string>> | undefined

  constructor(port: OpenApi, appId: string, secret: string, clock: Clock, denied: Denied) {
    this.port = port
    this.clock = clock
    this.denied = denied
    const body = JSON.stringify({ app_id: appId, app_secret: secret })
    this.asking = {
      method: 'POST',
      path: TOKEN_PATH,
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body,
    }
  }

  /**
   * One attempt of `request`: sent with the token in hand, fetched first when there is none or it is due. When Feishu
   * says the token is invalid, the attempt comes to `renew` and the token is dropped, unless another attempt has
   * fetched a new one meanwhile, so that the request goes again with a new one; the send queue sends it again, once,
   * and refuses it when it is invalid again (spec §8.2). It waits for nothing: the send queue acts on its verdict.
   */
  async attempt<T>(request: ApiRequest, judge: Judge<T>): Promise<Judged<T>> {
    const token = await this.token()
    if (token.kind !== 'answer') return token
    const headers = { ...request.headers, authorization: `Bearer ${token.value}` }
    const sent = await this.send({ ...request, headers })
    if (sent.kind !== 'answer') return sent
    const judged = judge(sent.value)
    if (judged.kind === 'renew' && this.held?.token === token.value) this.held = undefined
    return judged
  }

  /** The token in hand while it is good; otherwise a fetch of a new one, shared by every attempt that waits for it. */
  private token(): Promise<Verdict<string>> {
    const held = this.held
    if (held !== undefined && this.clock.now() < held.until)
      return Promise.resolve({ kind: 'answer', value: held.token })
    this.fetching ??= this.fetchToken()
    return this.fetching
  }

  /**
   * Fetches a token and keeps it until 3 minutes before Feishu says it expires (spec §8.9). Feishu refusing the
   * credentials is told (`denied`) before the attempt that needed the token is refused.
   */
  private async fetchToken(): Promise<Verdict<string>> {
    try {
      const sent = await this.send(this.asking)
      if (sent.kind !== 'answer') return sent
      const verdict = judgeToken(sent.value)
      if (verdict.kind === 'denied') {
        this.denied(verdict.code)
        return { kind: 'refused', error: verdict.error }
      }
      if (verdict.kind !== 'answer') return verdict
      const { token, expire } = verdict.value
      this.held = { token, until: this.clock.now() + expire * 1000 - TOKEN_MARGIN_MS }
      return { kind: 'answer', value: token }
    } finally {
      this.fetching = undefined
    }
  }

  /** `request` through the port: no answer coming is a temporary failure, whatever the port says it was. */
  private async send(request: ApiRequest): Promise<Verdict<ApiResponse>> {
    try {
      return { kind: 'answer', value: await this.port(request) }
    } catch (error) {
      if (error instanceof FeishuError) return { kind: 'transient', why: error.message }
      throw error
    }
  }
}

/** A token Feishu granted, and how many seconds it is good for. */
interface Granted {
  readonly token: string
  readonly expire: number
}

/** The token endpoint refused the credentials with `code`: the attempt is refused with `error`. */
interface TokenDenied {
  readonly kind: 'denied'
  readonly code: number
  readonly error: FeishuError
}

/**
 * What the token endpoint's answer says (spec §8.2 "取令牌时被拒", §16.3): HTTP 429, or the code 99991400 whatever the
 * status, is a rate limit; no answer or HTTP 5xx a temporary failure; any other answer with a code other than 0, HTTP
 * 200 or a 4xx, is the credentials refused, since the endpoint refuses only for the credentials or the app itself.
 */
function judgeToken(response: ApiResponse): Verdict<Granted> | TokenDenied {
  const answer = parsed(response.body)
  if (response.status === 429 || answer?.['code'] === TOO_FREQUENT) {
    return { kind: 'wait', ms: resetMs(response.headers) }
  }
  if (response.status >= 500) return { kind: 'transient', why: `取访问令牌时飞书回了 HTTP ${String(response.status)}` }
  if (coded(answer) && answer.code !== 0) {
    const why = `凭据被拒：取访问令牌时飞书回了错误码 ${String(answer.code)}${said(answer)}`
    return { kind: 'denied', code: answer.code, error: new FeishuError('permanent', why, answer.code) }
  }
  const granted = grantOf(answer)
  if (granted !== undefined) return { kind: 'answer', value: granted }
  const error = new FeishuError('permanent', `取访问令牌时飞书的回答不对：HTTP ${String(response.status)}`)
  return { kind: 'refused', error }
}

/** The token and its lifetime of an answer of code 0 that has both. */
function grantOf(answer: JsonObject | undefined): Granted | undefined {
  if (answer?.['code'] !== 0) return undefined
  const token = answer['tenant_access_token']
  const expire = answer['expire']
  return typeof token === 'string' && typeof expire === 'number' ? { token, expire } : undefined
}

/** A request of JSON: answered when the answer's code is 0, the answer's object the value. */
export function judgeJson(response: ApiResponse): Judged<JsonObject> {
  const answer = parsed(response.body)
  if (answer?.['code'] === 0) return { kind: 'answer', value: answer }
  return failure(response, answer)
}

/**
 * A download: answered by any HTTP 200, its body the file. It is never read as an answer of the API, since a file may
 * be JSON itself; a refusal comes with another status (spec §8.8 `download`).
 */
export function judgeFile(response: ApiResponse): Judged<ApiResponse> {
  if (response.status === 200) return { kind: 'answer', value: response }
  return failure(response, parsed(response.body))
}

/** What a response that is no answer says: a rate limit, an invalid token, a temporary failure, or a refusal. */
function failure(response: ApiResponse, answer: JsonObject | undefined): Judged<never> {
  const code = answer?.['code']
  if (response.status === 429 || RATE_LIMITED.includes(Number(code))) {
    return { kind: 'wait', ms: resetMs(response.headers) }
  }
  if (code === TOKEN_INVALID) return { kind: 'renew' }
  if (response.status >= 500) return { kind: 'transient', why: `飞书回了 HTTP ${String(response.status)}` }
  return { kind: 'refused', error: refusal(response.status, answer) }
}

/**
 * Feishu's refusal as a FeishuError: with Feishu's code and message, or saying that the answer had no code. The fake
 * `feishu` service of the tests refuses with it too (test/fake-feishu-service.ts), as the plugin would.
 */
export function refusal(status: number, answer: JsonObject | undefined): FeishuError {
  if (!coded(answer)) return new FeishuError('permanent', `飞书的回答没有错误码：HTTP ${String(status)}`)
  const why = `飞书拒绝了请求：错误码 ${String(answer.code)}${said(answer)}`
  return new FeishuError(refusedAs(answer.code), why, answer.code)
}

/**
 * The kind of a refusal with Feishu's `code` (spec §8.8 "错误"): `streaming` for a card that is streaming (200810),
 * `too-large` for a card over the size limit (200860), `permanent` for any other.
 */
function refusedAs(code: number): FeishuErrorKind {
  if (code === STREAMING) return 'streaming'
  if (code === TOO_LARGE) return 'too-large'
  return 'permanent'
}

/**
 * The string `data.<name>` of an answer; a refusal when Feishu's answer has none, since the request then did not do
 * what its caller asked.
 */
export function field(answer: JsonObject, name: string): string {
  const data = answer['data']
  const value = isObject(data) ? data[name] : undefined
  if (typeof value !== 'string') throw new FeishuError('permanent', `飞书的回答里没有 ${name}`)
  return value
}

/** How long a rate limit says to wait: x-ogw-ratelimit-reset seconds, or RATE_WAIT_MS without a positive number there. */
function resetMs(headers: Readonly<Record<string, string>>): number {
  const seconds = Number(headers['x-ogw-ratelimit-reset'])
  return seconds > 0 ? seconds * 1000 : RATE_WAIT_MS
}

/** The JSON object a body holds; undefined for a body that is not one. */
function parsed(body: Uint8Array): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(new TextDecoder().decode(body))
    return isObject(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Whether a parsed JSON value is an object (and so not null, nor an array). */
export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** An answer with a code, as Feishu's answers have, and maybe a message. */
type Coded = JsonObject & { readonly code: number; readonly msg?: Json }

/** Whether an answer has a code. */
function coded(answer: JsonObject | undefined): answer is Coded {
  return typeof answer?.['code'] === 'number'
}

/** Feishu's message of an answer, in brackets, to follow its code: none when it has none. */
function said(answer: Coded): string {
  return typeof answer.msg === 'string' ? `（${answer.msg}）` : ''
}
