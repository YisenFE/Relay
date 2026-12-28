// The `feishu` service's direct actions (brief seam 1; spec §8.6, §8.8, §3.3 "附件缓存"): Actions made directly on a
// fake open API port (test/fixtures/open-api.ts), the fake clock and a cache directory under the test's scratch
// directory: what `upload` sends and resolves with, where `download` writes and what it asks for, how the attachment
// cache is swept, and how `history` asks for a page and reads it.

import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { AttachmentKind } from '../src/host/contract.ts'
import { Actions, FILES_PATH, IMAGES_PATH, PAGE_SIZE } from '../src/plugins/feishu/actions.ts'
import { Api, type ApiRequest, type ApiResponse, TOKEN_PATH } from '../src/plugins/feishu/api.ts'
import { Attachments, extensionOf, KEEP_MS } from '../src/plugins/feishu/attachments.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { MESSAGES_PATH } from '../src/plugins/feishu/messages.ts'
import { SendQueue } from '../src/plugins/feishu/queue.ts'
import { Streaming } from '../src/plugins/feishu/stream.ts'
import { FakeOpenApi, granted, json } from './fixtures/open-api.ts'
import { APP_ID, atEnd, FakeClock, scratch } from './helpers.ts'

const SECRET = 'fake-secret-0e5d27a9'

/** A line the actions' log was given, its error by its system error code. */
interface Line {
  readonly level: string
  readonly event: string
  readonly code: unknown
}

/** The system error code (EACCES…) of what node:fs threw. */
function codeOf(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

/** Actions on a fake port, the fake clock and the cache directory `<scratch>/cache/feishu`, which is not made. */
function world(t: TestContext) {
  const dir = scratch(t, '')
  const clock = new FakeClock()
  const fake = new FakeOpenApi()
  const lines: Line[] = []
  const log = {
    write: (level: string, event: string, extra: { readonly error?: unknown } = {}) => {
      lines.push({ level, event, code: codeOf(extra.error) })
    },
  }
  const cacheDir = join(dir, 'cache', 'feishu')
  const api = new Api(fake.port, APP_ID, SECRET, clock, () => undefined)
  const actions = new Actions({
    queue: new SendQueue(api, clock),
    attachments: new Attachments(cacheDir, clock, log),
    streaming: new Streaming(clock),
    groups: { has: () => false },
  })
  return { dir, clock, fake, lines, cacheDir, root: join(cacheDir, 'attachments'), actions }
}

/** Has `fake` answer the token request with a token, and every other request with `answer`. */
function answering(fake: FakeOpenApi, answer: ApiResponse): void {
  fake.answer = (request) => (request.path === TOKEN_PATH ? granted('t-1') : answer)
}

/** A download's answer: `bytes` with `headers`. */
function file(bytes: readonly number[], headers: Readonly<Record<string, string>> = {}): ApiResponse {
  return { status: 200, headers, body: new Uint8Array(bytes) }
}

/** The only request other than the token's. */
function only(fake: FakeOpenApi): ApiRequest {
  const calls = fake.calls()
  assert.equal(calls.length, 1)
  const [call] = calls
  assert.ok(call)
  return call
}

/** The fields of a multipart form, the files among them as [name, bytes]. */
async function fields(body: ApiRequest['body']): Promise<[string, unknown][]> {
  assert.ok(body instanceof FormData)
  const read: [string, unknown][] = []
  for (const [key, value] of body)
    read.push([key, value instanceof File ? [value.name, [...(await value.bytes())]] : value])
  return read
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

/** Writes `path`, its directories made, as last changed `ago` ms before `now`. */
function put(path: string, now: number, ago: number): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, 'x')
  const at = new Date(now - ago)
  utimesSync(path, at, at)
}

/** The query of a request's path, as an object. */
function queryOf(request: ApiRequest): Record<string, string> {
  return Object.fromEntries(new URL(request.path, 'http://feishu').searchParams)
}

test('upload sends a picture to the images endpoint, as image_type message, and resolves with its image_key', async (t) => {
  const w = world(t)
  const path = join(w.dir, 'shot.png')
  writeFileSync(path, new Uint8Array([137, 80, 78, 71]))
  answering(w.fake, json({ code: 0, msg: 'success', data: { image_key: 'img_v3_1' } }))
  assert.equal(await w.actions.upload(path, 'image'), 'img_v3_1')
  const sent = only(w.fake)
  assert.deepEqual([sent.method, sent.path, sent.headers['authorization']], ['POST', IMAGES_PATH, 'Bearer t-1'])
  assert.deepEqual(await fields(sent.body), [
    ['image_type', 'message'],
    ['image', ['blob', [137, 80, 78, 71]]],
  ])
})

test('upload sends a file to the files endpoint, as file_type stream under its own name, and resolves with its file_key', async (t) => {
  const w = world(t)
  const path = join(w.dir, 'notes.md')
  writeFileSync(path, '# 1')
  answering(w.fake, json({ code: 0, msg: 'success', data: { file_key: 'file_v3_1' } }))
  assert.equal(await w.actions.upload(path, 'file'), 'file_v3_1')
  const sent = only(w.fake)
  assert.deepEqual([sent.method, sent.path], ['POST', FILES_PATH])
  assert.deepEqual(await fields(sent.body), [
    ['file_type', 'stream'],
    ['file_name', 'notes.md'],
    ['file', ['notes.md', [35, 32, 49]]],
  ])
})

test('an upload answered without its key is refused, permanent; a file that cannot be read fails as the file system says, before any request', async (t) => {
  const w = world(t)
  const path = join(w.dir, 'shot.png')
  writeFileSync(path, 'x')
  answering(w.fake, json({ code: 0, msg: 'success', data: { file_key: 'file_v3_1' } }))
  const error = await failure(w.actions.upload(path, 'image'))
  assert.deepEqual([error.kind, error.code, error.message], ['permanent', undefined, '飞书的回答里没有 image_key'])
  answering(w.fake, json({ code: 0, msg: 'success' }))
  assert.equal((await failure(w.actions.upload(path, 'file'))).message, '飞书的回答里没有 file_key')
  w.fake.reset()
  await assert.rejects(w.actions.upload(join(w.dir, 'missing.md'), 'file'), { code: 'ENOENT' })
  assert.equal(w.fake.requests.length, 0)
})

test('download asks for a picture as type image and the rest as type file, writes it to <cacheDir>/attachments/<message ID>/<key><extension>, the directories made, and resolves with its path', async (t) => {
  const w = world(t)
  answering(w.fake, file([1, 2, 3], { 'content-type': 'image/png' }))
  const kinds: [AttachmentKind, string][] = [
    ['image', 'image'],
    ['file', 'file'],
    ['audio', 'file'],
    ['video', 'file'],
  ]
  for (const [kind, type] of kinds) {
    const path = await w.actions.download('om_1', `key_${kind}`, kind)
    assert.equal(path, join(w.root, 'om_1', `key_${kind}.png`))
    assert.deepEqual([...readFileSync(path)], [1, 2, 3])
    const sent = w.fake.calls().at(-1)
    assert.ok(sent)
    assert.deepEqual(
      [sent.method, sent.path.split('?')[0], queryOf(sent)],
      ['GET', `${MESSAGES_PATH}/om_1/resources/key_${kind}`, { type }],
    )
  }
})

test("what download writes is its owner's alone, the directories it makes 0700 and the file 0600, and it is stamped with the plugin's clock", async (t) => {
  const w = world(t)
  answering(w.fake, file([9]))
  const path = await w.actions.download('om_1', 'file_v3_1', 'file')
  for (const dir of [join(w.dir, 'cache'), w.cacheDir, w.root, join(w.root, 'om_1')]) {
    assert.equal(statSync(dir).mode & 0o777, 0o700, dir)
  }
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.equal(statSync(path).mtimeMs, w.clock.now())
})

test('the extension a download is saved with is that of the name Content-Disposition gives, else a picture type, else none', () => {
  const cases: [Record<string, string>, string][] = [
    [{ 'content-disposition': 'attachment; filename="周报.PDF"', 'content-type': 'image/png' }, '.PDF'],
    [{ 'content-disposition': "attachment; filename*=UTF-8''%E5%91%A8%E6%8A%A5.docx" }, '.docx'],
    [{ 'content-disposition': 'attachment; filename=data.tar.gz; size=3' }, '.gz'],
    [{ 'content-disposition': 'attachment; filename="no extension"', 'content-type': 'image/jpeg' }, '.jpeg'],
    [{ 'content-disposition': 'attachment; filename="odd.p n g"', 'content-type': 'image/webp' }, '.webp'],
    [{ 'content-disposition': 'attachment; filename=".env"', 'content-type': 'image/png' }, '.png'],
    [{ 'content-disposition': 'inline', 'content-type': 'image/gif' }, '.gif'],
    [{ 'content-type': 'application/octet-stream' }, ''],
    [{}, ''],
  ]
  for (const [headers, extension] of cases) assert.equal(extensionOf(headers), extension, JSON.stringify(headers))
})

test('a download Feishu refuses rejects permanent with its code, and writes nothing', async (t) => {
  const w = world(t)
  answering(w.fake, json({ code: 234003, msg: 'File not in msg.' }, 400))
  const error = await failure(w.actions.download('om_1', 'file_v3_1', 'file'))
  assert.deepEqual([error.kind, error.code], ['permanent', 234003])
  assert.equal(existsSync(join(w.root, 'om_1')), false)
})

test('a message ID or key that is not one name of a path is a TypeError, before any request', async (t) => {
  const w = world(t)
  for (const [messageId, key] of [
    ['../om_1', 'file_v3_1'],
    ['om_1', '../../file'],
    ['om_1', ''],
  ] as const) {
    await assert.rejects(w.actions.download(messageId, key, 'file'), TypeError)
  }
  assert.equal(w.fake.requests.length, 0)
})

test('each download first sweeps the cache: what was downloaded more than 7 days before goes, a directory it empties with it, what is newer stays', async (t) => {
  const w = world(t)
  const now = w.clock.now()
  put(join(w.root, 'om_old', 'a.png'), now, KEEP_MS + 1000)
  put(join(w.root, 'om_old', 'b.png'), now, KEEP_MS)
  put(join(w.root, 'om_old', 'sub', 'c.png'), now, 0)
  const sub = join(w.root, 'om_old', 'sub')
  utimesSync(sub, new Date(now - KEEP_MS - 1000), new Date(now - KEEP_MS - 1000))
  put(join(w.root, 'om_gone', 'd.png'), now, KEEP_MS + 1000)
  put(join(w.root, '.DS_Store'), now, KEEP_MS + 1000)
  put(join(w.root, 'stray'), now, 1000)
  answering(w.fake, file([1]))
  await w.actions.download('om_new', 'file_v3_1', 'file')
  assert.equal(existsSync(join(w.root, 'om_old', 'a.png')), false, 'downloaded more than 7 days before')
  assert.equal(existsSync(join(w.root, 'om_old', 'b.png')), true, 'downloaded 7 days before to the ms')
  assert.equal(existsSync(sub), false, 'an old directory in a message directory goes, whatever is in it')
  assert.equal(existsSync(join(w.root, 'om_gone')), false, 'emptied')
  assert.equal(existsSync(join(w.root, '.DS_Store')), false, 'another old file of the cache')
  assert.equal(existsSync(join(w.root, 'stray')), true)
  assert.equal(existsSync(join(w.root, 'om_new', 'file_v3_1')), true)
  assert.equal(KEEP_MS, 7 * 24 * 3600 * 1000)
})

test('a download is kept 7 days on the clock that stamped it: a download 7 days on leaves it, one a moment later sweeps it', async (t) => {
  const w = world(t)
  answering(w.fake, file([1]))
  const first = await w.actions.download('om_1', 'file_v3_1', 'file')
  w.clock.advance(KEEP_MS)
  await w.actions.download('om_2', 'file_v3_2', 'file')
  assert.equal(existsSync(first), true)
  w.clock.advance(1)
  await w.actions.download('om_2', 'file_v3_3', 'file')
  assert.deepEqual([existsSync(first), existsSync(join(w.root, 'om_1'))], [false, false])
  assert.deepEqual(
    [existsSync(join(w.root, 'om_2', 'file_v3_2')), existsSync(join(w.root, 'om_2', 'file_v3_3'))],
    [true, true],
  )
})

test('a sweep with no cache yet does nothing and says nothing; a sweep that fails is logged, and the download goes on', async (t) => {
  const w = world(t)
  answering(w.fake, file([1]))
  await w.actions.download('om_1', 'file_v3_1', 'file')
  assert.deepEqual(w.lines, [], 'no cache yet: nothing to sweep, and nothing to say')
  const locked = join(w.root, 'om_locked')
  mkdirSync(locked)
  chmodSync(locked, 0o000)
  atEnd(t, () => {
    chmodSync(locked, 0o700)
  })
  const path = await w.actions.download('om_2', 'file_v3_2', 'file')
  assert.equal(existsSync(path), true)
  assert.deepEqual(w.lines, [{ level: 'warn', event: 'attachments.sweep-failed', code: 'EACCES' }])
})

test('history of the main chat asks for its messages from `since` on, in whole seconds, oldest first, a page of 50; the cursor of a page asks for the next', async (t) => {
  const w = world(t)
  answering(w.fake, json({ code: 0, data: { has_more: true, page_token: 'p2', items: [{ message_id: 'om_1' }] } }))
  const since = Date.UTC(2026, 11, 9, 8, 0, 0) + 999
  assert.deepEqual(await w.actions.history({ chat: 'oc_1', since }), {
    messages: [{ message_id: 'om_1' }],
    cursor: 'p2',
  })
  await w.actions.history({ chat: 'oc_1', since }, 'p2')
  const [first, second] = w.fake.calls()
  assert.ok(first && second)
  const query = {
    container_id_type: 'chat',
    container_id: 'oc_1',
    start_time: String(Date.UTC(2026, 11, 9, 8, 0, 0) / 1000),
    sort_type: 'ByCreateTimeAsc',
    page_size: '50',
  }
  assert.deepEqual([first.method, first.path.split('?')[0], queryOf(first)], ['GET', MESSAGES_PATH, query])
  assert.deepEqual(queryOf(second), { ...query, page_token: 'p2' })
  assert.equal(PAGE_SIZE, 50)
})

test('history of a topic asks for its messages newest first, by no time', async (t) => {
  const w = world(t)
  answering(w.fake, json({ code: 0, data: { has_more: false, items: [] } }))
  assert.deepEqual(await w.actions.history({ thread: 'omt_1' }), { messages: [], cursor: null })
  assert.deepEqual(queryOf(only(w.fake)), {
    container_id_type: 'thread',
    container_id: 'omt_1',
    sort_type: 'ByCreateTimeDesc',
    page_size: '50',
  })
})

test('a page has a cursor only when Feishu says there are more and gives a page_token; its messages are the items, none without a list', async (t) => {
  const w = world(t)
  const pages: [unknown, unknown][] = [
    [
      { has_more: false, page_token: 'p3', items: [{ message_id: 'om_9' }] },
      { messages: [{ message_id: 'om_9' }], cursor: null },
    ],
    [
      { has_more: true, items: [] },
      { messages: [], cursor: null },
    ],
    [
      { has_more: true, page_token: 'p4', items: { message_id: 'om_9' } },
      { messages: [], cursor: 'p4' },
    ],
    [undefined, { messages: [], cursor: null }],
  ]
  for (const [data, page] of pages) {
    answering(w.fake, json({ code: 0, data }))
    assert.deepEqual(await w.actions.history({ thread: 'omt_1' }), page, JSON.stringify(data))
  }
})
