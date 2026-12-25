// The open API as the `feishu` plugin calls it (brief seam 1; spec §8.2, §8.9 "分层"): Api, the access token and the
// verdicts on Feishu's answers, on a fake port (test/fixtures/open-api.ts) and the fake clock, made directly, its
// requests sent as direct calls of a send queue (SendQueue.direct, a bucket of their own): the token fetched once and
// kept until 3 minutes before it expires, fetched again on 99991663 once, and refused for good by a code from the
// token endpoint unless it says too frequent; rate limits waited out, temporary failures retried 1, 2 and 4 s apart,
// refusals not retried. Nothing waits on the real clock.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  Api,
  type ApiRequest,
  type ApiResponse,
  type Judge,
  judgeFile,
  judgeJson,
  RATE_WAIT_MS,
  TOKEN_INVALID,
  TOKEN_MARGIN_MS,
  TOKEN_PATH,
} from '../src/plugins/feishu/api.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { RETRY_MS, SendQueue } from '../src/plugins/feishu/queue.ts'
import { FakeOpenApi, granted, json, jsonOf } from './fixtures/open-api.ts'
import { APP_ID, FakeClock } from './helpers.ts'

const SECRET = 'fake-secret-71f0be2c'

/** A request of the list API, as an action makes one. */
const LIST: ApiRequest = { method: 'GET', path: '/open-apis/im/v1/messages?container_id=oc_1', headers: {}, body: null }

/** What a request answered as Feishu answers success gives back. */
const OK = { code: 0, data: {} }

/**
 * An Api on a fake port and the fake clock, and its direct calls (SendQueue.direct); `denied`, the codes it told the
 * token endpoint refused the credentials with, in order.
 */
function world() {
  const clock = new FakeClock()
  const fake = new FakeOpenApi()
  const denied: number[] = []
  const api = new Api(fake.port, APP_ID, SECRET, clock, (code) => {
    denied.push(code)
  })
  const queue = new SendQueue(api, clock)
  const call = <T>(request: ApiRequest, judge: Judge<T>): Promise<T> => queue.direct(request, judge)
  return { clock, fake, api, call, denied }
}

/** A failure the port gives when no answer came. */
function unanswered(why = '连不上飞书：connect ECONNREFUSED 127.0.0.1:443'): FeishuError {
  return new FeishuError('transient', why)
}

/** A response of `status` whose body is `text`, not JSON. */
function text(value: string, status: number): ApiResponse {
  return { status, headers: { 'content-type': 'text/html' }, body: new TextEncoder().encode(value) }
}

type Scripted = ApiResponse | Error

/** The next answer of `script`, or `otherwise` once it is used up; an Error is thrown, which the port rejects with. */
function next(script: Scripted[], otherwise: ApiResponse): ApiResponse {
  const answer = script.shift() ?? otherwise
  if (answer instanceof Error) throw answer
  return answer
}

/**
 * Has `fake` answer the token request with `t-<n>`, and the other requests with `answers` in order, then code 0. The
 * times on `clock` at which the other requests came are recorded in what it returns.
 */
function script(fake: FakeOpenApi, clock: FakeClock, ...answers: Scripted[]): number[] {
  const times: number[] = []
  fake.answer = (request) => {
    if (request.path === TOKEN_PATH) return granted(`t-${String(fake.tokens())}`)
    times.push(clock.now())
    return next(answers, json(OK))
  }
  return times
}

/** Has `fake` answer the token request with `answers` in order, then `t-<n>`; the others with code 0. */
function scriptToken(fake: FakeOpenApi, clock: FakeClock, ...answers: Scripted[]): number[] {
  const times: number[] = []
  fake.answer = (request) => {
    if (request.path !== TOKEN_PATH) return json(OK)
    times.push(clock.now())
    return next(answers, granted(`t-${String(fake.tokens())}`))
  }
  return times
}

/** Lets what is queued run: the port's answers and the continuations after them. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

/**
 * Moves the clock to 1 ms before `ms` from now and checks that `count` did not grow, then the last 1 ms, after which it
 * grew by one: something waited exactly `ms`.
 */
async function waits(clock: FakeClock, ms: number, count: () => number): Promise<void> {
  await settle()
  const before = count()
  clock.advance(ms - 1)
  await settle()
  assert.equal(count(), before, `not yet ${String(ms - 1)} ms on`)
  clock.advance(1)
  await settle()
  assert.equal(count(), before + 1, `again ${String(ms)} ms on`)
}

/** What `sent` rejected with: a FeishuError. */
async function failure(sent: Promise<unknown>): Promise<FeishuError> {
  try {
    await sent
  } catch (error) {
    assert.ok(error instanceof FeishuError, String(error))
    return error
  }
  return assert.fail('it did not reject')
}

/** The bearer each request other than the token's carried. */
function bearers(fake: FakeOpenApi): (string | undefined)[] {
  return fake.calls().map((request) => request.headers['authorization'])
}

test("the token is fetched with the app's ID and secret as JSON, and every request carries it as a bearer token", async () => {
  const { fake, call } = world()
  assert.deepEqual(await call(LIST, judgeJson), OK)
  await call(LIST, judgeJson)
  const [token] = fake.requests
  assert.ok(token)
  assert.deepEqual(
    [token.method, token.path, token.headers['content-type'], jsonOf(token)],
    ['POST', TOKEN_PATH, 'application/json; charset=utf-8', { app_id: APP_ID, app_secret: SECRET }],
  )
  assert.equal(fake.tokens(), 1)
  assert.deepEqual(bearers(fake), ['Bearer t-1', 'Bearer t-1'])
  assert.deepEqual(
    fake.calls().map((request) => [request.method, request.path]),
    [
      ['GET', LIST.path],
      ['GET', LIST.path],
    ],
  )
})

test('a token is kept until 3 minutes before Feishu says it expires, and fetched again from then on', async () => {
  const { clock, fake, call } = world()
  fake.answer = (request) => (request.path === TOKEN_PATH ? granted(`t-${String(fake.tokens())}`, 600) : json(OK))
  await call(LIST, judgeJson)
  clock.advance(600_000 - TOKEN_MARGIN_MS - 1)
  await call(LIST, judgeJson)
  assert.equal(fake.tokens(), 1, 'kept until 1 ms before')
  clock.advance(1)
  await call(LIST, judgeJson)
  assert.equal(fake.tokens(), 2, 'fetched again 3 minutes before it expires')
  assert.deepEqual(bearers(fake), ['Bearer t-1', 'Bearer t-1', 'Bearer t-2'])
  assert.equal(TOKEN_MARGIN_MS, 180_000)
})

test('requests that need a token at once wait for one fetch of it', async () => {
  const { fake, call } = world()
  let grant: () => void = () => assert.fail('the token was not asked for')
  fake.answer = (request) => {
    if (request.path !== TOKEN_PATH) return json(OK)
    return new Promise((resolve) => {
      grant = () => {
        resolve(granted('t-1'))
      }
    })
  }
  const both = Promise.all([call(LIST, judgeJson), call(LIST, judgeJson)])
  await settle()
  assert.deepEqual([fake.tokens(), fake.calls().length], [1, 0])
  grant()
  await both
  assert.deepEqual([fake.tokens(), bearers(fake)], [1, ['Bearer t-1', 'Bearer t-1']])
})

test('a request answered 99991663 has its token dropped and another fetched, and is sent again with it', async () => {
  const { clock, fake, call } = world()
  script(fake, clock, json({ code: TOKEN_INVALID, msg: 'Invalid access token' }, 400))
  assert.deepEqual(await call(LIST, judgeJson), OK)
  assert.deepEqual([fake.tokens(), bearers(fake)], [2, ['Bearer t-1', 'Bearer t-2']])
  await call(LIST, judgeJson)
  assert.deepEqual(bearers(fake), ['Bearer t-1', 'Bearer t-2', 'Bearer t-2'], 'the new token is kept')
})

test('a request answered 99991663 with the new token too is refused: permanent, with the code, and fetched no more', async () => {
  const { clock, fake, call } = world()
  const invalid = json({ code: TOKEN_INVALID, msg: 'Invalid access token' }, 400)
  script(fake, clock, invalid, invalid)
  const error = await failure(call(LIST, judgeJson))
  assert.deepEqual(
    [error.kind, error.code, error.message],
    ['permanent', TOKEN_INVALID, '访问令牌无效：重取之后飞书仍回错误码 99991663'],
  )
  clock.advance(60_000)
  await settle()
  assert.deepEqual([fake.tokens(), bearers(fake)], [2, ['Bearer t-1', 'Bearer t-2']])
})

/**
 * Two requests out at once with the token fetched for them, `fake` holding their answers until the test gives them
 * (`first`, `second`), and answering OK to what is sent after; `both`, the two calls.
 */
async function twoOut(fake: FakeOpenApi, call: ReturnType<typeof world>['call']) {
  const held: ((response: ApiResponse) => void)[] = []
  let sent = 0
  fake.answer = (request) => {
    if (request.path === TOKEN_PATH) return granted(`t-${String(fake.tokens())}`)
    sent += 1
    if (sent > 2) return json(OK)
    return new Promise((resolve) => held.push(resolve))
  }
  const both = Promise.all([call(LIST, judgeJson), call(LIST, judgeJson)])
  for (let i = 0; i < 5; i += 1) await settle()
  const [first, second] = held
  assert.ok(first && second)
  return { both, first, second }
}

test('two requests out with the same token, both answered 99991663: the one that comes back last keeps the token the first had fetched anew, and both go again with it', async () => {
  const { fake, call } = world()
  const { both, first, second } = await twoOut(fake, call)
  const invalid = json({ code: TOKEN_INVALID, msg: 'Invalid access token' }, 400)
  first(invalid)
  for (let i = 0; i < 5; i += 1) await settle()
  second(invalid)
  assert.deepEqual(await both, [OK, OK])
  assert.deepEqual([fake.tokens(), bearers(fake)], [2, ['Bearer t-1', 'Bearer t-1', 'Bearer t-2', 'Bearer t-2']])
})

test('two requests out with the same token, both answered 99991663 at once: the second finds the token dropped already, no new one fetched yet; both go again with the one fetched next', async () => {
  const { fake, call } = world()
  const { both, first, second } = await twoOut(fake, call)
  const invalid = json({ code: TOKEN_INVALID, msg: 'Invalid access token' }, 400)
  first(invalid)
  second(invalid)
  assert.deepEqual(await both, [OK, OK])
  assert.deepEqual([fake.tokens(), bearers(fake)], [2, ['Bearer t-1', 'Bearer t-1', 'Bearer t-2', 'Bearer t-2']])
})

test('a request answered 99991663 is refused only when the new token is answered so too, at once: a temporary failure between the two leaves it one more fetch', async () => {
  const { clock, fake, call } = world()
  const invalid = json({ code: TOKEN_INVALID, msg: 'Invalid access token' }, 400)
  script(fake, clock, invalid, json({}, 500), invalid)
  const answered = call(LIST, judgeJson)
  for (let i = 0; i < 5; i += 1) await settle()
  clock.advance(RETRY_MS[0] ?? 0)
  assert.deepEqual(await answered, OK)
  assert.deepEqual([fake.tokens(), bearers(fake)], [3, ['Bearer t-1', 'Bearer t-2', 'Bearer t-2', 'Bearer t-3']])
})

test('the token endpoint answering a code other than 0, as HTTP 200, 400 or 401, is the credentials refused: permanent with that code, neither retried nor followed by the request', async () => {
  for (const status of [200, 400, 401]) {
    const { clock, fake, call, denied } = world()
    scriptToken(fake, clock, json({ code: 10014, msg: 'app secret invalid' }, status))
    const error = await failure(call(LIST, judgeJson))
    assert.deepEqual(
      [error.kind, error.code, error.message],
      ['permanent', 10014, '凭据被拒：取访问令牌时飞书回了错误码 10014（app secret invalid）'],
      `HTTP ${String(status)}`,
    )
    assert.deepEqual(denied, [10014], `HTTP ${String(status)}: told, for the plugin to stop its long connection`)
    clock.advance(60_000)
    await settle()
    assert.deepEqual([fake.tokens(), fake.calls().length], [1, 0], `HTTP ${String(status)}`)
  }
})

test('the token endpoint answering HTTP 429 is waited out, x-ogw-ratelimit-reset seconds, and asked again', async () => {
  const { clock, fake, call, denied } = world()
  scriptToken(fake, clock, json({ msg: 'too many' }, 429, { 'x-ogw-ratelimit-reset': '2' }))
  const sent = call(LIST, judgeJson)
  await waits(clock, 2000, () => fake.tokens())
  assert.deepEqual(await sent, OK)
  assert.deepEqual(bearers(fake), ['Bearer t-2'])
  assert.deepEqual(denied, [])
})

test('the token endpoint answering 99991400, too frequent, is a rate limit whatever the status, not the credentials refused: as HTTP 200 or 400 it is waited out and asked again', async () => {
  const answers: [ApiResponse, number][] = [
    [json({ code: 99991400, msg: 'request trigger frequency limit' }), RATE_WAIT_MS],
    [json({ code: 99991400, msg: 'request trigger frequency limit' }, 400, { 'x-ogw-ratelimit-reset': '3' }), 3000],
  ]
  for (const [answer, ms] of answers) {
    const { clock, fake, call, denied } = world()
    scriptToken(fake, clock, answer)
    const sent = call(LIST, judgeJson)
    await waits(clock, ms, () => fake.tokens())
    assert.deepEqual(await sent, OK, `HTTP ${String(answer.status)}`)
    assert.deepEqual(bearers(fake), ['Bearer t-2'])
    assert.deepEqual(denied, [], `HTTP ${String(answer.status)}`)
  }
})

test('the token endpoint failing for now, no answer or HTTP 5xx, is retried 1, 2 and 4 s apart as the request would be; the fourth failure rejects, transient', async () => {
  const { clock, fake, call } = world()
  const times = scriptToken(fake, clock, unanswered(), json({}, 500), json({ code: 1 }, 503))
  const sent = call(LIST, judgeJson)
  await waits(clock, 1000, () => times.length)
  await waits(clock, 2000, () => times.length)
  await waits(clock, 4000, () => times.length)
  assert.deepEqual(await sent, OK, 'the fourth try got a token, and the request went')
  const again = world()
  scriptToken(again.fake, again.clock, unanswered(), unanswered(), unanswered(), json({}, 500))
  const failed = failure(again.call(LIST, judgeJson))
  for (const ms of RETRY_MS) await waits(again.clock, ms, () => again.fake.tokens())
  const error = await failed
  assert.deepEqual(
    [error.kind, error.code, error.message],
    ['transient', undefined, '取访问令牌时飞书回了 HTTP 500，重试 3 次后仍失败'],
  )
  assert.equal(again.fake.calls().length, 0)
})

test('a token answer of code 0 that lacks the token or its lifetime, or that is not JSON, is refused: permanent, without a code', async () => {
  const answers: [ApiResponse, string][] = [
    [json({ code: 0, msg: 'ok', tenant_access_token: 't-1' }), 'HTTP 200'],
    [json({ code: 0, msg: 'ok', expire: 7200 }), 'HTTP 200'],
    [text('<html>gateway</html>', 404), 'HTTP 404'],
  ]
  for (const [answer, status] of answers) {
    const { clock, fake, call, denied } = world()
    scriptToken(fake, clock, answer)
    const error = await failure(call(LIST, judgeJson))
    assert.deepEqual(
      [error.kind, error.code, error.message],
      ['permanent', undefined, `取访问令牌时飞书的回答不对：${status}`],
    )
    assert.deepEqual([fake.tokens(), fake.calls().length], [1, 0])
    assert.deepEqual(denied, [], 'no code: not said to be the credentials')
  }
})

test('HTTP 429, and the codes 99991400 and 230020 whatever the status, are waited out: x-ogw-ratelimit-reset seconds, 1 s without a positive number there; the caller sees only the answer', async () => {
  const { clock, fake, call } = world()
  const times = script(
    fake,
    clock,
    json({ code: 99991400, msg: 'request trigger frequency limit' }, 429, { 'x-ogw-ratelimit-reset': '3' }),
    json({ code: 99991400, msg: 'request trigger frequency limit' }),
    json({ code: 230020, msg: 'card update too frequent' }, 400, { 'x-ogw-ratelimit-reset': '0' }),
    text('slow down', 429),
    json({ code: 99991400 }, 429, { 'x-ogw-ratelimit-reset': '0.5' }),
  )
  const sent = call(LIST, judgeJson)
  await waits(clock, 3000, () => times.length)
  await waits(clock, RATE_WAIT_MS, () => times.length)
  await waits(clock, RATE_WAIT_MS, () => times.length)
  await waits(clock, RATE_WAIT_MS, () => times.length)
  await waits(clock, 500, () => times.length)
  assert.deepEqual(await sent, OK)
  assert.equal(RATE_WAIT_MS, 1000)
})

test('HTTP 5xx and no answer are retried 1, 2 and 4 s apart, and the fourth failure rejects, transient, without a code, saying why', async () => {
  const { clock, fake, call } = world()
  const times = script(fake, clock, json({}, 500), unanswered(), json({}, 503), json({ code: 1, msg: 'x' }, 502))
  const failed = failure(call(LIST, judgeJson))
  await waits(clock, 1000, () => times.length)
  await waits(clock, 2000, () => times.length)
  await waits(clock, 4000, () => times.length)
  const error = await failed
  assert.deepEqual(
    [error.kind, error.code, error.message],
    ['transient', undefined, '飞书回了 HTTP 502，重试 3 次后仍失败'],
  )
  clock.advance(60_000)
  await settle()
  assert.equal(times.length, 4)
  assert.deepEqual(RETRY_MS, [1000, 2000, 4000])
})

test('a temporary failure that clears on a retry is just the answer', async () => {
  const { clock, fake, call } = world()
  const times = script(fake, clock, unanswered('飞书 10 秒没有回答'), json({ code: 0, data: { key: 'k' } }))
  const sent = call(LIST, judgeJson)
  await waits(clock, 1000, () => times.length)
  assert.deepEqual(await sent, { code: 0, data: { key: 'k' } })
})

test("Feishu refusing is not retried: HTTP 200 or a 4xx with an error code rejects permanent with that code and Feishu's message; an answer with no code, permanent without one", async () => {
  const cases: [ApiResponse, number | undefined, string][] = [
    [
      json({ code: 230002, msg: 'Bot/User can NOT be out of the chat.' }),
      230002,
      '飞书拒绝了请求：错误码 230002（Bot/User can NOT be out of the chat.）',
    ],
    [
      json({ code: 99992402, msg: 'field validation failed' }, 400),
      99992402,
      '飞书拒绝了请求：错误码 99992402（field validation failed）',
    ],
    [json({ code: 230001 }, 400), 230001, '飞书拒绝了请求：错误码 230001'],
    [text('not found', 404), undefined, '飞书的回答没有错误码：HTTP 404'],
    [text('<html>', 200), undefined, '飞书的回答没有错误码：HTTP 200'],
    [json({ msg: 'ok' }), undefined, '飞书的回答没有错误码：HTTP 200'],
    [json([0]), undefined, '飞书的回答没有错误码：HTTP 200'],
  ]
  for (const [answer, code, message] of cases) {
    const { clock, fake, call } = world()
    const times = script(fake, clock, answer)
    const error = await failure(call(LIST, judgeJson))
    assert.deepEqual([error.kind, error.code, error.message], ['permanent', code, message])
    clock.advance(60_000)
    await settle()
    assert.equal(times.length, 1, message)
  }
})

test('a port that fails with anything but a FeishuError fails the call with it, untried again', async () => {
  const { clock, fake, call } = world()
  const broken = new TypeError('the port broke')
  const times = script(fake, clock, broken)
  await assert.rejects(call(LIST, judgeJson), (error) => error === broken)
  clock.advance(60_000)
  await settle()
  assert.equal(times.length, 1)
})

test('one attempt gives its verdict and waits for nothing: the answer, a rate limit to wait out, a temporary failure, a refusal', async () => {
  const { clock, fake, api } = world()
  script(
    fake,
    clock,
    json({ code: 0, data: {} }),
    json({ code: 230020 }, 400, { 'x-ogw-ratelimit-reset': '5' }),
    json({}, 500),
    json({ code: 230002, msg: 'out of the chat' }),
  )
  assert.deepEqual(await api.attempt(LIST, judgeJson), { kind: 'answer', value: OK })
  assert.deepEqual(await api.attempt(LIST, judgeJson), { kind: 'wait', ms: 5000 })
  assert.deepEqual(await api.attempt(LIST, judgeJson), { kind: 'transient', why: '飞书回了 HTTP 500' })
  const refused = await api.attempt(LIST, judgeJson)
  assert.ok(refused.kind === 'refused')
  assert.deepEqual([refused.error.kind, refused.error.code], ['permanent', 230002])
})

test('a download takes any HTTP 200 as the file, even a body that reads as a refusal or a rate limit; any other status is judged as an answer is', () => {
  const file = json({ code: 230020, msg: 'card update too frequent' })
  assert.deepEqual(judgeFile(file), { kind: 'answer', value: file })
  assert.deepEqual(judgeFile(json({ code: 230020 }, 400, { 'x-ogw-ratelimit-reset': '2' })), { kind: 'wait', ms: 2000 })
  assert.deepEqual(judgeFile(json({ code: TOKEN_INVALID }, 400)), { kind: 'renew' })
  assert.deepEqual(judgeFile(text('', 500)), { kind: 'transient', why: '飞书回了 HTTP 500' })
  const refused = judgeFile(json({ code: 234003, msg: 'File not in msg.' }, 400))
  assert.ok(refused.kind === 'refused')
  assert.deepEqual(
    [refused.error.code, refused.error.message],
    [234003, '飞书拒绝了请求：错误码 234003（File not in msg.）'],
  )
})
