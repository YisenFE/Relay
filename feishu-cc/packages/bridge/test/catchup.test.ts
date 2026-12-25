// The `catchup` plugin (spec §13.2, §13.3) as the person sees it: what they sent while the computer was offline runs
// nowhere, and each topic and the main chat say so once, whether it was pulled or Feishu sent it again. In the world of
// chat-world.ts, with the messages Feishu's list API serves put on Feishu's side.

import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Json } from '../src/host/contract.ts'
import { BEAT_MS } from '../src/plugins/catchup/rounds.ts'
import { LISTED, offlineCard, RETRY_MS, SETTLE_MS } from '../src/plugins/catchup/notices.ts'
import { FeishuError } from '../src/plugins/feishu/contract.ts'
import { CATCHUP, CHAT, chatWorld, quiet, USER } from './chat-world.ts'
import { fakeService } from './fake-feishu-service.ts'
import { power } from './fixtures/power.ts'
import { until } from './helpers.ts'

const MINUTE = 60_000

/** A message of the person, or of `from`, as Feishu's list API gives one. */
function item(messageId: string, text: string, createTime: number, more: Readonly<Record<string, Json>> = {}) {
  return {
    message_id: messageId,
    msg_type: 'text',
    create_time: String(createTime),
    chat_id: CHAT,
    deleted: false,
    sender: { id: USER, id_type: 'open_id', sender_type: 'user' },
    body: { content: JSON.stringify({ text }) },
    ...more,
  }
}

/** A session taken over, its topic in the main chat, and Feishu connected with nothing missed so far. */
async function online(t: TestContext) {
  const w = await chatWorld(t, { takeover: true, beside: CATCHUP })
  await w.session('s1')
  await until(() => w.via().bindings.get('s1') !== undefined)
  const topic = w.via().bindings.get('s1')?.threadId ?? ''
  const before = w.side().posted.length
  const reconnect = async (): Promise<void> => {
    await fakeService.connection({ state: 'connected', at: w.clock.now() })
    await quiet()
  }
  await reconnect()
  await w.walk(10 * MINUTE)
  return {
    ...w,
    topic,
    reconnect,
    /** Offline for `ms`; what is done meanwhile is not heard. */
    away: async (ms: number): Promise<void> => {
      await fakeService.connection({ state: 'disconnected', at: w.clock.now(), reason: 'network' })
      await w.walk(ms)
    },
    /** Lets the notices go out. */
    settled: async (ms = SETTLE_MS): Promise<void> => {
      await quiet()
      await w.walk(ms)
      await quiet()
    },
    /** What the bot said since the session was taken over: where, and what the card says. */
    told: () =>
      w
        .side()
        .posted.slice(before)
        .map(({ messageId, threadId }) => ({ threadId, ...w.shows(messageId) })),
  }
}

test('what was sent offline in a topic and in the main chat runs nowhere and is told of in one card each, with when; what Feishu sends again after is not told again; the bot’s own, a recalled and an unreadable message are passed over', async (t) => {
  const w = await online(t)
  const left = w.clock.now()
  await w.away(6 * MINUTE)
  w.side().messages.push(
    item('om_1', '第一句', left + MINUTE, { thread_id: w.topic }),
    item('om_2', '/clear', left + 2 * MINUTE, { thread_id: w.topic }),
    item('om_3', '/list', left + 3 * MINUTE),
    item('om_bot', '机器人的', left + MINUTE, { sender: { id: 'cli_x', sender_type: 'app' } }),
    item('om_gone', 'This message was recalled', left + MINUTE, { deleted: true }),
    item('om_odd', '', left + MINUTE, { body: {} }),
  )
  await w.reconnect()
  await w.settled()
  const [first, second, ...rest] = w.told().toSorted((a, b) => (a.threadId ?? '').localeCompare(b.threadId ?? ''))
  assert.ok(first && second)
  assert.deepEqual([first.threadId, second.threadId, rest], [null, w.topic, []])
  assert.match(first.text, /下面 1 条是电脑离线时发的，没有执行。[^]*\d\d:\d\d:\d\d 「\/list」/)
  assert.match(second.text, /下面 2 条[^]*「第一句」\n[^]*「\/clear」/)
  assert.equal(second.buttons.size, 0)
  for (const key of ['om_1', 'om_2', 'om_3']) assert.equal(w.row(key).state, 'discarded')
  await fakeService.message({ sender: USER, messageId: 'om_1', threadId: w.topic, createTime: left + MINUTE })
  await w.reconnect()
  await w.settled()
  assert.equal(w.told().length, 2)
})

test('a message Feishu sends again before the round and one the round pulls are told of in the same card', async (t) => {
  const w = await online(t)
  const left = w.clock.now()
  await w.away(6 * MINUTE)
  w.side().messages.push(item('om_1', '补拉的', left + MINUTE, { thread_id: w.topic }))
  const release = fakeService.hold('history')
  await w.reconnect()
  await fakeService.message({ sender: USER, text: '补推的', threadId: w.topic, createTime: left + 2 * MINUTE })
  await w.settled()
  assert.deepEqual(w.told(), [], 'the round still runs')
  release()
  await w.settled()
  assert.deepEqual(
    w.told().map(({ text }) => /「补拉的」\n.*「补推的」/.test(text)),
    [true],
  )
})

test('a message sent once Feishu is back runs, though a round reads the topic then', async (t) => {
  const w = await online(t)
  await w.away(6 * MINUTE)
  const release = fakeService.hold('history')
  await w.reconnect()
  await w.walk(3000)
  w.side().messages.push(item('om_now', '在线发的', w.clock.now(), { thread_id: w.topic }))
  release()
  await quiet()
  assert.equal(w.via().inbound.get('om_now'), undefined, 'left to the connection')
  await fakeService.message({ sender: USER, messageId: 'om_now', text: '在线发的', threadId: w.topic })
  assert.equal(w.row('om_now').state, 'sent')
})

test('a round Feishu could not be reached in is done again, and one source refused holds nothing back', async (t) => {
  const w = await online(t)
  const left = w.clock.now()
  await w.away(6 * MINUTE)
  w.side().messages.push(
    item('om_1', '主界面', left + MINUTE),
    item('om_2', '话题里', left + MINUTE, { thread_id: w.topic }),
  )
  const down = new FeishuError('transient', '连不上飞书')
  fakeService.next('history', down, down)
  await w.reconnect()
  await w.settled()
  assert.deepEqual(w.told(), [])
  fakeService.refuse('history', 230002)
  await w.settled(BEAT_MS)
  await w.settled()
  assert.deepEqual(
    w.told().map(({ threadId }) => threadId),
    [w.topic],
    'the main chat was refused',
  )
  const calls = fakeService.calls('history').length
  await w.walk(5 * BEAT_MS)
  await quiet()
  assert.equal(fakeService.calls('history').length, calls, 'and the round is over')
})

test('Feishu lost and reached again while a round runs asks for one more, which reads up to then', async (t) => {
  const w = await online(t)
  const left = w.clock.now()
  await w.away(6 * MINUTE)
  const release = fakeService.hold('history')
  await w.reconnect()
  await w.away(MINUTE)
  w.side().messages.push(item('om_1', '又断了', left + 6 * MINUTE + 5000, { thread_id: w.topic }))
  await w.reconnect()
  release()
  await w.settled()
  assert.match(w.told()[0]?.text ?? '', /「又断了」/)
})

test('a topic is read back only as far as the computer was online, page by page', async (t) => {
  const w = await online(t)
  const left = w.clock.now()
  for (let i = 0; i < 200; i += 1)
    w.side().messages.push(item(`om_old_${String(i)}`, '早的', left - 60 * MINUTE + i, { thread_id: w.topic }))
  await w.away(6 * MINUTE)
  for (let i = 0; i < 60; i += 1)
    w.side().messages.push(item(`om_new_${String(i)}`, '新的', left + MINUTE + i, { thread_id: w.topic }))
  const read = () => fakeService.calls('history').filter(([source]) => 'thread' in (source as object)).length
  const before = read()
  await w.reconnect()
  await until(() => w.via().inbound.get('om_new_59') !== undefined)
  await w.settled()
  assert.equal(read() - before, 2)
  assert.equal(w.via().inbound.get('om_old_199'), undefined)
  assert.match(w.told()[0]?.text ?? '', /下面 60 条/)
})

test('a clock jump is caught up with though the connection never dropped, told by the power plugin or found by the beat itself', async (t) => {
  const w = await online(t)
  const slept = async (key: string): Promise<void> => {
    w.side().messages.push(item(key, key, w.clock.now() + MINUTE, { thread_id: w.topic }))
    w.clock.jump(60 * MINUTE)
    await quiet()
  }
  await slept('om_1')
  await power.tell({ kind: 'clockJumped' })
  await w.settled()
  assert.match(w.told()[0]?.text ?? '', /「om_1」/)
  await slept('om_2')
  await w.walk(BEAT_MS)
  await w.settled()
  assert.deepEqual(
    w.told().map(({ text }) => /「(om_\d)」/.exec(text)?.[1]),
    ['om_1', 'om_2'],
  )
})

test('a card Feishu did not take is tried again; after a restart what was not told of is, once', async (t) => {
  const w = await online(t)
  const createTime = w.clock.now() - MINUTE
  const down = new FeishuError('transient', '连不上飞书')
  fakeService.next('reply', down)
  await fakeService.message({ sender: USER, text: '一', threadId: w.topic, createTime })
  await w.settled()
  assert.deepEqual(w.told(), [])
  await w.settled(RETRY_MS)
  assert.equal(w.told().length, 1)
  await fakeService.message({ sender: USER, text: '二', threadId: w.topic, createTime })
  await w.restart()
  await w.settled()
  assert.deepEqual(
    w.told().map(({ text }) => /「(.)」/.exec(text)?.[1]),
    ['一', '二'],
  )
})

test('the bridge started for the first time pulls nothing; with nobody paired nothing is pulled or sent', async (t) => {
  const w = await chatWorld(t, { beside: CATCHUP })
  await w.session('s1')
  await fakeService.connection({ state: 'connected', at: w.clock.now() })
  await quiet()
  assert.deepEqual(fakeService.calls('history'), [])
  const alone = await chatWorld(t, { paired: false, beside: CATCHUP })
  for (let i = 0; i < 2; i += 1) await fakeService.connection({ state: 'connected', at: alone.clock.now() })
  await quiet()
  assert.deepEqual([fakeService.calls('history'), alone.side().posted], [[], []])
})

test('a card lists the latest messages only, and says how many it leaves out', async (t) => {
  const w = await online(t)
  await fakeService.message({ sender: USER, messageId: 'om_1', text: 'x', createTime: w.clock.now() - MINUTE })
  const rows = Array.from({ length: LISTED + 2 }, () => w.row('om_1'))
  const text = JSON.stringify(offlineCard(rows, w.clock.now()))
  assert.match(text, /下面 32 条/)
  assert.match(text, /更早的 2 条没有列出/)
  assert.equal(text.match(/「x」/g)?.length, LISTED)
})
