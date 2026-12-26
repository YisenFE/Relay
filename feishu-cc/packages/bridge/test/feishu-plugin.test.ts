// The `feishu` plugin (M5 tickets 23, 26): its logic at the host seam (brief seam 1; spec §8.9 "测试"), in the world of
// feishu-world.ts, the bridge started through its one entry on the `feishu` fixture of test/fixtures/feishu-plugins/;
// its service as a plugin reaches it through the kernel (the user fixture of test/fixtures/feishu-user-plugins/); then
// its real entry, index.ts, made without being activated; and its contract. Its long connection is
// feishu-connection.test.ts's (ticket 24).

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { delivery, type Entry, inbound, type Json, type Store } from '../src/host/contract.ts'
import { RETRY_MS, RETRY_TEXT } from '../src/host/fault.ts'
import {
  type Card,
  type ConnectionChange,
  DEFAULT_PRIORITY,
  DISCONNECT_REASONS,
  FEISHU_ERROR_KINDS,
  feishu,
  FeishuError,
  feishuConnection,
  feishuInbound,
  feishuRecalled,
  feishuReplied,
  PRIORITIES,
} from '../src/plugins/feishu/contract.ts'
import { plugin } from '../src/plugins/feishu/index.ts'
import { type ApiRequest, type ApiResponse, TOKEN_PATH } from '../src/plugins/feishu/api.ts'
import { KEEP_MS } from '../src/plugins/feishu/attachments.ts'
import { CARDS_PATH } from '../src/plugins/feishu/cardkit.ts'
import { MESSAGES_PATH } from '../src/plugins/feishu/messages.ts'
import { STREAMING_MS } from '../src/plugins/feishu/stream.ts'
import { powerEvent } from '../src/plugins/power/contract.ts'
import { OTHER_APP, OTHER_SECRET, ROOT, SECRET, world } from './feishu-world.ts'
import { connections } from './fixtures/connections.ts'
import { bound, user } from './fixtures/feishu-user.ts'
import { probe } from './fixtures/intake.ts'
import { keychain } from './fixtures/keychain.ts'
import { granted, json, jsonOf, openApi } from './fixtures/open-api.ts'
import { APP_ID, FakeClock, logLines, until } from './helpers.ts'

/** The root of the plugin that uses the `feishu` service through the kernel. */
const USER_ROOT = fileURLToPath(new URL('fixtures/feishu-user-plugins/', import.meta.url))
/** Why the fake keychain does not give the secret of APP_ID. */
const MISSING = `钥匙串里没有 feishu-cc / ${APP_ID}`

test("a keychain without the secret fails feishu's setup: failed, paused by the fault boundary, the reason in plugin.failed, no connection opened; a minute later it reads it and is active, holding its connection", async (t) => {
  const w = world(t, {})
  await w.start()
  assert.equal(w.state(), 'failed')
  const reason = (await w.view())?.reason ?? ''
  assert.ok(reason.includes(MISSING), reason)
  assert.deepEqual((await w.view())?.held, { kind: 'paused', message: '启动失败' })
  assert.deepEqual(await w.notices(), [['plugin.failed', `插件 feishu 启动失败：${reason}；${RETRY_TEXT}`]])
  const text = await w.statusText()
  assert.ok(text.includes(`  feishu：failed（${reason}；被故障边界暂停，等重试：启动失败）`), text.join('\n'))
  assert.deepEqual(keychain.reads, [APP_ID])
  assert.deepEqual([connections.opened, w.explain().scopes.resources], [[], []], 'no connection without the secret')
  keychain.put(APP_ID, SECRET)
  await w.walk(RETRY_MS - 1)
  assert.equal(w.state(), 'failed')
  assert.deepEqual(keychain.reads, [APP_ID], 'not read again before the minute is up')
  await w.walk(1)
  assert.equal(w.state(), 'active')
  assert.deepEqual(keychain.reads, [APP_ID, APP_ID])
  assert.equal((await w.view())?.held, null)
  assert.deepEqual(w.explain().scopes.resources, ['feishu:ws'], 'it holds its connection')
  assert.deepEqual(
    connections.live().map((connection) => connection.credentials),
    [{ appId: APP_ID, appSecret: SECRET }],
  )
})

test('each generation reads the secret once, in its setup(): a new App ID reads it again, and so does the plugin turned off and on; a reload that leaves the feishu section alone reads nothing', async (t) => {
  const w = world(t, {})
  keychain.put(APP_ID, SECRET)
  keychain.put(OTHER_APP, OTHER_SECRET)
  const bridge = await w.start()
  assert.equal(w.state(), 'active')
  assert.deepEqual(keychain.reads, [APP_ID])
  await w.reload({ defaultNew: true })
  assert.deepEqual(keychain.reads, [APP_ID], 'another section changed: the same object runs on')
  await w.reload({ appId: OTHER_APP })
  assert.equal(w.state(), 'active')
  assert.deepEqual(bridge.builtWith('feishu'), { feishu: { app_id: OTHER_APP } })
  assert.deepEqual(keychain.reads, [APP_ID, OTHER_APP], 'the new generation read the secret of its App ID')
  await w.reload({ appId: OTHER_APP, on: false })
  assert.equal(w.state(), 'disabled')
  await w.reload({ appId: OTHER_APP })
  assert.equal(w.state(), 'active')
  assert.deepEqual(keychain.reads, [APP_ID, OTHER_APP, OTHER_APP], 'turned off and on, the same App ID is read again')
  assert.deepEqual(await w.notices(), [])
})

test('a new App ID the keychain has no secret for is refused as an upgrade: the plugin goes on as it was, and the status says why the configuration is not in effect', async (t) => {
  const w = world(t, {})
  keychain.put(APP_ID, SECRET)
  const bridge = await w.start()
  await w.reload({ appId: OTHER_APP })
  assert.equal(w.state(), 'active')
  assert.deepEqual(bridge.builtWith('feishu'), { feishu: { app_id: APP_ID } }, 'still the generation of the old App ID')
  assert.deepEqual(keychain.reads, [APP_ID, OTHER_APP])
  const rejected = (await w.status()).config.rejected?.message ?? ''
  assert.match(rejected, /^配置没有生效：在跑的插件换代被内核拒绝（UPGRADE_FAILED）/)
  assert.ok(rejected.includes(`钥匙串里没有 feishu-cc / ${OTHER_APP}`), rejected)
  assert.deepEqual(await w.notices(), [['config.rejected', rejected]])
})

test('the secret is written to neither the log nor the status', async (t) => {
  const w = world(t, {})
  await w.start()
  keychain.put(APP_ID, SECRET)
  keychain.put(OTHER_APP, OTHER_SECRET)
  await w.walk(RETRY_MS)
  await w.reload({ appId: OTHER_APP })
  assert.deepEqual(keychain.reads, [APP_ID, APP_ID, OTHER_APP], 'failed once, then read twice')
  const status = JSON.stringify(await w.status())
  const log = readFileSync(w.logFile, 'utf8')
  for (const secret of [SECRET, OTHER_SECRET]) {
    assert.ok(!log.includes(secret), 'not in the log')
    assert.ok(!status.includes(secret), 'not in the status')
  }
  assert.ok(log.includes(MISSING), 'the log does have the reason the first read failed')
})

test('the plugin publishes feishu/connection, feishu/inbound, feishu/recalled and feishu/replied, observation hooks the kernel takes as such', async (t) => {
  const w = world(t, {})
  keychain.put(APP_ID, SECRET)
  await w.start()
  const published = w.explain().hooks.filter((h) => h.owner === 'feishu')
  assert.deepEqual(
    published.map((h) => [h.id, h.kind, h.keyed, h.errors]),
    [
      ['feishu/connection', 'parallel', false, 'report'],
      ['feishu/inbound', 'parallel', false, 'report'],
      ['feishu/recalled', 'parallel', false, 'report'],
      ['feishu/replied', 'parallel', false, 'report'],
    ],
  )
})

/** Writes `path`, its directories made, as last changed `ago` ms before `now`. */
function put(path: string, now: number, ago: number): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, 'x')
  const at = new Date(now - ago)
  utimesSync(path, at, at)
}

test("each generation's setup() sweeps the attachment cache under the cache directory the host names: what was downloaded more than 7 days before goes, what is newer stays; with no cache there, it starts all the same and says nothing", async (t) => {
  const w = world(t, {})
  keychain.put(APP_ID, SECRET)
  const attachments = join(w.cacheDir, 'attachments')
  const now = w.clock.now()
  put(join(attachments, 'om_old', 'a.png'), now, KEEP_MS + 1000)
  put(join(attachments, 'om_new', 'b.png'), now, KEEP_MS)
  await w.start()
  assert.equal(w.state(), 'active')
  assert.deepEqual(
    [existsSync(join(attachments, 'om_old')), existsSync(join(attachments, 'om_new', 'b.png'))],
    [false, true],
  )
  const none = world(t, {})
  keychain.put(APP_ID, SECRET)
  await none.start()
  assert.equal(none.state(), 'active')
  assert.equal(existsSync(none.cacheDir), false, 'no download, no cache: the sweep made nothing')
  assert.deepEqual(
    logLines(none.logFile).filter((line) => String(line['event']).startsWith('attachments.')),
    [],
    'and wrote no line',
  )
})

test('a plugin that lists the feishu service in deps gets its actions through the kernel: a download lands in <cache root>/feishu/attachments/<message ID>/, as this app, with its secret', async (t) => {
  const w = world(t, {}, [ROOT, USER_ROOT])
  keychain.put(APP_ID, SECRET)
  openApi.answer = (request) =>
    request.path === TOKEN_PATH
      ? granted('t-1')
      : { status: 200, headers: { 'content-type': 'image/png' }, body: new Uint8Array([1, 2]) }
  await w.start()
  assert.ok(user.feishu, 'the user started once feishu provided its service')
  const path = await user.feishu.download('om_1', 'img_v3_1', 'image')
  assert.equal(path, join(w.cacheDir, 'attachments', 'om_1', 'img_v3_1.png'))
  assert.deepEqual([...readFileSync(path)], [1, 2])
  const [token] = openApi.requests
  assert.deepEqual(jsonOf(token), { app_id: APP_ID, app_secret: SECRET })
})

test("an action that fails reaches its caller through the kernel as the kernel's error for a provider that threw, the FeishuError its cause", async (t) => {
  const w = world(t, {}, [ROOT, USER_ROOT])
  keychain.put(APP_ID, SECRET)
  openApi.answer = (request) =>
    request.path === TOKEN_PATH ? granted('t-1') : json({ code: 230002, msg: 'Bot/User can NOT be out of the chat.' })
  await w.start()
  assert.ok(user.feishu)
  await assert.rejects(user.feishu.history({ thread: 'omt_1' }), (error: unknown) => {
    assert.ok(error instanceof Error && 'code' in error && 'plugin' in error)
    assert.deepEqual([error.code, error.plugin], ['HANDLER', 'feishu'])
    assert.ok(error.cause instanceof FeishuError)
    assert.deepEqual([error.cause.kind, error.cause.code], ['permanent', 230002])
    return true
  })
})

test('a new App ID is a new generation with its own token: the service its user holds calls on as the new app, with its secret', async (t) => {
  const w = world(t, {}, [ROOT, USER_ROOT])
  keychain.put(APP_ID, SECRET)
  keychain.put(OTHER_APP, OTHER_SECRET)
  await w.start()
  assert.ok(user.feishu)
  const service = user.feishu
  await service.history({ thread: 'omt_1' })
  await w.reload({ appId: OTHER_APP })
  await service.history({ thread: 'omt_1' })
  const tokens = openApi.requests.filter((request) => request.path === TOKEN_PATH)
  assert.deepEqual(tokens.map(jsonOf), [
    { app_id: APP_ID, app_secret: SECRET },
    { app_id: OTHER_APP, app_secret: OTHER_SECRET },
  ])
  assert.deepEqual(
    openApi.calls().map((request) => request.headers['authorization']),
    ['Bearer t-1', 'Bearer t-2'],
  )
})

/** Feishu's answer to a message sent: its ID, and its chat's. */
function sentAnswer(messageId: string): ApiResponse {
  return json({ code: 0, data: { message_id: messageId, chat_id: 'oc_a' } })
}

test('a plugin that lists the feishu service in deps sends, replies and patches through the kernel: each request goes to Feishu as this app', async (t) => {
  const w = world(t, {}, [ROOT, USER_ROOT])
  keychain.put(APP_ID, SECRET)
  openApi.answer = (request) => (request.path === TOKEN_PATH ? granted('t-1') : sentAnswer('om_9'))
  await w.start()
  assert.ok(user.feishu)
  assert.deepEqual(await user.feishu.send({ user: 'ou_a' }, { text: 'hi' }), { messageId: 'om_9', chatId: 'oc_a' })
  assert.deepEqual(await user.feishu.reply('om_1', 'oc_a', { text: 'hi' }), {
    messageId: 'om_9',
    chatId: 'oc_a',
    threadId: null,
  })
  assert.equal(await user.feishu.patch('om_1', { schema: '2.0' }), 'sent')
  assert.deepEqual(
    openApi.calls().map((request) => [request.method, request.path, request.headers['authorization']]),
    [
      ['POST', `${MESSAGES_PATH}?receive_id_type=open_id`, 'Bearer t-1'],
      ['POST', `${MESSAGES_PATH}/om_1/reply`, 'Bearer t-1'],
      ['PATCH', `${MESSAGES_PATH}/om_1`, 'Bearer t-1'],
    ],
  )
})

test('turned off by the configuration, the plugin stops its queue: a message waiting behind one whose request is out rejects stopped, and so does one sent after; the one out settles as Feishu answers it, and nothing more is sent', async (t) => {
  const w = world(t, {})
  keychain.put(APP_ID, SECRET)
  const held = Promise.withResolvers<ApiResponse>()
  openApi.answer = (request) => (request.path === TOKEN_PATH ? granted('t-1') : held.promise)
  await w.start()
  const actions = bound.feishu
  assert.ok(actions, "the generation's actions")
  const first = actions.send({ user: 'ou_a' }, { text: 'out' })
  const second = actions.send({ user: 'ou_a' }, { text: 'behind' })
  await until(() => openApi.calls().length === 1)
  await w.reload({ on: false })
  assert.equal(w.state(), 'disabled')
  const stopped = (error: unknown): boolean => {
    assert.ok(error instanceof FeishuError)
    assert.deepEqual([error.kind, error.message], ['stopped', '插件停下了，这个请求不再发'])
    return true
  }
  await assert.rejects(second, stopped)
  await assert.rejects(actions.send({ user: 'ou_b' }, { text: 'after' }), stopped)
  held.resolve(sentAnswer('om_1'))
  assert.deepEqual(await first, { messageId: 'om_1', chatId: 'oc_a' })
  assert.equal(openApi.calls().length, 1)
})

/** Feishu's answer to what a stream sends: the token, a card entity made, its message sent, a card entity written. */
function streamAnswer(request: ApiRequest): ApiResponse {
  if (request.path === TOKEN_PATH) return granted('t-1')
  if (request.path === CARDS_PATH) return json({ code: 0, data: { card_id: 'card_1' } })
  if (request.path.startsWith(MESSAGES_PATH)) return sentAnswer('om_9')
  return json({ code: 0, data: {} })
}

/** A card of one markdown element, md, whose content is `text`. */
function textCard(text: string): Card {
  return { schema: '2.0', body: { elements: [{ tag: 'markdown', element_id: 'md', content: text }] } }
}

test('a plugin that lists the feishu service in deps streams a card through the kernel: the card entity made and its message sent as this app; the handle it gets writes and closes the card', async (t) => {
  const w = world(t, {}, [ROOT, USER_ROOT])
  keychain.put(APP_ID, SECRET)
  openApi.answer = streamAnswer
  await w.start()
  assert.ok(user.feishu)
  const handle = await user.feishu.stream({ user: 'ou_a' }, textCard('a'))
  assert.deepEqual([handle.messageId, handle.cardId], ['om_9', 'card_1'])
  await handle.write(textCard('ab'))
  await handle.close()
  assert.deepEqual(
    openApi.calls().map((request) => [request.method, request.path, request.headers['authorization']]),
    [
      ['POST', CARDS_PATH, 'Bearer t-1'],
      ['POST', `${MESSAGES_PATH}?receive_id_type=open_id`, 'Bearer t-1'],
      ['PUT', `${CARDS_PATH}/card_1/elements/md/content`, 'Bearer t-1'],
      ['PATCH', `${CARDS_PATH}/card_1/settings`, 'Bearer t-1'],
    ],
  )
})

test("a generation's intake asks the record its stream keeps (IntakeParts.streaming): the card of a stream made is streaming, another message's not; no more once closed; unclosed, until 10 minutes on the plugin's clock", async (t) => {
  const w = world(t, {})
  keychain.put(APP_ID, SECRET)
  openApi.answer = streamAnswer
  await w.start()
  const actions = bound.feishu
  const parts = probe.parts
  assert.ok(actions && parts, "the generation's actions, and the parts its intake was given")
  const closed = await actions.stream({ user: 'ou_a' }, textCard('a'))
  assert.deepEqual([parts.streaming(closed.messageId), parts.streaming('om_other')], [true, false])
  await closed.close()
  assert.equal(parts.streaming(closed.messageId), false)
  const left = await actions.stream({ user: 'ou_a' }, textCard('b'))
  await w.walk(STREAMING_MS - 1)
  assert.equal(parts.streaming(left.messageId), true)
  await w.walk(1)
  assert.equal(parts.streaming(left.messageId), false)
})

test("turned off by the configuration, a stream's handle rejects stopped, a write and a close, and sends nothing more", async (t) => {
  const w = world(t, {})
  keychain.put(APP_ID, SECRET)
  openApi.answer = streamAnswer
  await w.start()
  const actions = bound.feishu
  assert.ok(actions, "the generation's actions")
  const handle = await actions.stream({ user: 'ou_a' }, textCard('a'))
  const sent = openApi.calls().length
  await w.reload({ on: false })
  assert.equal(w.state(), 'disabled')
  const stopped = (error: unknown): boolean => {
    assert.ok(error instanceof FeishuError)
    assert.deepEqual([error.kind, error.message], ['stopped', '插件停下了，这个请求不再发'])
    return true
  }
  await assert.rejects(handle.write(textCard('ab')), stopped)
  await assert.rejects(handle.close(), stopped)
  assert.equal(openApi.calls().length, sent)
})

/** A store that keeps its entries in memory, for a factory called outside the bridge. */
function memoryStore(): Store {
  const entries = new Map<string, Json>()
  return {
    get: (key) => entries.get(key),
    set: (key, value) => {
      entries.set(key, value)
    },
    delete: (key) => {
      entries.delete(key)
    },
    list: (): readonly Entry[] => [...entries].map(([key, value]) => ({ key, value })),
  }
}

test("index.ts makes the plugin on its real ports, without activating it: named feishu, versioned as the bridge, reading the feishu section, publishing the contract's hooks, providing the feishu service and listing power.event in optional", () => {
  const made = plugin.factory({
    config: { feishu: { app_id: APP_ID } },
    store: memoryStore(),
    log: { write: () => undefined },
    clock: new FakeClock(),
    report: () => undefined,
    current: Promise.resolve(),
    cacheDir: '/cache/feishu',
    installed: () => [],
    status: () => assert.fail('no plugin asked'),
  })
  assert.deepEqual(plugin.sections, ['feishu'])
  assert.deepEqual([made.name, made.version], ['feishu', manifest.version])
  assert.ok('setup' in made && typeof made.setup === 'function', 'its setup, never called here, reads the keychain')
  assert.ok('publishes' in made && 'provides' in made && 'deps' in made && 'optional' in made)
  assert.deepEqual(made.publishes, [feishuConnection, feishuInbound, feishuRecalled, feishuReplied])
  assert.deepEqual(made.deps, [inbound, delivery], 'what the intake hands events to: the entry, and a recall delivery')
  assert.deepEqual(made.provides, [feishu], 'declared; each generation binds it in its setup()')
  assert.deepEqual(made.optional, [powerEvent], 'the hook itself, which each generation taps in its setup()')
})

test('the contract: the feishu service with its actions, the priorities first to last, P1 by default, FeishuError of five kinds with a Feishu code, and the four hooks with their ids', () => {
  assert.deepEqual(
    [feishu.id, feishu.methods],
    ['feishu', ['download', 'history', 'patch', 'react', 'reply', 'send', 'stream', 'unreact', 'upload']],
  )
  assert.deepEqual([PRIORITIES, DEFAULT_PRIORITY], [['P0', 'P1', 'P2'], 'P1'])
  assert.deepEqual(FEISHU_ERROR_KINDS, ['transient', 'permanent', 'streaming', 'too-large', 'stopped'])
  for (const kind of FEISHU_ERROR_KINDS) {
    const error = new FeishuError(kind, `failed: ${kind}`, 230020)
    assert.ok(error instanceof Error)
    assert.deepEqual(
      [error.name, error.message, error.kind, error.code],
      ['FeishuError', `failed: ${kind}`, kind, 230020],
    )
  }
  const stopped = new FeishuError('stopped', '插件在停')
  assert.equal(stopped.code, undefined, 'no code when Feishu gave none')
  assert.deepEqual(
    [feishuConnection.id, feishuInbound.id, feishuRecalled.id, feishuReplied.id],
    ['feishu/connection', 'feishu/inbound', 'feishu/recalled', 'feishu/replied'],
  )
  assert.deepEqual(DISCONNECT_REASONS, ['network', 'credentials', 'failed'])
  const changes: ConnectionChange[] = [
    { state: 'connected', at: 1 },
    ...DISCONNECT_REASONS.map((reason) => ({ state: 'disconnected' as const, at: 2, reason })),
  ]
  assert.deepEqual(
    changes.map((change) => change.state),
    ['connected', 'disconnected', 'disconnected', 'disconnected'],
  )
})
