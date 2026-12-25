// The `feishu` plugin receiving a message over its real shells (M5 ticket 30; brief seam 2; spec §8.5, §8.9 "测试"):
// the bridge started through its one entry (feishu-world.ts) with the plugin of test/fixtures/feishu-real-plugins/,
// whose long connection is the SDK at its pinned version and whose open API is fetch, both at the local fake Feishu
// (fake-feishu-ws.ts), and with the claimer of test/fixtures/pair-plugins/, through which the test reads the core's
// rows. When the test ends the bridge stops first, its connection closed, and then the fake, which checks that nothing
// is left running. The same paths on the fake ports, each in detail, are feishu-receive.test.ts's.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { fakeFeishu } from './fake-feishu-ws.ts'
import { world } from './feishu-world.ts'
import { keychain } from './fixtures/keychain.ts'
import { realFeishu } from './fixtures/real-feishu.ts'
import sample from './fixtures/feishu-messages/01-text-main-chat.json' with { type: 'json' }
import { APP_ID, sleep } from './helpers.ts'
import { inbound, PAIR_ROOT } from './pair-world.ts'

/** The root of the `feishu` plugin on its real shells. */
const REAL_ROOT = fileURLToPath(new URL('fixtures/feishu-real-plugins/', import.meta.url))

const SECRET = 'fake-app-secret-5e02b7'

/** Waits until `check` holds, asking it again every few ms; fails after 5 s. */
async function eventually(check: () => Promise<boolean>): Promise<void> {
  const end = Date.now() + 5000
  while (!(await check())) {
    assert.ok(Date.now() < end, 'not reached within 5 s')
    await sleep(5)
  }
}

test('a message from the user in the main chat, pushed by the fake Feishu as an event frame: the core registers it as the event has it, live, and then the fake gets the answer frame, code 200; a recall of it, pushed the same way, takes it back', async (t) => {
  const feishu = await fakeFeishu(t)
  realFeishu.domain = feishu.domain
  const w = world(t, { allowlist: [sample.expected.sender] }, [REAL_ROOT, PAIR_ROOT])
  keychain.put(APP_ID, SECRET)
  await w.start()
  await eventually(async () => (await w.view())?.report?.['state'] === 'connected')
  assert.deepEqual(feishu.ws.requests, [{ AppID: APP_ID, AppSecret: SECRET }])
  await w.walk(5000)
  const createTime = w.clock.now() - 1000
  const message = { ...sample.payload.event.message, create_time: String(createTime) }
  const pushed = feishu.ws.push({ ...sample.payload, event: { ...sample.payload.event, message } })
  assert.deepEqual(await pushed.answer, { code: 200 })
  const row = inbound().get(sample.expected.messageId)
  assert.deepEqual(row && [row.threadId, row.createTime, row.text, row.attachments, row.path, row.state], [
    null,
    createTime,
    sample.expected.text,
    [],
    'live',
    'awaiting_pick',
  ])
  const header = { ...sample.payload.header, event_id: 'fake_event_recall', event_type: 'im.message.recalled_v1' }
  const recall = { schema: '2.0', header, event: { message_id: sample.expected.messageId, chat_id: message.chat_id } }
  assert.deepEqual(await feishu.ws.push(recall).answer, { code: 200 })
  assert.equal(inbound().get(sample.expected.messageId)?.state, 'discarded')
})

test('the real plugin, its endpoint answering 1000040345 as Feishu answers a wrong App Secret (ticket 34): credentials refused, said in status with the code, and no connection built again a minute on', async (t) => {
  const feishu = await fakeFeishu(t)
  realFeishu.domain = feishu.domain
  feishu.ws.answer = { kind: 'code', code: 1_000_040_345, msg: 'app_id or app_secret is invalid' }
  const w = world(t, { allowlist: [sample.expected.sender] }, [REAL_ROOT, PAIR_ROOT])
  keychain.put(APP_ID, 'a-wrong-app-secret')
  await w.start()
  await eventually(async () => (await w.view())?.report?.['state'] === 'disconnected')
  const report = (await w.view())?.report
  assert.deepEqual([report?.['reason'], report?.['code']], ['credentials', 1_000_040_345])
  assert.match(String(report?.message), /^飞书连接：凭据被拒（错误码 1000040345）/)
  await w.walk(120_000)
  await sleep(100)
  assert.equal(feishu.ws.requests.length, 1, 'nothing asked the endpoint again')
})
