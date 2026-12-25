// The fault boundary at the host seam (brief, "在哪里测"; spec §5.2 "故障边界"): the bridge started through its one
// entry, its plugin root pointed at test/fixtures/fault-plugins/. node:test fails a test that registers a process-level
// uncaughtException listener, so a fault reaches the bridge only through its fake source of process events: a fixture
// throws from a timer of its own on the fake clock (test/fixtures/faults.ts), the error comes out of FakeClock.advance
// with its real stack, and the test emits it as `uncaughtException`. The minute of a retry and the hour of a repeat are
// walked on the fake clock. What happened is read from the kernel's explain(), POST /admin/status, the log, the fake
// exit, and what the plugins wrote to their stores.

import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import type { ErrorCode } from '@excitedjs/dreamux-kernel'
import { parseStatus, statusLines } from '../src/cli/cli.ts'
import { STALE_STORE } from '../src/core/plugin-store.ts'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { culprit, NOT_RUNNING, pluginRoots, RETRY_MS, RETRY_TEXT, recovery, REPEAT_MS } from '../src/host/fault.ts'
import { LifecycleQueue } from '../src/host/lifecycle.ts'
import { observed } from '../src/host/hooks.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import type { AdminStatus, PluginView } from '../src/host/server.ts'
import { BREAK } from './fixtures/fault-plugins/breaker/index.ts'
import { DIRECT, LATER, NOW } from './fixtures/fault-plugins/callee/index.ts'
import { ALWAYS, FAILS } from './fixtures/fault-plugins/failer/index.ts'
import { GRUMBLE } from './fixtures/fault-plugins/grumbler/index.ts'
import { READ_MS, WRITE_MS } from './fixtures/fault-plugins/lingerer/index.ts'
import { TICK, TICK_MS } from './fixtures/fault-plugins/ticker/index.ts'
import { breakers } from './fixtures/faults.ts'
import { heard } from './fixtures/heard.ts'
import {
  APP_ID,
  Exits,
  FakeClock,
  fakeEvents,
  FEISHU_SECTION,
  logLines,
  polled,
  post,
  scratch,
  stopAtEnd,
  until,
} from './helpers.ts'

const ROOT = fileURLToPath(new URL('fixtures/fault-plugins/', import.meta.url))
const ALL = [
  'breaker',
  'callee',
  'caller',
  'failer',
  'grumbler',
  'lingerer',
  'listener',
  'router',
  'steady',
  'tapper',
  'ticker',
  'waiter',
]

/** What a test sets in config.yaml; the rest is as the defaults. */
interface Settings {
  /** The plugins on; the others of the plugin root are turned off. */
  readonly on: readonly string[]
  readonly defaultNew?: boolean
  readonly allowlist?: readonly string[]
}

function yaml(settings: Settings): string {
  const off = ALL.filter((name) => !settings.on.includes(name))
  return [
    'takeover:',
    `  default_new: ${String(settings.defaultNew ?? false)}`,
    'security:',
    `  allowlist: ${JSON.stringify(settings.allowlist ?? [])}`,
    ...(off.length === 0 ? [] : ['plugins:', ...off.map((name) => `  ${name}: false`)]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

/** A configuration that does not validate: the bridge stalls on it. */
const INVALID = `takeover:\n  default_new: maybe\n${FEISHU_SECTION}`

function world(t: TestContext, settings: Settings | string) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [ROOT],
    clock,
    tokens: { mod: undefined, admin: () => 'admin' },
    events,
    exit: exits.exit,
  }
  const configFile = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(configFile, typeof settings === 'string' ? settings : yaml(settings))
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const logFile = join(options.dirs.logs, 'bridge.log')
  const lines = (event: string) => logLines(logFile).filter((line) => line['event'] === event)
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
  }
  /**
   * Writes the configuration, has the poll find it (helpers.ts, polled), then moves the clock `ms` on (the debounce by
   * default), which queues the reload (test/reload.test.ts).
   */
  const save = (next: Settings, ms = DEBOUNCE_MS): void => {
    writeFileSync(configFile, yaml(next))
    polled(clock, logFile)
    clock.advance(ms)
  }
  const status = async (): Promise<AdminStatus> => {
    const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
    assert.equal(reply.status, 200)
    const parsed: unknown = JSON.parse(reply.body)
    assert.ok(isStatus(parsed), reply.body)
    return parsed
  }
  /** The rows of `plugin` in the state store, by key, values parsed; through a connection of the test's own. */
  const rows = (plugin: string): Map<string, unknown> => {
    const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
    try {
      const found = db.prepare('SELECT key, value FROM plugin_kv WHERE plugin = ?').all(plugin)
      return new Map(found.map((row) => [String(row['key']), parsed(String(row['value']))]))
    } finally {
      db.close()
    }
  }
  return {
    clock,
    events,
    exits,
    logFile,
    lines,
    rows,
    status,
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      return made
    },
    /** Saves `next` and waits until the reload it queued has run. */
    reload: async (next: Settings): Promise<void> => {
      save(next)
      await started().idle()
    },
    save,
    /** Moves the clock `ms` on and waits until what that queued has run. */
    walk: async (ms: number): Promise<void> => {
      clock.advance(ms)
      await started().idle()
    },
    /** Makes `breaker` (a name of test/fixtures/faults.ts) throw now, and returns what it threw. */
    thrown: (breaker: string, code?: ErrorCode): unknown => {
      const make = breakers.get(breaker)
      assert.ok(make, `${breaker} is set up`)
      make(0, code)
      return thrownBy(() => {
        clock.advance(0)
      })
    },
    /** Stops the bridge as SIGTERM does, and waits until it has exited 0. */
    stop: async (): Promise<void> => {
      const exit = exits.next()
      events.emit('SIGTERM')
      assert.equal(await exit, 0)
    },
    /** Hands `error` to the bridge as an uncaught exception, and waits until what it queued has run. */
    uncaught: async (error: unknown): Promise<void> => {
      events.emit('uncaughtException', error)
      await started().idle()
    },
    state: (plugin: string): string | undefined =>
      started()
        .kernel?.explain()
        .plugins.find((p) => p.name === plugin)?.state,
    held: async (plugin: string): Promise<PluginView['held'] | undefined> =>
      (await status()).plugins.find((p) => p.name === plugin)?.held,
    /** The events and messages of the recent problems. */
    notices: async (): Promise<string[][]> =>
      (await status()).problems.map((problem) => [problem.event, problem.message]),
    statusText: async (): Promise<string[]> => {
      const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
      return statusLines(parseStatus(reply.body))
    },
    /** The host notices the listener fixture heard, as their events and messages. */
    heardNotices: (): string[][] =>
      heard(rows('listener'))
        .filter((entry) => Array.isArray(entry) && entry[0] === 'host.notice')
        .map((entry) => noticeOf(entry)),
  }
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'problems'].every((key) => key in value)
}

function parsed(text: string): unknown {
  return JSON.parse(text)
}

/** The event and message of a host.notice entry the listener heard. */
function noticeOf(entry: unknown): string[] {
  const notice: unknown = Array.isArray(entry) ? entry[1] : undefined
  assert.ok(typeof notice === 'object' && notice !== null && 'event' in notice && 'message' in notice)
  return [String(notice.event), String(notice.message)]
}

/** What `fn` throws; fails when it throws nothing. */
function thrownBy(fn: () => void): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  return assert.fail('nothing was thrown')
}

/** The first notice message is about `plugin` being paused until its retry. */
function pausedText(plugin: string, what: string): string {
  return `插件 ${plugin} 抛出了没有接住的错误，已停用，${RETRY_TEXT}：${what}`
}

function stoppedText(plugin: string, what: string): string {
  return `插件 ${plugin} 一小时内第二次抛出没有接住的错误：${what}，已一直停用。${recovery(plugin)}`
}

test("a plugin's uncaught exception from its own timer disables that plugin alone; the others run, the bridge stays", async (t) => {
  const w = world(t, { on: ['breaker', 'steady'] })
  await w.start()
  const error = w.thrown('breaker')
  assert.ok(error instanceof Error && error.message === BREAK)
  await w.uncaught(error)
  assert.equal(w.state('breaker'), 'disabled')
  assert.equal(w.state('steady'), 'active')
  assert.deepEqual(w.exits.codes, [])
  assert.deepEqual(await w.held('breaker'), { kind: 'paused', message: BREAK })
  assert.deepEqual(await w.notices(), [['plugin.paused', pausedText('breaker', BREAK)]])
  const text = await w.statusText()
  assert.ok(text.includes(`  breaker：disabled（被故障边界暂停，等重试：${BREAK}）`), text.join('\n'))
})

test("a plugin that calls another's service and does not catch what it throws at once is stopped, not the provider", async (t) => {
  const w = world(t, { on: ['callee', 'caller'] })
  await w.start()
  const error = w.thrown('caller-now')
  assert.ok(error instanceof Error && error.cause instanceof Error && error.cause.message === NOW, String(error))
  await w.uncaught(error)
  assert.equal(w.state('caller'), 'disabled')
  assert.equal(w.state('callee'), 'active')
  assert.equal((await w.held('caller'))?.kind, 'paused')
  assert.equal(await w.held('callee'), null)
})

test('a plugin that throws from a timer of its own, set when another plugin called it, is the one stopped', async (t) => {
  const w = world(t, { on: ['callee', 'caller'] })
  await w.start()
  const make = breakers.get('caller-later')
  assert.ok(make)
  make(5)
  const error = thrownBy(() => {
    w.clock.advance(5)
  })
  assert.ok(error instanceof Error && error.message === LATER)
  await w.uncaught(error)
  assert.equal(w.state('callee'), 'disabled')
  assert.notEqual(w.state('caller'), 'disabled', 'it degrades, as it depends on callee, but is not held')
  assert.equal(await w.held('caller'), null)
})

test("of two plugin frames on the stack the topmost decides: a function of another plugin called straight is that one's", async (t) => {
  const w = world(t, { on: ['callee', 'caller'] })
  await w.start()
  const error = w.thrown('caller-direct')
  assert.ok(error instanceof Error && error.message === DIRECT)
  const frames = (error.stack ?? '')
    .split('\n')
    .filter((line) => line.includes(ROOT) || line.includes(pathToFileURL(ROOT).href))
  assert.ok(frames.length >= 2, "callee's frame, then caller's")
  await w.uncaught(error)
  assert.equal(w.state('callee'), 'disabled')
  assert.equal(await w.held('caller'), null)
})

test('an uncaught INACTIVE, STALE, SCOPE_CLOSED, ABORTED or TIMEOUT is logged, neither counted nor disabling', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  const codes: ErrorCode[] = ['INACTIVE', 'STALE', 'SCOPE_CLOSED', 'ABORTED', 'TIMEOUT']
  for (const code of codes) await w.uncaught(w.thrown('breaker', code))
  assert.equal(w.state('breaker'), 'active')
  assert.deepEqual(await w.notices(), [])
  assert.deepEqual(w.exits.codes, [])
  const skipped = w.lines('fault.skipped')
  assert.deepEqual(
    skipped.map((line) => [line['level'], String(line['error']).split(':', 1)[0]]),
    codes.map(() => ['warn', 'KernelError']),
  )
  assert.deepEqual(
    skipped.map((line) => /breaker throws (\w+)/.exec(String(line['error']))?.[1]),
    codes,
  )
  await w.uncaught(w.thrown('breaker'))
  await w.walk(RETRY_MS)
  await w.uncaught(w.thrown('breaker'))
  assert.equal((await w.held('breaker'))?.kind, 'stopped', 'the skipped ones were not counted: two faults stop it')
})

test('a minute after the first fault the plugin is enabled again and runs, its store handle working again', async (t) => {
  const w = world(t, { on: ['breaker', 'listener'] })
  const bridge = await w.start()
  w.events.emit('uncaughtException', w.thrown('breaker'))
  // The minute runs out before the disable has run: the retry waits for the handle to be switched off, then on. That the
  // retry comes no sooner than the minute is the next test's: here the disable has not run, so nothing could show it.
  w.clock.advance(RETRY_MS)
  await bridge.idle()
  assert.equal(w.state('breaker'), 'active')
  assert.equal(w.rows('breaker').get('setups'), 2, 'the same object set up once more, writing through its handle')
  assert.equal(await w.held('breaker'), null)
  assert.deepEqual(w.heardNotices(), [['plugin.paused', pausedText('breaker', BREAK)]])
  const make = breakers.get('breaker')
  assert.ok(make)
  make(1)
  assert.equal(w.rows('breaker').get('breaks'), 2, 'its handle stays on once the disable has been settled')
})

test('the retry comes a minute after the fault, not a millisecond sooner', async (t) => {
  assert.equal(RETRY_MS, 60_000, 'spec §5.2: a minute')
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  assert.equal(w.state('breaker'), 'disabled')
  await w.walk(RETRY_MS - 1)
  assert.equal(w.state('breaker'), 'disabled', 'a millisecond short of the minute')
  assert.equal(w.rows('breaker').get('setups'), 1)
  await w.walk(1)
  assert.equal(w.state('breaker'), 'active')
  assert.equal(w.rows('breaker').get('setups'), 2)
})

test('stopping ends the retry a fault set: no timer waits for it any more', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  assert.equal(w.clock.pending(RETRY_MS), 1, 'the retry waits')
  await w.stop()
  assert.equal(w.clock.pending(RETRY_MS), 0, 'stopping cancelled it')
})

test('turned off within the minute, the plugin is not enabled when its retry was due', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  await w.reload({ on: [] })
  await w.walk(RETRY_MS)
  assert.equal(w.state('breaker'), 'disabled')
  assert.equal(w.rows('breaker').get('setups'), 1)
  assert.equal(await w.held('breaker'), null)
})

test('a second fault within the hour stops the plugin for good; the notice says why and both ways back', async (t) => {
  const w = world(t, { on: ['ticker', 'listener'] })
  await w.start()
  const first = thrownBy(() => {
    w.clock.advance(TICK_MS)
  })
  assert.ok(first instanceof Error && first.message === TICK)
  await w.uncaught(first)
  await w.walk(RETRY_MS)
  assert.equal(w.state('ticker'), 'active')
  const second = thrownBy(() => {
    w.clock.advance(TICK_MS)
  })
  await w.uncaught(second)
  assert.equal(w.state('ticker'), 'disabled')
  const message = `一小时内第二次抛出没有接住的错误：${TICK}`
  assert.deepEqual(await w.held('ticker'), { kind: 'stopped', message })
  await w.walk(REPEAT_MS)
  assert.equal(w.state('ticker'), 'disabled', 'never retried')
  assert.equal(w.rows('ticker').get('setups'), 2)
  const notices = [
    ['plugin.paused', pausedText('ticker', TICK)],
    ['plugin.stopped', stoppedText('ticker', TICK)],
  ]
  assert.deepEqual(await w.notices(), notices)
  assert.deepEqual(w.heardNotices(), notices, 'the listener heard both, each in its own words')
  assert.ok(stoppedText('ticker', TICK).includes('重启桥接程序'))
  assert.ok(stoppedText('ticker', TICK).includes('plugins.ticker 关了再开'))
  const text = await w.statusText()
  assert.ok(text.includes(`  ticker：disabled（被故障边界一直停用：${message}）`), text.join('\n'))
})

test("an old object's timers read and write through its switched-off store handle: the STALE they throw is skipped, the new object runs on", async (t) => {
  // The handle's own error, not one the test made: what the old object's timers throw goes to the fault boundary.
  const w = world(t, { on: ['lingerer'] })
  await w.start()
  await w.reload({ on: ['lingerer'], defaultNew: true })
  assert.equal(w.rows('lingerer').get('setups'), 2, 'a new object replaced the first')
  // The reload moved the clock DEBOUNCE_MS: the first object's timers come due DEBOUNCE_MS before the new one's.
  const read = thrownBy(() => {
    w.clock.advance(READ_MS - DEBOUNCE_MS)
  })
  const written = thrownBy(() => {
    w.clock.advance(WRITE_MS - READ_MS)
  })
  for (const error of [read, written]) {
    assert.deepEqual(error instanceof Error && 'code' in error ? [error.code, error.message] : error, [
      'STALE',
      `${STALE_STORE}: lingerer`,
    ])
    await w.uncaught(error)
    assert.equal(w.state('lingerer'), 'active', 'the boundary skipped it: the new object was not disabled')
  }
  assert.equal(await w.held('lingerer'), null)
  assert.deepEqual(await w.notices(), [])
  assert.deepEqual(w.exits.codes, [])
  assert.deepEqual(
    w.lines('fault.skipped').map((line) => [line['level'], String(line['error']).split('\n', 1)[0]]),
    [
      ['warn', `KernelError: ${STALE_STORE}: lingerer`],
      ['warn', `KernelError: ${STALE_STORE}: lingerer`],
    ],
  )
  assert.equal(w.rows('lingerer').has('late-1'), false, "the old object's write did not land")
  w.clock.advance(DEBOUNCE_MS)
  assert.equal(w.rows('lingerer').has('late-2'), true, "the new object's own timer writes through its handle")
})

test('a fault more than an hour after the last counts as the first again', async (t) => {
  assert.equal(REPEAT_MS, 3_600_000, 'spec §5.2: an hour')
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  await w.walk(RETRY_MS)
  await w.walk(REPEAT_MS)
  await w.uncaught(w.thrown('breaker'))
  assert.equal((await w.held('breaker'))?.kind, 'paused')
  await w.walk(RETRY_MS)
  assert.equal(w.state('breaker'), 'active')
  assert.equal(w.rows('breaker').get('setups'), 3)
})

test('a fault exactly an hour after the last is no longer within the hour: it counts as the first again', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  await w.walk(RETRY_MS)
  await w.walk(REPEAT_MS - RETRY_MS)
  await w.uncaught(w.thrown('breaker'))
  assert.equal((await w.held('breaker'))?.kind, 'paused')
})

test('a fault of a plugin the boundary holds already, paused or stopped for good, is logged and not counted', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  w.events.emit('uncaughtException', w.thrown('breaker'))
  // The same object faults again before its disable has settled, while its store handle is still on.
  await w.uncaught(w.thrown('breaker'))
  assert.deepEqual(
    w.lines('fault.ignored').map((line) => line['detail']),
    [{ plugin: 'breaker', why: '它已经被故障边界停用' }],
  )
  assert.equal((await w.held('breaker'))?.kind, 'paused')
  await w.walk(RETRY_MS)
  assert.equal(w.state('breaker'), 'active')
  const make = breakers.get('breaker')
  assert.ok(make)
  make(TICK_MS)
  await w.uncaught(w.thrown('breaker'))
  assert.equal((await w.held('breaker'))?.kind, 'stopped')
  await w.uncaught(
    thrownBy(() => {
      w.clock.advance(TICK_MS)
    }),
  )
  assert.equal(w.lines('fault.ignored').length, 2, 'a fault while stopped for good is not counted either')
  assert.deepEqual(
    (await w.notices()).map(([event]) => event),
    ['plugin.paused', 'plugin.stopped'],
  )
})

test('a plugin stopped for good is retried in step 2 once what it reads changes, or plugins.<name> is turned off and on', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  await w.walk(RETRY_MS)
  await w.uncaught(w.thrown('breaker'))
  assert.equal((await w.held('breaker'))?.kind, 'stopped')
  await w.reload({ on: ['breaker'], allowlist: ['ou_x'] })
  assert.equal(w.state('breaker'), 'disabled', 'a section it does not read changed: left as it is')
  await w.reload({ on: ['breaker'], defaultNew: true })
  assert.equal(w.state('breaker'), 'active')
  assert.equal(w.rows('breaker').get('setups'), 3)
  assert.equal(await w.held('breaker'), null)
  await w.uncaught(w.thrown('breaker'))
  assert.equal((await w.held('breaker'))?.kind, 'stopped', 'within the hour of the last fault: stopped again')
  await w.reload({ on: [], defaultNew: true })
  await w.reload({ on: ['breaker'], defaultNew: true })
  assert.equal(w.state('breaker'), 'active')
  assert.equal(w.rows('breaker').get('setups'), 4)
})

test('a plugin whose setup throws at the start is enabled once a minute later, and starts', async (t) => {
  const w = world(t, { on: ['failer'] })
  await w.start()
  assert.equal(w.state('failer'), 'failed')
  assert.deepEqual(await w.held('failer'), { kind: 'paused', message: '启动失败' })
  await w.walk(RETRY_MS)
  assert.equal(w.state('failer'), 'active')
  assert.equal(w.rows('failer').get('setups'), 2)
  assert.equal(await w.held('failer'), null)
})

test('a plugin whose setup fails again on its retry stays failed, with a notice, and is not retried again', async (t) => {
  const w = world(t, { on: ['failer'], allowlist: [ALWAYS] })
  await w.start()
  await w.walk(RETRY_MS)
  assert.equal(w.state('failer'), 'failed')
  assert.equal(await w.held('failer'), null)
  const notices = await w.notices()
  assert.equal(notices.length, 2, JSON.stringify(notices))
  const [event, message = ''] = notices[1] ?? []
  assert.equal(event, 'plugin.retry-failed')
  assert.ok(message.startsWith('插件 failer 重试后仍然没有启动：'), message)
  assert.ok(message.includes(FAILS) && message.endsWith(`；留在 failed。${recovery('failer')}`), message)
  await w.walk(RETRY_MS)
  assert.equal(w.rows('failer').get('setups'), 2)
  assert.deepEqual(w.exits.codes, [])
})

test('a plugin turned on that fails to activate is retried a minute later with the configuration in effect; an inactive one is not', async (t) => {
  const w = world(t, { on: ['steady'] })
  await w.start()
  await w.reload({ on: ['steady', 'failer', 'caller'], defaultNew: true })
  const status = await w.status()
  assert.equal(status.config.rejected, null, 'the configuration is in effect')
  assert.equal(w.state('failer'), 'failed')
  assert.equal(w.state('caller'), 'inactive')
  assert.equal(await w.held('caller'), null)
  await w.walk(RETRY_MS)
  assert.equal(w.state('failer'), 'active')
  assert.equal(w.state('caller'), 'inactive')
  assert.deepEqual(
    (await w.notices()).map(([event]) => event ?? '').toSorted((a, b) => a.localeCompare(b)),
    ['plugin.failed', 'plugin.inactive'],
    'nothing more for the inactive one',
  )
})

test('the retry of the first fault is void once a reload restarted the plugin: a second fault stops it, and it stays stopped', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  await w.walk(RETRY_MS / 2)
  await w.reload({ on: ['breaker'], defaultNew: true })
  assert.equal(w.state('breaker'), 'active', 'the change of what it reads brought it back')
  await w.uncaught(w.thrown('breaker'))
  assert.equal((await w.held('breaker'))?.kind, 'stopped')
  await w.walk(RETRY_MS)
  assert.equal(w.state('breaker'), 'disabled', "the first fault's retry does not enable it")
  assert.equal(w.rows('breaker').get('setups'), 2)
})

test('a retry due while a reload that clashes the plugin waits ahead of it in the queue does not enable it', async (t) => {
  const w = world(t, { on: ['breaker', 'router', 'tapper'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  w.clock.advance(RETRY_MS - 2 * DEBOUNCE_MS)
  // The debounce runs out first, which queues the reload; the retry, due a moment later, queues behind it.
  w.save({ on: ['breaker', 'router', 'tapper'], defaultNew: true }, 3 * DEBOUNCE_MS)
  await w.walk(0)
  assert.equal(w.lines('plugin.key-clash').length, 1)
  assert.equal(w.state('breaker'), 'disabled')
  assert.equal((await w.held('breaker'))?.kind, 'clash')
  assert.equal(w.rows('breaker').get('setups'), 2, 'the reload set up a new object; the retry enabled nothing')
})

test('a pending retry is cancelled when the plugin is disabled for a clash within the minute', async (t) => {
  const w = world(t, { on: ['breaker', 'router', 'tapper'] })
  await w.start()
  await w.uncaught(w.thrown('breaker'))
  await w.reload({ on: ['breaker', 'router', 'tapper'], defaultNew: true })
  assert.equal((await w.held('breaker'))?.kind, 'clash')
  await w.walk(RETRY_MS)
  assert.equal(w.state('breaker'), 'disabled')
  assert.equal((await w.held('breaker'))?.kind, 'clash')
  assert.equal(w.state('tapper'), 'active')
})

test('after a retry enables a plugin the check after loading runs: one that taps a key another taps is disabled', async (t) => {
  const w = world(t, { on: ['failer', 'router', 'tapper'] })
  await w.start()
  assert.equal(w.state('failer'), 'failed')
  assert.deepEqual(w.lines('plugin.key-clash'), [], 'failed, it tapped nothing the start could find')
  await w.walk(RETRY_MS)
  assert.equal(w.state('failer'), 'disabled')
  assert.equal(w.state('tapper'), 'active')
  assert.equal((await w.held('failer'))?.kind, 'clash')
  const clash = (await w.notices()).find(([event]) => event === 'plugin.key-clash')
  assert.deepEqual(clash, [
    'plugin.key-clash',
    '插件 failer、tapper 挂了钩子 fault-router/route 的同一个键 home：停用了 failer；改到它的配置或重启桥接程序后再试',
  ])
})

test('an uncaught exception with no plugin frame writes one line to stderr and exits 1', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  w.events.emit('uncaughtException', new Error('the host breaks'))
  assert.deepEqual(w.exits.codes, [1])
  assert.deepEqual(w.exits.stderr, ['feishu-cc: fault.unattributed: Error: the host breaks'])
  const [line] = w.lines('fault.unattributed')
  assert.equal(line?.['level'], 'error')
  assert.match(String(line['error']), /^Error: the host breaks\n {4}at /)
  w.events.emit('uncaughtException', 'a thrown string')
  assert.deepEqual(w.exits.codes, [1, 1], 'a thrown value with no stack has no plugin frame either')
  assert.equal(w.exits.stderr[1], 'feishu-cc: fault.unattributed: a thrown string')
  assert.equal(w.state('breaker'), 'active')
})

test('a fault pinned on a plugin the kernel has no record of, or come while stalled or stopping, is logged only', async (t) => {
  const frame = (name: string): Error => {
    const error = new Error(`${name} breaks`)
    error.stack = `Error: ${name} breaks\n    at tick (${pathToFileURL(join(ROOT, name, 'index.ts')).href}:1:1)`
    return error
  }
  const stalled = world(t, INVALID)
  const bridge = await stalled.start()
  assert.notEqual(bridge.stalled, null)
  stalled.events.emit('uncaughtException', frame('breaker'))
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.uncaught(frame('nowhere'))
  await w.uncaught(frame('core'))
  w.events.emit('SIGTERM')
  w.events.emit('uncaughtException', w.thrown('breaker'))
  await until(() => w.exits.codes.length > 0)
  assert.deepEqual(w.exits.codes, [0])
  assert.deepEqual(stalled.exits.codes, [])
  assert.deepEqual(
    [...stalled.lines('fault.ignored'), ...w.lines('fault.ignored')].map((line) => line['detail']),
    [
      { plugin: 'breaker', why: '桥接程序在停工，没有装插件' },
      { plugin: 'nowhere', why: NOT_RUNNING },
      { plugin: 'core', why: NOT_RUNNING },
      { plugin: 'breaker', why: '桥接程序正在收尾' },
    ],
  )
})

test('what the kernel reports to onError joins the recent problems uncounted, and nothing onError throws reaches the kernel', async (t) => {
  const w = world(t, { on: ['grumbler', 'breaker'] })
  const bridge = await w.start()
  await w.reload({ on: ['grumbler', 'breaker'], allowlist: ['ou_a'] })
  await w.reload({ on: ['grumbler', 'breaker'], allowlist: ['ou_b'] })
  const reported = (await w.notices()).filter(([event]) => event === 'kernel.error')
  assert.equal(reported.length, 2, 'one for each config.changed the grumbler threw on')
  const [, first = ''] = reported[0] ?? []
  assert.ok(first.startsWith('内核隔离了一个错误（HANDLER，插件 grumbler）：'), first)
  assert.ok(first.includes(GRUMBLE), first)
  assert.equal(w.state('grumbler'), 'active')
  assert.equal(await w.held('grumbler'), null)
  assert.equal(w.lines('kernel.error')[0]?.['level'], 'error')
  // The log cannot be written now: onError's write throws, and the kernel would print what reaches it.
  rmSync(w.logFile)
  mkdirSync(w.logFile)
  const printed: unknown[] = []
  const print = console.error
  console.error = (...args: unknown[]) => {
    printed.push(args)
  }
  try {
    await bridge.kernel?.root.call(observed['config.changed'], {})
  } finally {
    console.error = print
    rmSync(w.logFile, { recursive: true })
  }
  assert.deepEqual(printed, [])
  const after = (await w.notices()).filter(([event]) => event === 'kernel.error')
  assert.equal(after.length, 3, 'the recent problems kept it')
  w.events.emit('unhandledRejection', w.thrown('breaker'))
  assert.equal(w.state('breaker'), 'active')
  assert.deepEqual(w.exits.codes, [])
  const [rejection] = w.lines('fault.unhandled-rejection')
  assert.equal(rejection?.['level'], 'error')
  assert.match(String(rejection['error']), new RegExp(`^Error: ${BREAK}`))
  assert.equal(
    (await w.notices()).filter(([event]) => event !== 'kernel.error').length,
    0,
    'neither counted: no notice',
  )
})

test('a dependent the kernel activates along with the plugin it waited for, and that fails, is noticed and retried', async (t) => {
  const w = world(t, { on: ['waiter'] })
  await w.start()
  assert.equal(w.state('waiter'), 'inactive')
  await w.reload({ on: ['waiter', 'callee'] })
  assert.equal(w.state('waiter'), 'failed', 'activated outside the batch the driver gave the kernel')
  assert.deepEqual(await w.held('waiter'), { kind: 'paused', message: '启动失败' })
  const notices = await w.notices()
  assert.deepEqual(
    notices.map(([event]) => event),
    ['plugin.inactive', 'plugin.failed'],
    'no kernel.error beside its own notice',
  )
  const failed = notices.find(([event]) => event === 'plugin.failed')
  assert.ok(failed?.[1]?.startsWith('插件 waiter 启动失败：') && failed[1].endsWith(`；${RETRY_TEXT}`), String(failed))
  await w.walk(RETRY_MS)
  assert.equal(w.state('waiter'), 'active')
  assert.equal(w.rows('waiter').get('setups'), 2)
})

test('a fault of a plugin the configuration turned off, or that is held for a clash, is logged and not counted', async (t) => {
  const w = world(t, { on: ['breaker', 'router', 'tapper'] })
  await w.start()
  const make = breakers.get('breaker')
  assert.ok(make)
  // Timers of the first object, set while its handle works, that fire once it is gone.
  make(TICK_MS)
  make(2 * TICK_MS)
  await w.reload({ on: ['breaker', 'router', 'tapper'], defaultNew: true })
  assert.equal((await w.held('breaker'))?.kind, 'clash')
  await w.uncaught(
    thrownBy(() => {
      w.clock.advance(TICK_MS)
    }),
  )
  assert.equal((await w.held('breaker'))?.kind, 'clash', 'still held for the clash, and no retry set')
  await w.reload({ on: ['router', 'tapper'], defaultNew: true })
  await w.uncaught(
    thrownBy(() => {
      w.clock.advance(TICK_MS)
    }),
  )
  await w.walk(RETRY_MS)
  assert.equal(w.state('breaker'), 'disabled')
  assert.equal(await w.held('breaker'), null)
  assert.deepEqual(
    w.lines('fault.ignored').map((line) => line['detail']),
    [
      { plugin: 'breaker', why: NOT_RUNNING },
      { plugin: 'breaker', why: NOT_RUNNING },
    ],
  )
  assert.deepEqual(
    (await w.notices()).filter(([event]) => event === 'plugin.paused' || event === 'plugin.stopped'),
    [],
  )
})

test('the plugin of a stack is read from its frames: the topmost under the plugin root, by path or by file URL', () => {
  const root = '/tmp/a b/plugins'
  const roots = pluginRoots(root)
  const url = pathToFileURL(root).href
  const cases: [string, string | undefined][] = [
    [`Error: ${root}/alpha/index.ts in the message\n    at f (node:internal/timers:1:1)`, undefined],
    [`Error: x\n    at f (${url}/my%20plugin/index.ts:3:9)\n    at g (${url}/beta/index.ts:1:1)`, 'my plugin'],
    [`Error: x\n    at f (${root}/gamma/lib/x.ts:3:9)`, 'gamma'],
    [`Error: x\n    at ${url}/delta/index.ts:3:9`, 'delta'],
    [`Error: x\n    at f (${url}/index.ts:3:9)`, undefined],
    [`Error: x\n    at f (/tmp/a b/other/epsilon/index.ts:3:9)`, undefined],
    [`Error: x\n    at f (${root}/p%41/index.ts:3:9)`, 'p%41'],
  ]
  for (const [stack, plugin] of cases) assert.equal(culprit(stack, roots), plugin, stack)
  // A file URL holds the root's path too when the root has nothing to encode: the name after it is read from the URL.
  const plain = pathToFileURL('/tmp/plugins').href
  assert.equal(
    culprit(`Error: x\n    at f (${plain}/my%20plugin/index.ts:1:1)`, pluginRoots('/tmp/plugins')),
    'my plugin',
  )
})

test('with two plugin roots, each gives its prefixes: the topmost frame under either names the plugin', () => {
  const first = '/tmp/first'
  const second = '/tmp/second b'
  const roots = [first, second].flatMap(pluginRoots)
  const url = pathToFileURL(second).href
  const inSecond = `Error: x\n    at f (${second}/beta/index.ts:3:9)`
  const cases: [string, string | undefined][] = [
    [inSecond, 'beta'],
    [`Error: x\n    at f (${url}/my%20plugin/index.ts:3:9)`, 'my plugin'],
    [`Error: x\n    at f (${url}/beta/index.ts:3:9)\n    at g (${first}/alpha/index.ts:1:1)`, 'beta'],
    [`Error: x\n    at f (${first}/alpha/index.ts:3:9)\n    at g (${url}/beta/index.ts:1:1)`, 'alpha'],
    [`Error: x\n    at f (/tmp/third/gamma/index.ts:3:9)`, undefined],
  ]
  for (const [stack, plugin] of cases) assert.equal(culprit(stack, roots), plugin, stack)
  assert.equal(culprit(inSecond, pluginRoots(first)), undefined, 'the first root alone does not see beta')
})

test('a lifecycle item that throws resolves to false and its error goes to the fault port; the next item runs', async () => {
  const heard: unknown[] = []
  const queue = new LifecycleQueue((error) => {
    heard.push(error)
  })
  const bug = new Error('a bug of the host')
  const failed = queue.run(async () => {
    await Promise.resolve()
    throw bug
  })
  const next = queue.run(async () => {
    await Promise.resolve()
  })
  assert.deepEqual([await failed, await next, heard], [false, true, [bug]])
})
