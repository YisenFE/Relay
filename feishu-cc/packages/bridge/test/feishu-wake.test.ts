// The `feishu` plugin builds its long connection anew when the computer wakes or its clock jumps (M5 ticket 25; spec
// §8.1 "重建：先建后关"), as the power plugin tells through power.event (spec §5.4), whose hook object is
// src/plugins/power/contract.ts's. In place of the power plugin (test/power.test.ts) the `power` fixture of test/fixtures/power-plugins/
// publishes the hook, imported from that module, and the test has it tell what the computer did (test/fixtures/power.ts).
// In the world of feishu-link.ts, on the fake long connection port of test/fixtures/connections.ts, with the watcher of
// feishu.connection; watched through the fakes' records, the probe intake, feishu-cc status and the log. The
// contract's test looks at the bridge's own plugin root, src/plugins/, too.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { pluginDirs } from '../src/host/loader.ts'
import { REBUILD_MS } from '../src/plugins/feishu/connection.ts'
import { type PowerEvent, powerEvent } from '../src/plugins/power/contract.ts'
import { BUSY, EXHAUSTED, handed, handOver, linked, paris, reportLine, settle, type World } from './feishu-link.ts'
import { SECRET } from './feishu-world.ts'
import { connections, REFUSED_CODE } from './fixtures/connections.ts'
import { watch } from './fixtures/feishu-watch.ts'
import { power } from './fixtures/power.ts'
import { APP_ID, logLines } from './helpers.ts'

/** The root of the `power` fixture, which publishes power.event. */
const POWER_ROOT = fileURLToPath(new URL('fixtures/power-plugins/', import.meta.url))
/** The plugin root the bridge runs from (src/cli/cli.ts). */
const PLUGINS = fileURLToPath(new URL('../src/plugins/', import.meta.url))

const FULL_WAKE: PowerEvent = { kind: 'didWake', wake: 'full' }
const DARK_WAKE: PowerEvent = { kind: 'didWake', wake: 'dark' }
const CLOCK_JUMP: PowerEvent = { kind: 'clockJumped' }

/** A bridge on the `feishu` fixture, the watcher, the sidecar and the `power` fixture. */
function powered(t: Parameters<typeof linked>[0]): World {
  return linked(t, {}, [POWER_ROOT])
}

/** The plugin `name` as the kernel's explain() has it: its state, its reason and the plugin names it left unresolved. */
function pluginOf(w: World, name: string): unknown[] {
  const plugin = w.explain().plugins.find((each) => each.name === name)
  assert.ok(plugin, `the kernel has ${name}`)
  return [plugin.state, plugin.reason, plugin.unresolved]
}

/** What set off each rebuild the log has, in order. */
function rebuilds(w: World): unknown[] {
  return logLines(w.logFile)
    .filter((line) => line['plugin'] === 'feishu' && line['event'] === 'connection.rebuild')
    .map((line) => line['detail'])
}

test('the contract: power/event, an observation hook; the power plugin that publishes it is a directory of the root the bridge runs from', () => {
  assert.deepEqual(
    [powerEvent.id, powerEvent.kind, powerEvent.keyed, powerEvent.errors],
    ['power/event', 'parallel', false, 'report'],
  )
  const names = pluginDirs([PLUGINS]).dirs.map((dir) => dir.name)
  assert.ok(names.includes('feishu') && names.includes('power'), names.join(', '))
})

test('feishu taps power/event, the hook itself in its optional: active with no reason and nothing unresolved with no plugin publishing it; active as well with the power fixture publishing the hook of the contract, and with the fixture turned off', async (t) => {
  const alone = linked(t)
  await alone.start()
  assert.deepEqual(pluginOf(alone, 'feishu'), ['active', undefined, undefined])
  assert.deepEqual(
    alone
      .explain()
      .taps.filter((tap) => tap.hook === powerEvent.id)
      .map((tap) => [tap.plugin, tap.scope]),
    [['feishu', 'root']],
  )
  assert.deepEqual(
    alone.explain().hooks.filter((hook) => hook.id === powerEvent.id),
    [],
    'nobody publishes it',
  )
  const view = await alone.view()
  assert.deepEqual([view?.state, view?.reason], ['active', null], 'and so does the status')
  const w = powered(t)
  await w.start()
  assert.deepEqual(
    w
      .explain()
      .hooks.filter((hook) => hook.id === powerEvent.id)
      .map((hook) => [hook.owner, hook.kind, hook.keyed]),
    [['power', 'parallel', false]],
  )
  assert.deepEqual(pluginOf(w, 'feishu'), ['active', undefined, undefined])
  await w.reload({ power: false })
  assert.deepEqual(pluginOf(w, 'power'), ['disabled', undefined, undefined])
  assert.deepEqual(pluginOf(w, 'feishu'), ['active', undefined, undefined])
})

test('a full wake builds the connection anew at once with the same credentials: the old instance stays until the new one is up, and is closed then; at most two, one at the end; each hands events over with its own moment; nobody hears a change, and the status keeps the moment the plugin came up', async (t) => {
  const w = powered(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  const up = w.clock.now()
  old.ready()
  await w.walk(1000)
  await power.tell(FULL_WAKE)
  assert.equal(connections.opened.length, 2)
  const fresh = connections.last()
  assert.deepEqual(
    [fresh.credentials, fresh.started, fresh.closed, old.closed],
    [{ appId: APP_ID, appSecret: SECRET }, 1, false, false],
  )
  assert.deepEqual(rebuilds(w), [{ cause: 'didWake' }])
  assert.equal(await handOver(old, 'ev_old'), 'handed', 'the old one hands events over while the new one is built')
  await w.walk(1000)
  const late: Promise<unknown>[] = []
  old.onClose = () => {
    late.push(handOver(old, 'ev_late'))
  }
  const back = w.clock.now()
  fresh.ready()
  await settle()
  assert.deepEqual([old.closed, fresh.closed], [true, false])
  assert.deepEqual(connections.live(), [fresh])
  assert.equal(connections.peak, 2)
  assert.deepEqual(await Promise.all(late), ['handed'])
  assert.equal(await handOver(fresh, 'ev_new'), 'handed')
  assert.deepEqual(handed(), [
    [APP_ID, up, { event_id: 'ev_old' }],
    [APP_ID, up, { event_id: 'ev_late' }],
    [APP_ID, back, { event_id: 'ev_new' }],
  ])
  assert.deepEqual(watch.heard, [{ state: 'connected', at: up }], 'connected all along')
  assert.equal(await reportLine(w), `飞书连接：连着，${paris(up)} 连上`)
  await w.walk(2 * REBUILD_MS)
  assert.equal(connections.opened.length, 2, 'nothing more opens')
})

test('a clock jump builds the connection anew as a full wake does; a dark wake, sleep coming and the power source changing open and close nothing', async (t) => {
  const w = powered(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  old.ready()
  const others: PowerEvent[] = [
    DARK_WAKE,
    { kind: 'willSleep' },
    { kind: 'sourceChanged', source: 'battery' },
    { kind: 'sourceChanged', source: 'ac' },
  ]
  for (const event of others) await power.tell(event)
  assert.deepEqual([connections.opened.length, old.closed], [1, false])
  assert.deepEqual(rebuilds(w), [])
  await power.tell(CLOCK_JUMP)
  assert.equal(connections.opened.length, 2)
  assert.deepEqual(rebuilds(w), [{ cause: 'clockJumped' }])
  const fresh = connections.last()
  assert.deepEqual([fresh.credentials, old.closed], [{ appId: APP_ID, appSecret: SECRET }, false])
  fresh.ready()
  assert.deepEqual(connections.live(), [fresh])
  assert.equal(connections.peak, 2)
})

test('a wake while an instance is being built closes that one at once and opens another, before anything came up as after: never more than two open, one at the end; what a closed one says counts for nothing', async (t) => {
  const w = powered(t)
  await w.start()
  const [first] = connections.opened
  assert.ok(first)
  await power.tell(FULL_WAKE)
  const second = connections.last()
  assert.deepEqual([first.closed, connections.live()], [true, [second]], 'the first one never came up')
  assert.equal(await reportLine(w), '飞书连接：正在连接')
  const up = w.clock.now()
  second.ready()
  await settle()
  await power.tell(FULL_WAKE)
  const third = connections.last()
  await power.tell(FULL_WAKE)
  const fourth = connections.last()
  assert.equal(connections.opened.length, 4)
  assert.deepEqual([third.closed, connections.live()], [true, [second, fourth]])
  third.ready()
  third.failed(EXHAUSTED)
  await settle()
  assert.deepEqual(connections.live(), [second, fourth], 'the closed one is no orphan')
  fourth.ready()
  await settle()
  assert.deepEqual(connections.live(), [fourth])
  assert.equal(connections.peak, 2)
  assert.deepEqual(watch.heard, [{ state: 'connected', at: up }])
  await w.walk(2 * REBUILD_MS)
  assert.equal(connections.opened.length, 4, 'and sets no rebuild')
  assert.deepEqual(rebuilds(w), [{ cause: 'didWake' }, { cause: 'didWake' }, { cause: 'didWake' }])
})

test('the first instance failing before it ever came up: closed at once, the plugin disconnected, failed, from connecting; a wake builds the connection at once, and the minute set by the failure passes with nothing more', async (t) => {
  const w = powered(t)
  await w.start()
  const [first] = connections.opened
  assert.ok(first)
  await w.walk(1000)
  const failed = w.clock.now()
  first.failed(BUSY)
  await settle()
  assert.deepEqual(connections.live(), [])
  assert.deepEqual(watch.heard, [{ state: 'disconnected', at: failed, reason: 'failed' }])
  assert.equal(
    await reportLine(w),
    `飞书连接：断开，${paris(failed)} 起；开发包放弃了重连，${paris(failed + REBUILD_MS)} 新建连接再试`,
  )
  await power.tell(FULL_WAKE)
  const second = connections.last()
  await w.walk(REBUILD_MS)
  assert.deepEqual([connections.opened.length, connections.live()], [2, [second]])
  const up = w.clock.now()
  second.ready()
  await settle()
  assert.deepEqual(watch.heard.at(-1), { state: 'connected', at: up })
  assert.deepEqual(rebuilds(w), [{ cause: 'didWake' }])
})

test("a wake in the minute after a fatal error builds the connection at once, and the minute's rebuild never comes", async (t) => {
  const w = powered(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  old.ready()
  await w.walk(1000)
  const failed = w.clock.now()
  old.failed(EXHAUSTED)
  await settle()
  await w.walk(10_000)
  await power.tell(FULL_WAKE)
  assert.equal(connections.opened.length, 2)
  const fresh = connections.last()
  assert.equal(old.closed, false)
  await w.walk(REBUILD_MS)
  assert.deepEqual([connections.opened.length, fresh.closed], [2, false], "the minute's rebuild was cancelled")
  const back = w.clock.now()
  fresh.ready()
  await settle()
  assert.deepEqual(connections.live(), [fresh])
  assert.deepEqual(watch.heard.slice(1), [
    { state: 'disconnected', at: failed, reason: 'failed' },
    { state: 'connected', at: back },
  ])
  assert.deepEqual(rebuilds(w), [{ cause: 'didWake' }])
})

test("the kept instance failing while a wake's is being built: disconnected, failed, the kept one closed only once a newer one is up; one up within the minute cancels the minute's rebuild, one not up by then is replaced by it", async (t) => {
  const w = powered(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  old.ready()
  await power.tell(FULL_WAKE)
  const slow = connections.last()
  await w.walk(1000)
  const failed = w.clock.now()
  old.failed(EXHAUSTED)
  await settle()
  assert.deepEqual(watch.heard.at(-1), { state: 'disconnected', at: failed, reason: 'failed' })
  assert.equal(
    await reportLine(w),
    `飞书连接：断开，${paris(failed)} 起；开发包放弃了重连，${paris(failed + REBUILD_MS)} 新建连接再试`,
  )
  await w.walk(REBUILD_MS - 1)
  assert.deepEqual([connections.opened.length, old.closed, slow.closed], [2, false, false])
  await w.walk(1)
  assert.equal(connections.opened.length, 3, 'a minute after the failure')
  const next = connections.last()
  assert.deepEqual([old.closed, slow.closed, next.closed], [false, true, false], 'the one not up by then is replaced')
  const back = w.clock.now()
  next.ready()
  await settle()
  assert.deepEqual(connections.live(), [next])
  assert.deepEqual(watch.heard.at(-1), { state: 'connected', at: back })
  await power.tell(FULL_WAKE)
  const quick = connections.last()
  next.failed(EXHAUSTED)
  await w.walk(1000)
  quick.ready()
  await settle()
  assert.deepEqual(connections.live(), [quick])
  await w.walk(REBUILD_MS)
  assert.equal(connections.opened.length, 4, "one up within the minute: the minute's rebuild never comes")
  assert.equal(connections.peak, 2)
  assert.deepEqual(rebuilds(w), [{ cause: 'didWake' }, { cause: 'failed' }, { cause: 'didWake' }])
})

test("a wake's instance that fails before it is up beside the kept one, up: the plugin stays connected and nobody hears anything; it is built again a minute later; a failure while a rebuild is set sets no second one, which a wake would leave behind", async (t) => {
  const w = powered(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  const up = w.clock.now()
  old.ready()
  await power.tell(FULL_WAKE)
  const lost = connections.last()
  lost.failed(BUSY)
  await settle()
  assert.deepEqual([lost.closed, old.closed], [true, false])
  assert.deepEqual(watch.heard, [{ state: 'connected', at: up }])
  assert.equal(await reportLine(w), `飞书连接：连着，${paris(up)} 连上`)
  const failures = logLines(w.logFile).filter((line) => line['event'] === 'connection.failed')
  assert.deepEqual(
    failures.map((line) => [line['level'], line['detail']]),
    [['warn', BUSY]],
  )
  await w.walk(REBUILD_MS)
  assert.equal(connections.opened.length, 3)
  const again = connections.last()
  again.ready()
  await settle()
  assert.deepEqual(connections.live(), [again])
  await power.tell(FULL_WAKE)
  connections.last().failed(BUSY)
  const failed = w.clock.now()
  again.failed(EXHAUSTED)
  await settle()
  await power.tell(FULL_WAKE)
  const last = connections.last()
  await w.walk(2 * REBUILD_MS)
  assert.deepEqual([connections.opened.length, last.closed], [5, false], 'the wake cancelled the one rebuild set')
  const back = w.clock.now()
  last.ready()
  await settle()
  assert.deepEqual(connections.live(), [last])
  assert.equal(connections.peak, 2)
  assert.deepEqual(watch.heard.slice(1), [
    { state: 'disconnected', at: failed, reason: 'failed' },
    { state: 'connected', at: back },
  ])
})

test("the kept instance dropping and reconnecting by itself while a wake's is being built: disconnected for the network, then connected again, the kept one open beside the wake's; that one up replaces it, which is no change", async (t) => {
  const w = powered(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  const up = w.clock.now()
  old.ready()
  await power.tell(FULL_WAKE)
  const fresh = connections.last()
  await w.walk(1000)
  const lost = w.clock.now()
  old.dropped()
  await w.walk(1000)
  const again = w.clock.now()
  old.reconnected()
  await settle()
  assert.deepEqual(connections.live(), [old, fresh], 'the kept one up again, the one being built still built')
  assert.equal(await handOver(old, 'ev_old'), 'handed')
  await w.walk(1000)
  const back = w.clock.now()
  fresh.ready()
  await settle()
  assert.deepEqual(connections.live(), [fresh])
  assert.equal(await handOver(fresh, 'ev_new'), 'handed')
  assert.deepEqual(handed(), [
    [APP_ID, again, { event_id: 'ev_old' }],
    [APP_ID, back, { event_id: 'ev_new' }],
  ])
  assert.deepEqual(watch.heard, [
    { state: 'connected', at: up },
    { state: 'disconnected', at: lost, reason: 'network' },
    { state: 'connected', at: again },
  ])
  assert.equal(await reportLine(w), `飞书连接：连着，${paris(again)} 连上`)
})

test('Feishu refusing the credentials to the instance a wake opened: both instances closed, disconnected for the credentials; what either says after counts for nothing, and neither a wake nor a clock jump opens anything; turned off, the plugin taps power.event no more', async (t) => {
  const w = powered(t)
  await w.start()
  const [old] = connections.opened
  assert.ok(old)
  old.ready()
  await power.tell(FULL_WAKE)
  const fresh = connections.last()
  await w.walk(1000)
  const refused = w.clock.now()
  fresh.failed({ message: `pullConnectConfig failed: code=${String(REFUSED_CODE)}`, code: REFUSED_CODE })
  await settle()
  assert.deepEqual([old.closed, fresh.closed], [true, true])
  const heard = [...watch.heard]
  assert.deepEqual(heard.at(-1), { state: 'disconnected', at: refused, reason: 'credentials' })
  old.reconnected()
  fresh.ready()
  old.failed(EXHAUSTED)
  await power.tell(FULL_WAKE)
  await power.tell(CLOCK_JUMP)
  await w.walk(2 * REBUILD_MS)
  assert.deepEqual([connections.opened.length, connections.live()], [2, []])
  assert.deepEqual(watch.heard, heard)
  assert.ok((await reportLine(w))?.startsWith(`飞书连接：凭据被拒（错误码 ${String(REFUSED_CODE)}）`))
  assert.deepEqual(rebuilds(w), [{ cause: 'didWake' }])
  await w.reload({ on: false })
  assert.deepEqual(
    w.explain().taps.filter((tap) => tap.hook === powerEvent.id),
    [],
  )
  await power.tell(FULL_WAKE)
  assert.deepEqual([connections.opened.length, connections.live()], [2, []])
})
