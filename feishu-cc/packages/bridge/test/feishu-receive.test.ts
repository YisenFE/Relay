// The `feishu` plugin receiving messages (M5 ticket 30; spec §8.5 "交给谁", "配对", §4.4 step 3, §16.3 "密钥被飞书拒绝")
// at the host seam (brief seam 1), in the world of feishu-world.ts: the `feishu` fixture on the fake long connections,
// whose events a test hands over and sees answered (the handler fulfils) or not (it throws); the core real, its rows
// read through the claimer of test/fixtures/pair-plugins/ (inbound.get) or its store; the receiver of
// test/fixtures/feishu-receive-plugins/ hearing feishu.inbound and holding the main chat's `/hold`; the watcher of
// feishu.connection; replies and tokens on the fake open API; pairing codes from POST /admin/pair. How a message reads
// is feishu-normalize.test.ts's; the same over the real shells, feishu-receive-real.test.ts's.

import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { TOKEN_PATH } from '../src/plugins/feishu/api.ts'
import { MENU_EVENT } from '../src/plugins/feishu/clicks.ts'
import { REBUILD_MS } from '../src/plugins/feishu/connection.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { MESSAGE_EVENT } from '../src/plugins/feishu/normalize.ts'
import type { FeishuEvent } from '../src/plugins/feishu/plugin.ts'
import { PUBLISH_LIMIT_MS } from '../src/plugins/feishu/publish.ts'
import { RECALL_EVENT } from '../src/plugins/feishu/recall.ts'
import { PAIR_FAILED_REPLY, PAIRED_REPLY } from '../src/plugins/feishu/receive.ts'
import { LINK_ROOT, reportLine, settle } from './feishu-link.ts'
import { OTHER_APP, OTHER_SECRET, ROOT, SECRET, world } from './feishu-world.ts'
import { connections, type FakeConnection } from './fixtures/connections.ts'
import { receiving } from './fixtures/feishu-receive.ts'
import { bound } from './fixtures/feishu-user.ts'
import { watch } from './fixtures/feishu-watch.ts'
import { PROBE } from './fixtures/intake.ts'
import { keychain } from './fixtures/keychain.ts'
import { granted, json, jsonOf, openApi } from './fixtures/open-api.ts'
import { APP_ID, logLines, until } from './helpers.ts'
import { inbound, PAIR_ROOT, UNPAIRABLE } from './pair-world.ts'

/** The root of the receiver, which hears feishu.inbound and holds `/hold`. */
const RECEIVE_ROOT = fileURLToPath(new URL('fixtures/feishu-receive-plugins/', import.meta.url))

/** The person on the allowlist, and one who is not. */
const USER = 'ou_fake_user'
const STRANGER = 'ou_fake_stranger'

/** The one-to-one chat with the bot. */
const CHAT = 'oc_fake_p2p_chat'

/** A message as a test sends it: its ID, its create_time, and what differs from a text of USER's in the main chat. */
interface Sent {
  readonly id: string
  readonly at: number
  readonly text?: string
  readonly sender?: string
  readonly senderType?: string
  readonly chatType?: string
  readonly chatId?: string
  readonly threadId?: string
  readonly type?: string
  readonly content?: object
}

/** The event of `sent`, as the SDK hands it over: the header's fields and the event's merged (research §5). */
function event(sent: Sent): FeishuEvent {
  const topic =
    sent.threadId === undefined ? {} : { thread_id: sent.threadId, root_id: 'om_root', parent_id: 'om_root' }
  return {
    schema: '2.0',
    event_id: `ev_${sent.id}`,
    event_type: MESSAGE_EVENT,
    create_time: String(sent.at),
    app_id: APP_ID,
    tenant_key: 'fake_tenant_key',
    message: {
      message_id: sent.id,
      chat_id: sent.chatId ?? CHAT,
      chat_type: sent.chatType ?? 'p2p',
      create_time: String(sent.at),
      message_type: sent.type ?? 'text',
      content: JSON.stringify(sent.content ?? { text: sent.text ?? '你好' }),
      ...topic,
    },
    sender: {
      sender_id: { open_id: sent.sender ?? USER },
      sender_type: sent.senderType ?? 'user',
      tenant_key: 'fake_tenant_key',
    },
  }
}

/** Hands `sent` over on `connection`; resolves with 'answered' once the handler fulfils, or with what it threw. */
function deliver(connection: FakeConnection, sent: Sent): Promise<unknown> {
  return connection.deliver(MESSAGE_EVENT, event(sent)).then(
    () => 'answered',
    (error: unknown) => error,
  )
}

/** The row of `key` as the core registered it, what of it the plugin decides: undefined for none. */
function row(key: string) {
  const got = inbound().get(key)
  return got && { threadId: got.threadId, createTime: got.createTime, text: got.text, attachments: got.attachments }
}

/** Where the row of `key` stands: its path and state. */
function standing(key: string): [string, string] | undefined {
  const got = inbound().get(key)
  return got && [got.path, got.state]
}

/** The log's lines of `event`: level, the facts, and the error's first line when there is one. */
function lines(logFile: string, event: string): unknown[][] {
  return logLines(logFile)
    .filter((line) => line['event'] === event)
    .map((line) => [line['level'], line['detail'], ...('error' in line ? [String(line['error']).split('\n')[0]] : [])])
}

/**
 * A bridge on the `feishu` fixture, the claimer, the receiver and the watcher, with USER alone on the allowlist and
 * APP_ID's secret in the keychain; started, its connection up at `up`, and the clock 5 s on, so that a message created
 * now is live.
 */
async function receiver(t: TestContext) {
  const w = world(t, { allowlist: [USER] }, [ROOT, PAIR_ROOT, RECEIVE_ROOT, LINK_ROOT])
  keychain.put(APP_ID, SECRET)
  receiving.reset()
  await w.start()
  const connection = connections.last()
  const up = w.clock.now()
  connection.ready()
  await w.walk(5000)
  return { ...w, connection, up }
}

test('one-to-one messages go to claim, in the main chat and in a topic: each registered as the event has it, its path by the moment the instance it came over came up; one created before 2 s after that is catchup, discarded and logged why, and from then on live and routed', async (t) => {
  const w = await receiver(t)
  const now = w.clock.now()
  const picture = { type: 'image', content: { image_key: 'img_fake_picture' } }
  assert.equal(await deliver(w.connection, { id: 'om_early', at: w.up + 1999, text: '早了' }), 'answered')
  assert.equal(await deliver(w.connection, { id: 'om_main', at: w.up + 2000, text: '主界面' }), 'answered')
  assert.equal(await deliver(w.connection, { id: 'om_topic', at: now, text: '话题里', threadId: 'omt_t' }), 'answered')
  assert.equal(await deliver(w.connection, { id: 'om_picture', at: now, ...picture }), 'answered')
  assert.deepEqual(row('om_early'), { threadId: null, createTime: w.up + 1999, text: '早了', attachments: [] })
  assert.deepEqual(row('om_main'), { threadId: null, createTime: w.up + 2000, text: '主界面', attachments: [] })
  assert.deepEqual(row('om_topic'), { threadId: 'omt_t', createTime: now, text: '话题里', attachments: [] })
  assert.deepEqual(row('om_picture'), {
    threadId: null,
    createTime: now,
    text: '',
    attachments: [{ kind: 'image', key: 'img_fake_picture', name: null }],
  })
  assert.deepEqual(['om_early', 'om_main', 'om_topic', 'om_picture'].map(standing), [
    ['catchup', 'discarded'],
    ['live', 'awaiting_pick'],
    ['live', 'awaiting_pick'],
    ['live', 'awaiting_pick'],
  ])
  await settle()
  assert.deepEqual(openApi.requests, [], 'the plugin replies to none of them: only a pairing gets a reply')
  assert.deepEqual(lines(w.logFile, 'inbound.claimed')[0], [
    'info',
    { key: 'om_early', threadId: null, state: 'discarded', path: 'catchup', reason: 'before-connect', ageMs: 3001 },
  ])
})

test('of the events Feishu sends, the plugin has handlers for messages, recalls and menu clicks alone (the menu ticket 31’s), none for a reaction, which the SDK answers by itself (the probe is the test fixture’s)', async (t) => {
  const w = await receiver(t)
  assert.deepEqual(Object.keys(w.connection.listener.events), [MESSAGE_EVENT, RECALL_EVENT, MENU_EVENT, PROBE])
})

test('a recall takes the message back in the core before the handler awaits anything; one that names no message is answered and does nothing', async (t) => {
  const w = await receiver(t)
  await deliver(w.connection, { id: 'om_back', at: w.clock.now() })
  assert.deepEqual(standing('om_back'), ['live', 'awaiting_pick'])
  const recalled = w.connection.deliver(RECALL_EVENT, { message_id: 'om_back', chat_id: CHAT })
  assert.deepEqual(standing('om_back'), ['live', 'discarded'])
  await recalled
  await w.connection.deliver(RECALL_EVENT, { chat_id: CHAT })
  assert.deepEqual(
    lines(w.logFile, 'message.recalled').map(([, detail]) => detail),
    [{ messageId: 'om_back', outcome: 'withdrawn' }],
  )
})

test('claim is called before the handler awaits anything, and Feishu is answered only once claim returned: a text command its handler holds holds the answer', async (t) => {
  const w = await receiver(t)
  let answered = false
  const delivered = w.connection.deliver(MESSAGE_EVENT, event({ id: 'om_hold', at: w.clock.now(), text: '/hold' }))
  void delivered.then(() => {
    answered = true
  })
  assert.deepEqual(standing('om_hold'), ['live', 'received'], 'registered before the handler returned to its caller')
  await until(() => receiving.holding() === 1)
  await settle()
  assert.equal(answered, false, 'not answered while claim waits for the command')
  receiving.letGo()
  await delivered
  assert.deepEqual(standing('om_hold'), ['live', 'handled'])
})

test("a new App ID: a message the new generation's connection hands over once the upgrade committed is claimed, no STALE; one the old connection hands over as it closes is refused by the kernel, STALE: the handler throws, so Feishu is not answered, and a warning is logged", async (t) => {
  const w = await receiver(t)
  keychain.put(OTHER_APP, OTHER_SECRET)
  const old = w.connection
  const late: Promise<unknown>[] = []
  old.onClose = () => {
    late.push(deliver(old, { id: 'om_late', at: w.clock.now() }))
  }
  await w.reload({ appId: OTHER_APP, allowlist: [USER] })
  const [outcome] = await Promise.all(late)
  assert.ok(outcome instanceof KernelError && outcome.code === 'STALE', String(outcome))
  assert.equal(row('om_late'), undefined)
  assert.deepEqual(
    lines(w.logFile, 'message.claim-failed').map(([level, detail]) => [level, detail]),
    [['warn', { messageId: 'om_late' }]],
  )
  const fresh = connections.last()
  assert.notEqual(fresh, old)
  fresh.ready()
  await w.walk(5000)
  assert.equal(await deliver(fresh, { id: 'om_new', at: w.clock.now() }), 'answered')
  assert.deepEqual(standing('om_new'), ['live', 'awaiting_pick'])
})

test('the core failing as it registers a message: claim throws, so the handler throws, Feishu is not answered, and a warning is logged; Feishu sending it again registers it then', async (t) => {
  const w = await receiver(t)
  const store = new DatabaseSync(w.store)
  store.exec("CREATE TRIGGER refuse BEFORE INSERT ON inbound BEGIN SELECT RAISE(ABORT, 'the store refuses'); END")
  const sent = { id: 'om_refused', at: w.clock.now() }
  const outcome = await deliver(w.connection, sent)
  store.exec('DROP TRIGGER refuse')
  store.close()
  assert.ok(outcome instanceof KernelError && outcome.code === 'HANDLER', String(outcome))
  assert.equal(row('om_refused'), undefined)
  const [line] = lines(w.logFile, 'message.claim-failed')
  assert.deepEqual(line?.slice(0, 2), ['warn', { messageId: 'om_refused' }])
  assert.equal(await deliver(w.connection, sent), 'answered')
  assert.deepEqual(standing('om_refused'), ['live', 'awaiting_pick'])
})

test("a group's message goes to feishu.inbound's subscribers as a GroupMessage, whoever sent it, answered at once and never claimed; a subscriber that throws is the kernel's to report, and one that does not answer within 10 s is cut off and logged; Feishu was answered all the same", async (t) => {
  const w = await receiver(t)
  const at = w.clock.now()
  const group = { at, chatType: 'group', chatId: 'oc_fake_group', sender: STRANGER } as const
  const sent = { ...group, id: 'om_group', text: '群里说的', threadId: 'omt_g' }
  assert.equal(await deliver(w.connection, sent), 'answered')
  await settle()
  assert.deepEqual(receiving.heard, [
    {
      messageId: 'om_group',
      sender: STRANGER,
      chatId: 'oc_fake_group',
      threadId: 'omt_g',
      createTime: at,
      text: '群里说的',
      attachments: [],
      connectedAt: w.up,
      bots: [],
    },
  ])
  assert.equal(row('om_group'), undefined)
  receiving.answering = 'throw'
  assert.equal(await deliver(w.connection, { ...group, id: 'om_thrown' }), 'answered')
  await settle()
  assert.deepEqual(
    lines(w.logFile, 'kernel.error').map(([level, , error]) => [level, error]),
    [['error', 'KernelError: receiver failed in feishu/inbound @ root: the receiver broke']],
    "the call resolves: the kernel isolates a subscriber's failure (a parallel hook), and reports it itself",
  )
  receiving.answering = 'hang'
  let held: unknown
  void deliver(w.connection, { ...group, id: 'om_held' }).then((outcome) => {
    held = outcome
  })
  await settle()
  assert.equal(held, 'answered', 'answered while the subscriber holds the call, not once it answers')
  await w.walk(PUBLISH_LIMIT_MS - 1)
  const failed = (): unknown[][] => lines(w.logFile, 'message.publish-failed')
  assert.deepEqual(failed(), [])
  await w.walk(1)
  await settle()
  assert.deepEqual(failed(), [
    ['warn', { messageId: 'om_held', chatId: 'oc_fake_group' }, 'KernelError: feishu/inbound timed out after 10000ms'],
  ])
  assert.deepEqual(
    ['om_group', 'om_thrown', 'om_held'].map((key) => row(key)),
    [undefined, undefined, undefined],
  )
})

test("a bot's message and a system message are answered at once and go nowhere, neither claimed nor to feishu.inbound; an event that is no readable message is not answered: the handler throws, naming what is wrong", async (t) => {
  const w = await receiver(t)
  const at = w.clock.now()
  assert.equal(await deliver(w.connection, { id: 'om_bot', at, senderType: 'app' }), 'answered')
  assert.equal(await deliver(w.connection, { id: 'om_bot_g', at, senderType: 'app', chatType: 'group' }), 'answered')
  assert.equal(await deliver(w.connection, { id: 'om_system', at, type: 'system', content: {} }), 'answered')
  await settle()
  assert.deepEqual(
    ['om_bot', 'om_bot_g', 'om_system'].map((key) => row(key)),
    [undefined, undefined, undefined],
  )
  assert.deepEqual(receiving.heard, [])
  const unreadable = await w.connection.deliver(MESSAGE_EVENT, { schema: '2.0', sender: {} }).then(
    () => 'answered',
    (error: unknown) => error,
  )
  assert.ok(unreadable instanceof TypeError, String(unreadable))
  assert.equal(unreadable.message, `${MESSAGE_EVENT}: message is not an object`)
})

test('a pairing code in the main chat pairs, and the plugin replies to that message in its chat: 配对成功…; config.yaml broken as the next code comes, pair-failed, and the reply says so; a reply Feishu refuses is logged', async (t) => {
  const w = await receiver(t)
  openApi.answer = (request) =>
    request.path === TOKEN_PATH
      ? granted('t-1')
      : json({ code: 0, msg: 'success', data: { message_id: 'om_reply', chat_id: CHAT } })
  const replies = (): unknown[][] =>
    openApi.calls().map((request) => {
      const body = jsonOf(request) as { msg_type: string; content: string; reply_in_thread: boolean }
      const content: unknown = JSON.parse(body.content)
      return [request.path, body.msg_type, content, body.reply_in_thread]
    })
  const code = async (): Promise<string> => {
    const issued = (await w.admin('/admin/pair', { op: 'issue' })) as { code: string }
    return issued.code
  }
  const first = { id: 'om_code', at: w.clock.now(), text: await code(), sender: STRANGER }
  assert.equal(await deliver(w.connection, first), 'answered')
  await until(() => openApi.calls().length === 1)
  assert.deepEqual(replies(), [['/open-apis/im/v1/messages/om_code/reply', 'text', { text: PAIRED_REPLY }, false]])
  assert.deepEqual(standing('om_code'), ['live', 'handled'])
  const next = { id: 'om_code_2', at: w.clock.now(), text: await code(), sender: STRANGER }
  writeFileSync(w.configFile, UNPAIRABLE)
  openApi.answer = (request) =>
    request.path === TOKEN_PATH ? granted('t-1') : json({ code: 230002, msg: 'Bot/User can NOT be out of the chat.' })
  assert.equal(await deliver(w.connection, next), 'answered')
  await until(() => lines(w.logFile, 'message.reply-failed').length === 1)
  assert.deepEqual(replies().at(-1), [
    '/open-apis/im/v1/messages/om_code_2/reply',
    'text',
    { text: PAIR_FAILED_REPLY },
    false,
  ])
  assert.deepEqual(lines(w.logFile, 'message.reply-failed')[0]?.slice(0, 2), ['warn', { messageId: 'om_code_2' }])
  assert.deepEqual(standing('om_code_2'), ['live', 'handled'])
})

for (const status of [200, 400]) {
  test(`the token endpoint answering HTTP ${String(status)} with a code other than 0, the credentials refused: the long connection stops and is never rebuilt, 凭据被拒（错误码 X） shown and told to feishu.connection as credentials; the action that needed the token fails with the code`, async (t) => {
    const w = await receiver(t)
    openApi.answer = (request) =>
      request.path === TOKEN_PATH ? json({ code: 10014, msg: 'app secret invalid' }, status) : json({ code: 0 })
    const refused = w.clock.now()
    const sent = bound.feishu?.send({ chat: CHAT }, { text: '你好' })
    await assert.rejects(sent ?? Promise.resolve(), (error) => error instanceof FeishuError && error.code === 10014)
    await settle()
    assert.deepEqual([w.connection.closed, connections.live()], [true, []])
    assert.deepEqual(watch.heard.at(-1), { state: 'disconnected', at: refused, reason: 'credentials' })
    const line = (await reportLine(w)) ?? ''
    assert.ok(line.startsWith('飞书连接：凭据被拒（错误码 10014）'), line)
    await w.walk(REBUILD_MS)
    await w.walk(REBUILD_MS)
    assert.equal(connections.opened.length, 1, 'never rebuilt')
  })
}
