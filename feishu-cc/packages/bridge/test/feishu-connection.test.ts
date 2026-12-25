// The `feishu` plugin's long connection (M5 ticket 24; spec §8.1): its connection management at the host seam (brief
// seam 1), in the world of feishu-world.ts, on the fake long connection port of test/fixtures/connections.ts, which a
// test has say what the SDK says and hand over events. Each generation builds its own connection and the kernel closes
// it with the generation; the probe intake of test/fixtures/intake.ts sees which generation an event reaches, and with
// which moment; the watcher of test/fixtures/feishu-link-plugins/ subscribes to feishu.connection, and the sidecar there
// makes a batch roll back. Watched through the fakes' records, POST /admin/status, feishu-cc status and the log, as
// feishu-link.ts has them. The rebuild on a wake is feishu-wake.test.ts's (ticket 25).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { REBUILD_MS } from '../src/plugins/feishu/connection.ts'
import type { ConnectionChange } from '../src/plugins/feishu/contract.ts'
import { PUBLISH_LIMIT_MS } from '../src/plugins/feishu/publish.ts'
import {
  BUSY,
  changeLines,
  EXHAUSTED,
  handed,
  handOver,
  iso,
  linked,
  paris,
  reportLine,
  settle,
} from './feishu-link.ts'
import { OTHER_APP, OTHER_SECRET, SECRET } from './feishu-world.ts'
import { connections, REFUSED_CODE } from './fixtures/connections.ts'
import { FAILING_APP, watch } from './fixtures/feishu-watch.ts'
import { probe } from './fixtures/intake.ts'
import { keychain } from './fixtures/keychain.ts'
import { APP_ID, logLines } from './helpers.ts'

function isStale(outcome: unknown): boolean {
  return outcome instanceof KernelError && outcome.code === 'STALE'
}

test('at start the generation opens one connection with its credentials and reports that it is connecting, which nobody hears; still connecting a while later, with no rebuild; up, it is connected since that moment, heard once and shown under feishu; an event reaches this generation with that moment', async (t) => {
  const w = linked(t)
  await w.start()
  assert.equal(connections.opened.length, 1)
  const [first] = connections.opened
  assert.ok(first)
  assert.deepEqual([first.credentials, first.started, first.closed], [{ appId: APP_ID, appSecret: SECRET }, 1, false])
  assert.deepEqual(w.explain().scopes.resources, ['feishu:ws'])
  assert.deepEqual((await w.view())?.report, { message: '飞书连接：正在连接', state: 'connecting' })
  assert.equal(await reportLine(w), '飞书连接：正在连接')
  await w.walk(2 * REBUILD_MS)
  assert.equal(await reportLine(w), '飞书连接：正在连接', 'the SDK retries a first connection without a word')
  assert.equal(connections.opened.length, 1)
  assert.deepEqual(watch.heard, [])
  const early = await handOver(first, 'ev_0')
  assert.ok(early instanceof Error && early.message.includes('never came up'), String(early))
  const up = w.clock.now()
  first.ready()
  await settle()
  assert.deepEqual(watch.heard, [{ state: 'connected', at: up }])
  assert.deepEqual((await w.view())?.report, {
    message: `飞书连接：连着，${paris(up)} 连上`,
    state: 'connected',
    at: iso(up),
  })
  assert.equal(await reportLine(w), `飞书连接：连着，${paris(up)} 连上`)
  assert.equal(await handOver(first, 'ev_1'), 'handed', 'no STALE: the generation reaches the core')
  assert.deepEqual(handed(), [[APP_ID, up, { event_id: 'ev_1' }]])
  assert.deepEqual(
    await first.listener.cardAction({ operator: { open_id: 'ou_nobody' }, context: { open_message_id: 'om_1' } }),
    { toast: { type: 'error', content: '无权操作' } },
    "a card callback reaches the core's entry through this generation, which refuses whoever is not on the allowlist",
  )
  assert.deepEqual(changeLines(w.logFile), [
    ['info', { state: 'connecting' }],
    ['info', { state: 'connected', at: iso(up) }],
  ])
})

test('the SDK reconnecting by itself: disconnected for the network, told once however often it says so, then connected again at the new moment, which the events after carry', async (t) => {
  const w = linked(t)
  await w.start()
  const [connection] = connections.opened
  assert.ok(connection)
  const first = w.clock.now()
  connection.ready()
  await w.walk(1000)
  const lost = w.clock.now()
  connection.dropped()
  await w.walk(1000)
  connection.dropped()
  await settle()
  assert.equal(await reportLine(w), `飞书连接：断开，${paris(lost)} 起；网络断了，开发包在自己重连`)
  await w.walk(1000)
  const again = w.clock.now()
  connection.reconnected()
  await settle()
  assert.deepEqual(watch.heard, [
    { state: 'connected', at: first },
    { state: 'disconnected', at: lost, reason: 'network' },
    { state: 'connected', at: again },
  ])
  assert.equal(await handOver(connection, 'ev_1'), 'handed')
  assert.deepEqual(handed(), [[APP_ID, again, { event_id: 'ev_1' }]])
  assert.deepEqual(changeLines(w.logFile).slice(1), [
    ['info', { state: 'connected', at: iso(first) }],
    ['warn', { state: 'disconnected', at: iso(lost), reason: 'network' }],
    ['info', { state: 'connected', at: iso(again) }],
  ])
})

test('disconnected for one reason, then another: each a change, heard, logged and shown — the SDK giving up on a connection that had dropped, then Feishu refusing the credentials to the one built anew', async (t) => {
  const w = linked(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  const up = w.clock.now()
  old.ready()
  await w.walk(1000)
  const lost = w.clock.now()
  old.dropped()
  await w.walk(1000)
  const failed = w.clock.now()
  old.failed(EXHAUSTED)
  await settle()
  assert.equal(
    await reportLine(w),
    `飞书连接：断开，${paris(failed)} 起；开发包放弃了重连，${paris(failed + REBUILD_MS)} 新建连接再试`,
  )
  await w.walk(REBUILD_MS)
  const rebuilt = connections.last()
  assert.notEqual(rebuilt, old)
  const refused = w.clock.now()
  rebuilt.failed({ message: `code=${String(REFUSED_CODE)}`, code: REFUSED_CODE })
  await settle()
  assert.deepEqual(watch.heard, [
    { state: 'connected', at: up },
    { state: 'disconnected', at: lost, reason: 'network' },
    { state: 'disconnected', at: failed, reason: 'failed' },
    { state: 'disconnected', at: refused, reason: 'credentials' },
  ])
  assert.deepEqual(changeLines(w.logFile).slice(2), [
    ['warn', { state: 'disconnected', at: iso(lost), reason: 'network' }],
    ['warn', { state: 'disconnected', at: iso(failed), reason: 'failed' }],
    ['error', { state: 'disconnected', at: iso(refused), reason: 'credentials', code: REFUSED_CODE }],
  ])
})

test('a fatal error: disconnected, failed, the SDK words in the log, the status saying when it is built anew and then how often it was; a minute later, not a millisecond sooner, a new instance with the same credentials; a rebuild that fails before it came up is closed at once; the next one up closes the old one, which tells nothing after; at most two open, one at the end; each instance hands events over with its own moment', async (t) => {
  const w = linked(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  const up = w.clock.now()
  old.ready()
  await w.walk(1000)
  const failed = w.clock.now()
  old.failed(EXHAUSTED)
  await settle()
  assert.deepEqual(watch.heard.at(-1), { state: 'disconnected', at: failed, reason: 'failed' })
  const gaveUp = `飞书连接：断开，${paris(failed)} 起；开发包放弃了重连`
  assert.equal(await reportLine(w), `${gaveUp}，${paris(failed + REBUILD_MS)} 新建连接再试`)
  const failures = logLines(w.logFile).filter((line) => line['event'] === 'connection.failed')
  assert.deepEqual(
    failures.map((line) => [line['level'], line['detail']]),
    [['warn', EXHAUSTED]],
  )
  await w.walk(REBUILD_MS - 1)
  assert.equal(connections.opened.length, 1, 'not a millisecond before the minute')
  await w.walk(1)
  assert.equal(connections.opened.length, 2)
  const rebuilt = connections.last()
  assert.deepEqual([rebuilt.credentials, rebuilt.started], [{ appId: APP_ID, appSecret: SECRET }, 1])
  assert.equal(old.closed, false, 'the old one stays until a new one is up')
  assert.equal(await reportLine(w), `${gaveUp}，新建了 1 次连接，还没连上`, 'the status follows the rebuild')
  rebuilt.failed(BUSY)
  assert.deepEqual([rebuilt.closed, old.closed], [true, false], 'a rebuild that never came up leaves nothing to keep')
  assert.equal(await reportLine(w), `${gaveUp}，${paris(failed + 2 * REBUILD_MS)} 新建连接再试`)
  await w.walk(REBUILD_MS)
  assert.equal(connections.opened.length, 3)
  await w.walk(60 * REBUILD_MS)
  assert.equal(
    await reportLine(w),
    `${gaveUp}，新建了 2 次连接，还没连上`,
    'an hour on, the SDK still trying the third',
  )
  const next = connections.last()
  const late: Promise<unknown>[] = []
  old.onClose = () => {
    late.push(handOver(old, 'ev_old'))
  }
  const back = w.clock.now()
  next.ready()
  await settle()
  assert.deepEqual([old.closed, next.closed], [true, false])
  assert.deepEqual(connections.live(), [next])
  assert.equal(connections.peak, 2)
  old.dropped()
  old.reconnected()
  old.failed(EXHAUSTED)
  await settle()
  assert.deepEqual(watch.heard, [
    { state: 'connected', at: up },
    { state: 'disconnected', at: failed, reason: 'failed' },
    { state: 'connected', at: back },
  ])
  assert.deepEqual(await Promise.all(late), ['handed'])
  assert.equal(await handOver(next, 'ev_new'), 'handed')
  assert.deepEqual(handed(), [
    [APP_ID, up, { event_id: 'ev_old' }],
    [APP_ID, back, { event_id: 'ev_new' }],
  ])
  await w.walk(2 * REBUILD_MS)
  assert.equal(connections.opened.length, 3, 'no rebuild once one is up')
  const again = w.clock.now()
  next.failed(EXHAUSTED)
  await w.walk(REBUILD_MS)
  const counted = `飞书连接：断开，${paris(again)} 起；开发包放弃了重连，新建了 1 次连接，还没连上`
  assert.equal(await reportLine(w), counted, 'counted afresh from the new failure')
})

test("the status line's moments gain their date, MM-DD, once they are not today here: the line is written again at each midnight, so that the moment it was written on is no longer read as today's; a rebuild due tomorrow has its date at once; a disposed generation's line is not written again", async (t) => {
  const w = linked(t)
  await w.start()
  const [connection] = connections.opened
  assert.ok(connection)
  const up = w.clock.now()
  connection.ready()
  await settle()
  const midnight = Date.UTC(2026, 11, 9, 23, 0, 0)
  await w.walk(midnight - 1 - w.clock.now())
  assert.equal(await reportLine(w), `飞书连接：连着，${paris(up)} 连上`, 'one millisecond before midnight, still today')
  await w.walk(1)
  assert.equal(await reportLine(w), `飞书连接：连着，12-09 ${paris(up)} 连上`)
  await w.walk(midnight + 86_400_000 - 30_000 - w.clock.now())
  const failed = w.clock.now()
  connection.failed(EXHAUSTED)
  await settle()
  const gaveUp = `飞书连接：断开，${paris(failed)} 起；开发包放弃了重连`
  assert.equal(await reportLine(w), `${gaveUp}，12-11 ${paris(failed + REBUILD_MS)} 新建连接再试`)
  await w.walk(30_000)
  assert.equal(
    await reportLine(w),
    `飞书连接：断开，12-10 ${paris(failed)} 起；开发包放弃了重连，${paris(failed + REBUILD_MS)} 新建连接再试`,
  )
  assert.equal(paris(failed), '23:59:30')
  assert.deepEqual(
    (await w.view())?.report,
    {
      message: `飞书连接：断开，12-10 ${paris(failed)} 起；开发包放弃了重连，${paris(failed + REBUILD_MS)} 新建连接再试`,
      state: 'disconnected',
      at: iso(failed),
      reason: 'failed',
    },
    'the facts keep the moment in ISO 8601',
  )
  const day = 86_400_000
  assert.equal(w.clock.pending(day), 1, 'written again at the next midnight, a day from this one')
  await w.reload({ on: false })
  assert.equal(w.clock.pending(day), 0, 'a disposed generation is not written again')
})

test('Feishu refusing the credentials: the connection stops, disconnected for the credentials with the code, shown, an error line in the log; no rebuild a minute later or after; plugins.feishu turned off and on reads the secret again and connects again, with the secret the keychain has now', async (t) => {
  const w = linked(t)
  await w.start()
  const [connection] = connections.opened
  assert.ok(connection)
  connection.ready()
  await w.walk(1000)
  const refused = w.clock.now()
  connection.failed({
    message: `pullConnectConfig failed: code=${String(REFUSED_CODE)}, msg=auth failed`,
    code: REFUSED_CODE,
  })
  await settle()
  assert.equal(connection.closed, true)
  assert.deepEqual(connections.live(), [])
  assert.deepEqual(watch.heard.at(-1), { state: 'disconnected', at: refused, reason: 'credentials' })
  const line = (await reportLine(w)) ?? ''
  assert.ok(line.startsWith(`飞书连接：凭据被拒（错误码 ${String(REFUSED_CODE)}）`), line)
  assert.deepEqual((await w.view())?.report, {
    message: line,
    state: 'disconnected',
    at: iso(refused),
    reason: 'credentials',
    code: REFUSED_CODE,
  })
  assert.deepEqual(changeLines(w.logFile).at(-1), [
    'error',
    { state: 'disconnected', at: iso(refused), reason: 'credentials', code: REFUSED_CODE },
  ])
  await w.walk(REBUILD_MS)
  await w.walk(REBUILD_MS)
  assert.equal(connections.opened.length, 1, 'never rebuilt')
  assert.deepEqual(keychain.reads, [APP_ID])
  await w.reload({ on: false })
  keychain.put(APP_ID, OTHER_SECRET)
  await w.reload({})
  assert.equal(w.state(), 'active')
  assert.deepEqual(keychain.reads, [APP_ID, APP_ID], 'the new generation read the secret again')
  assert.equal(connections.opened.length, 2)
  const again = connections.last()
  assert.deepEqual(
    [again.credentials, again.started, again.closed],
    [{ appId: APP_ID, appSecret: OTHER_SECRET }, 1, false],
  )
  assert.equal(await reportLine(w), '飞书连接：正在连接')
})

test('plugins.feishu turned off: every instance closed, none left, nothing heard or reported after, also of what an instance says once the disposal began; a rebuild it waited for never comes', async (t) => {
  const w = linked(t)
  await w.start()
  const [connection] = connections.opened
  assert.ok(connection)
  connection.ready()
  const failed = w.clock.now()
  connection.failed(EXHAUSTED)
  await settle()
  const heard = [...watch.heard]
  probe.onAbort = () => {
    connection.dropped()
  }
  await w.reload({ on: false })
  assert.equal(w.state(), 'disabled')
  assert.deepEqual(connections.live(), [])
  assert.equal(connection.closed, true)
  assert.deepEqual(w.explain().scopes.resources, [])
  await w.walk(REBUILD_MS)
  assert.equal(connections.opened.length, 1, 'the rebuild was cancelled with the generation')
  await settle()
  assert.deepEqual(watch.heard, heard, 'no change told once the plugin stops')
  assert.equal((await w.view())?.report, null)
  assert.equal(await reportLine(w), undefined)
  const changes = changeLines(w.logFile)
  assert.deepEqual(changes.at(-1)?.[1], { state: 'disconnected', at: iso(failed), reason: 'failed' })
  assert.ok(!logLines(w.logFile).some((line) => line['event'] === 'connection.announce-failed'))
})

test("a new App ID: the new generation opens its own connection and reports connecting, not the old one's state, which nobody hears; the old one is closed once the old generation is disposed, and what it hands over then is refused (STALE) and reaches no generation; the new one's events reach the new generation; at most two open, one at the end", async (t) => {
  const w = linked(t)
  keychain.put(OTHER_APP, OTHER_SECRET)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  const up = w.clock.now()
  old.ready()
  await settle()
  const late: Promise<unknown>[] = []
  old.onClose = () => {
    late.push(handOver(old, 'ev_late'))
  }
  probe.onAbort = (appId) => {
    if (appId === APP_ID) old.dropped()
  }
  await w.reload({ appId: OTHER_APP })
  assert.equal(connections.opened.length, 2)
  const fresh = connections.last()
  assert.deepEqual([fresh.credentials, fresh.started], [{ appId: OTHER_APP, appSecret: OTHER_SECRET }, 1])
  assert.deepEqual([old.closed, fresh.closed], [true, false])
  assert.deepEqual([connections.peak, connections.live().length], [2, 1])
  const [outcome] = await Promise.all(late)
  assert.ok(isStale(outcome), String(outcome))
  assert.deepEqual(handed(), [], 'the old connection hands nothing to the new generation')
  assert.equal(await reportLine(w), '飞书连接：正在连接')
  await settle()
  assert.deepEqual(
    watch.heard,
    [{ state: 'connected', at: up }],
    'nobody hears the old one drop, or the new one connecting',
  )
  const fromOld = changeLines(w.logFile).filter(([, detail]) => (detail as { state: string }).state === 'disconnected')
  assert.deepEqual(fromOld, [], 'the old generation, its disposal begun, tells nothing')
  const now = w.clock.now()
  fresh.ready()
  await settle()
  assert.deepEqual(watch.heard.at(-1), { state: 'connected', at: now })
  assert.equal(await handOver(fresh, 'ev_new'), 'handed')
  assert.deepEqual(handed(), [[OTHER_APP, now, { event_id: 'ev_new' }]])
})

test('a new App ID whose generation cannot be built is refused as an upgrade, the old connection as it was and its events still reaching the old generation: with no secret for it no connection is opened; when another plugin of the batch fails, the one the new generation opened is closed', async (t) => {
  const w = linked(t)
  keychain.put(FAILING_APP, OTHER_SECRET)
  const bridge = await w.start()
  const [old] = connections.opened
  assert.ok(old)
  const up = w.clock.now()
  old.ready()
  await w.reload({ appId: OTHER_APP })
  assert.deepEqual(bridge.builtWith('feishu'), { feishu: { app_id: APP_ID } })
  assert.equal(connections.opened.length, 1, 'no secret, no connection')
  await w.reload({ appId: FAILING_APP })
  assert.deepEqual(bridge.builtWith('feishu'), { feishu: { app_id: APP_ID } })
  const rejected = (await w.status()).config.rejected?.message ?? ''
  assert.ok(rejected.includes(`sidecar cannot follow ${FAILING_APP}`), rejected)
  assert.equal(connections.opened.length, 2)
  const rolledBack = connections.last()
  assert.deepEqual(
    [rolledBack.credentials, rolledBack.started, rolledBack.closed],
    [{ appId: FAILING_APP, appSecret: OTHER_SECRET }, 1, true],
  )
  assert.equal(old.closed, false)
  assert.equal(w.state(), 'active')
  assert.equal(
    await reportLine(w),
    `飞书连接：连着，${paris(up)} 连上`,
    'what the rolled back generation reported is dropped',
  )
  assert.equal(await handOver(old, 'ev_1'), 'handed')
  assert.deepEqual(handed(), [[APP_ID, up, { event_id: 'ev_1' }]])
  await settle()
  assert.deepEqual(watch.heard, [{ state: 'connected', at: up }])
})

test("a generation whose connection comes up while staged tells feishu.connection's subscribers nothing until it is the current one: rolled back, they keep the old generation's last change, which the status shows too; taken, they hear at once that it is connected since then", async (t) => {
  const w = linked(t)
  keychain.put(FAILING_APP, OTHER_SECRET)
  keychain.put(OTHER_APP, OTHER_SECRET)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  const up = w.clock.now()
  old.ready()
  await w.walk(1000)
  const lost = w.clock.now()
  old.dropped()
  await settle()
  const before = [
    { state: 'connected', at: up },
    { state: 'disconnected', at: lost, reason: 'network' },
  ]
  assert.deepEqual(watch.heard, before)
  watch.upWhileStaged = true
  await w.reload({ appId: FAILING_APP })
  assert.equal(connections.opened.length, 2)
  assert.deepEqual([connections.last().closed, old.closed], [true, false], 'rolled back')
  assert.deepEqual(watch.whileStaged, before, 'nothing heard while staged')
  await settle()
  assert.deepEqual(watch.heard, before, 'nor after the roll back')
  assert.equal(await reportLine(w), `飞书连接：断开，${paris(lost)} 起；网络断了，开发包在自己重连`)
  await w.reload({ appId: OTHER_APP })
  const staged = watch.upAt
  assert.ok(staged !== undefined)
  assert.equal(connections.opened.length, 3)
  assert.deepEqual([connections.last().closed, old.closed], [false, true], 'taken')
  assert.deepEqual(watch.whileStaged, before, 'nothing heard while staged')
  await settle()
  assert.deepEqual(watch.heard, [...before, { state: 'connected', at: staged }], 'heard once taken')
  assert.equal(await reportLine(w), `飞书连接：连着，${paris(staged)} 连上`)
})

test('a subscriber that does not answer feishu.connection within 10 s is cut off, with a warning in the log; the plugin tells the next change all the same', async (t) => {
  const w = linked(t)
  await w.start()
  const [connection] = connections.opened
  assert.ok(connection)
  watch.hang = true
  connection.ready()
  await settle()
  assert.equal(watch.heard.length, 1)
  const warnings = (): unknown[] =>
    logLines(w.logFile)
      .filter((line) => line['event'] === 'connection.announce-failed')
      .map((line) => [line['level'], line['detail'], String(line['error']).split('\n')[0]])
  await w.walk(PUBLISH_LIMIT_MS - 1)
  await settle()
  assert.deepEqual(warnings(), [])
  await w.walk(1)
  await settle()
  assert.deepEqual(warnings(), [
    ['warn', watch.heard[0], `KernelError: feishu/connection timed out after ${String(PUBLISH_LIMIT_MS)}ms`],
  ])
  watch.hang = false
  const lost = w.clock.now()
  connection.dropped()
  await settle()
  const expected: ConnectionChange = { state: 'disconnected', at: lost, reason: 'network' }
  assert.deepEqual(watch.heard.at(-1), expected)
  await w.walk(PUBLISH_LIMIT_MS)
  await settle()
  assert.equal(warnings().length, 1, 'an answered call is not cut off')
})
