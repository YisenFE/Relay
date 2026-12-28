// The real shell of the `feishu` plugin's open API port (brief seam 2; spec §8.9 "测试"): fetchApi against the fake
// Feishu on this machine (fakeFeishu, whose open API half is test/fake-feishu-http.ts), never Feishu: what it hands
// back, what it sends, and how a request that gets no answer fails. Then the plugin's direct actions over it, against
// the fake's own answers, to show the pieces fit as Feishu would have them: a token once, uploads, a download into the
// attachment cache, history page by page, and a token Feishu no longer takes fetched again.

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Actions, PAGE_SIZE } from '../src/plugins/feishu/actions.ts'
import { Api, type ApiResponse, TOKEN_PATH } from '../src/plugins/feishu/api.ts'
import { Attachments } from '../src/plugins/feishu/attachments.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { downloadingApi, FEISHU_ORIGIN, fetchApi, limitOf, REQUEST_LIMIT_MS } from '../src/plugins/feishu/open-api.ts'
import { MESSAGES_PATH } from '../src/plugins/feishu/messages.ts'
import { SendQueue } from '../src/plugins/feishu/queue.ts'
import { Streaming } from '../src/plugins/feishu/stream.ts'
import { fakeFeishu } from './fake-feishu-ws.ts'
import { APP_ID, FakeClock, scratch } from './helpers.ts'

const SECRET = 'fake-secret-3d9a61c4'

/** The fake Feishu of this test, stopped when it ends: its open API half, and the origin to give the real shell. */
async function served(t: TestContext) {
  const { http, domain } = await fakeFeishu(t)
  return { fake: http, origin: domain }
}

/** An origin on 127.0.0.1 where nothing listens: a port a server had a moment ago, closed. */
async function nobody(): Promise<string> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  await new Promise((resolve) => server.close(resolve))
  return `http://127.0.0.1:${String(port)}`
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

test('the real shell hands back what the open API answered, as it came: any status, the headers by lower-case name, and the bytes of the body', async (t) => {
  const { fake, origin } = await served(t)
  const bytes = new Uint8Array([0, 1, 127, 128, 255])
  fake.next('messages', { status: 418, headers: { 'X-Ogw-Ratelimit-Reset': '3', 'Content-Type': 'x/y' }, bytes })
  const port = fetchApi(origin)
  const response: ApiResponse = await port({
    method: 'GET',
    path: '/open-apis/im/v1/messages',
    headers: {},
    body: null,
  })
  assert.equal(response.status, 418)
  assert.equal(response.headers['x-ogw-ratelimit-reset'], '3')
  assert.equal(response.headers['content-type'], 'x/y')
  assert.deepEqual(response.body, bytes)
})

test('it sends the request as given: the method, the path with its query, the headers, a JSON body or a multipart form', async (t) => {
  const { fake, origin } = await served(t)
  const port = fetchApi(origin)
  const text = JSON.stringify({ app_id: APP_ID, app_secret: SECRET })
  const json = { 'content-type': 'application/json; charset=utf-8' }
  await port({ method: 'POST', path: TOKEN_PATH, headers: json, body: text })
  const form = new FormData()
  form.set('file_type', 'stream')
  form.set('file', new Blob([new Uint8Array([7, 8, 9])]), 'notes.md')
  await port({ method: 'POST', path: '/open-apis/im/v1/files', headers: { authorization: 'Bearer t-1' }, body: form })
  await port({
    method: 'GET',
    path: '/open-apis/im/v1/messages?container_id=oc_1&page_size=2',
    headers: {},
    body: null,
  })
  const [token, file, list] = fake.taken
  assert.ok(token && file && list)
  assert.deepEqual(
    [token.method, token.path, token.headers['content-type']],
    ['POST', TOKEN_PATH, json['content-type']],
  )
  assert.deepEqual(JSON.parse(token.body.toString()), { app_id: APP_ID, app_secret: SECRET })
  assert.deepEqual([file.method, file.route, file.headers.authorization], ['POST', 'file', 'Bearer t-1'])
  const sent = file.form?.get('file')
  assert.ok(sent instanceof File)
  assert.deepEqual(
    [file.form?.get('file_type'), sent.name, [...(await sent.bytes())]],
    ['stream', 'notes.md', [7, 8, 9]],
  )
  assert.deepEqual(
    [list.method, list.path, Object.fromEntries(list.query)],
    ['GET', '/open-apis/im/v1/messages', { container_id: 'oc_1', page_size: '2' }],
  )
})

test('a download has 60 seconds, and any other request 10; the port the plugin uses reaches Feishu as fetchApi does', async (t) => {
  assert.equal(limitOf(`${MESSAGES_PATH}/om_1/resources/file_1?type=file`), 60_000)
  assert.equal(limitOf(MESSAGES_PATH), REQUEST_LIMIT_MS)
  const { domain } = await fakeFeishu(t)
  const response = await downloadingApi(domain)({ method: 'GET', path: '/nowhere', headers: {}, body: null })
  assert.equal(response.status, 404)
})

test('a request with no full answer within the limit rejects as a temporary failure saying so, whether no answer came or its body stopped halfway', async (t) => {
  const { fake, origin } = await served(t)
  fake.next('messages', 'hang', { stall: { headers: { 'content-type': 'image/png' }, bytes: new Uint8Array(100) } })
  const port = fetchApi(origin, 300)
  for (const what of ['no answer', 'half a body']) {
    const begun = Date.now()
    const error = await failure(port({ method: 'GET', path: '/open-apis/im/v1/messages', headers: {}, body: null }))
    const took = Date.now() - begun
    assert.deepEqual([error.kind, error.message, error.code], ['transient', '飞书 0.3 秒没有回答', undefined], what)
    assert.ok(took >= 250 && took < 5000, `${what}: ${String(took)} ms`)
  }
  assert.equal(fake.taken.length, 2)
})

test('a request to an origin where nothing listens rejects as a temporary failure: 连不上飞书, with the reason node gives', async () => {
  const error = await failure(fetchApi(await nobody())({ method: 'GET', path: '/', headers: {}, body: null }))
  assert.deepEqual([error.kind, error.code], ['transient', undefined])
  assert.match(error.message, /^连不上飞书：connect ECONNREFUSED 127\.0\.0\.1:\d+$/)
})

test("by default the port goes to Feishu's open API, each request given 10 s", () => {
  assert.deepEqual([FEISHU_ORIGIN, REQUEST_LIMIT_MS], ['https://open.feishu.cn', 10_000])
})

test("the plugin's direct actions over the real shell, against the fake Feishu's own answers: one token, uploads, a download into the cache, history page by page, and a token no longer taken fetched again", async (t) => {
  const { fake, origin } = await served(t)
  const dir = scratch(t, '')
  const clock = new FakeClock()
  const cacheDir = join(dir, 'cache', 'feishu')
  const actions = new Actions({
    queue: new SendQueue(new Api(fetchApi(origin), APP_ID, SECRET, clock, () => undefined), clock),
    attachments: new Attachments(cacheDir, clock, { write: () => undefined }),
    streaming: new Streaming(clock),
    groups: { has: () => false },
  })
  const local = join(dir, 'report.md')
  writeFileSync(local, '# report\n')
  assert.equal(await actions.upload(local, 'image'), 'img_v3_1')
  assert.equal(await actions.upload(local, 'file'), 'file_v3_2')
  assert.deepEqual(
    fake.of('image').map((taken) => taken.form?.get('image_type')),
    ['message'],
  )
  assert.deepEqual(
    fake.of('file').map((taken) => [taken.form?.get('file_type'), taken.form?.get('file_name')]),
    [['stream', 'report.md']],
  )
  const pdf = new Uint8Array([37, 80, 68, 70])
  fake.resources.set('om_1/file_v3_9', {
    headers: { 'content-disposition': 'attachment; filename="r.pdf"' },
    bytes: pdf,
  })
  const path = await actions.download('om_1', 'file_v3_9', 'file')
  assert.equal(path, join(cacheDir, 'attachments', 'om_1', 'file_v3_9.pdf'))
  assert.deepEqual(new Uint8Array(readFileSync(path)), pdf)
  assert.deepEqual(Object.fromEntries(fake.of('resource')[0]?.query ?? []), { type: 'file' })
  const start = Date.UTC(2026, 11, 9)
  for (let i = 0; i < PAGE_SIZE + 2; i += 1) {
    fake.messages.push({ message_id: `om_${String(i)}`, chat_id: 'oc_1', create_time: String(start + i * 1000) })
  }
  fake.messages.push({ message_id: 'om_old', chat_id: 'oc_1', create_time: String(start - 1000) })
  fake.messages.push({ message_id: 'om_t1', chat_id: 'oc_1', thread_id: 'omt_1', create_time: String(start - 2000) })
  fake.messages.push({ message_id: 'om_t2', chat_id: 'oc_1', thread_id: 'omt_1', create_time: String(start - 500) })
  const first = await actions.history({ chat: 'oc_1', since: start })
  assert.equal(first.messages.length, PAGE_SIZE)
  assert.ok(first.cursor !== null)
  const second = await actions.history({ chat: 'oc_1', since: start }, first.cursor)
  assert.deepEqual([second.messages, second.cursor], [fake.messages.slice(PAGE_SIZE, PAGE_SIZE + 2), null])
  const topic = await actions.history({ thread: 'omt_1' })
  assert.deepEqual([topic.messages, topic.cursor], [[fake.messages.at(-1), fake.messages.at(-2)], null])
  assert.equal(fake.of('token').length, 1, 'one token for all of them')
  fake.revoke()
  await actions.history({ thread: 'omt_1' })
  assert.equal(fake.of('token').length, 2, 'Feishu took the first token no more: another was fetched')
  assert.deepEqual(
    fake
      .of('messages')
      .slice(-2)
      .map((taken) => taken.headers.authorization),
    ['Bearer t-1', 'Bearer t-2'],
  )
})
