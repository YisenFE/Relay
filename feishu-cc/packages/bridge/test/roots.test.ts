// The plugin roots at the host seam (brief, "在哪里测"; spec §5.2 "加载器"): the bridge started through its one entry with
// two plugin roots, test/fixtures/first-plugins/ and test/fixtures/second-plugins/, each holding plugins of its own and
// one named twin (test/fixtures/twins.ts). It is driven by saving config.yaml and, for a fault, by the fake source of
// process events (test/fault.test.ts), and watched through POST /admin/status, the log, the kernel's explain(), and
// what the plugins write to their stores.

import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseStatus, statusLines } from '../src/cli/cli.ts'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { RETRY_MS, RETRY_TEXT } from '../src/host/fault.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import type { AdminStatus, PluginView } from '../src/host/server.ts'
import { BETA_BREAKS } from './fixtures/second-plugins/beta/index.ts'
import { breakers } from './fixtures/faults.ts'
import { heard } from './fixtures/heard.ts'
import { imported } from './fixtures/twins.ts'
import { APP_ID, Exits, FakeClock, fakeEvents, logLines, polled, post, scratch, standIn, stopAtEnd } from './helpers.ts'

const FIRST = fileURLToPath(new URL('fixtures/first-plugins/', import.meta.url))
const SECOND = fileURLToPath(new URL('fixtures/second-plugins/', import.meta.url))
/** The plugins of both roots. */
const ALL = ['alpha', 'beta', 'listener', 'stray', 'twin']

/** What a test sets in config.yaml; the rest is as the defaults. */
interface Settings {
  /** The plugins on; the others of the plugin roots are turned off by `plugins.<name>: false`. */
  readonly on: readonly string[]
  readonly defaultNew?: boolean
  /** More names under `plugins`, each turned off. */
  readonly strangers?: readonly string[]
}

function yaml(settings: Settings, all: readonly string[]): string {
  const off = [...all.filter((name) => !settings.on.includes(name)), ...(settings.strangers ?? [])]
  return [
    'takeover:',
    `  default_new: ${String(settings.defaultNew ?? false)}`,
    ...(off.length === 0 ? [] : ['plugins:', ...off.map((name) => `  ${name}: false`)]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

/** A bridge on `roots`, whose plugins are `all`, started with `settings`. */
function world(t: TestContext, settings: Settings, roots: readonly string[] = [FIRST, SECOND], all = ALL) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: roots,
    clock,
    tokens: { mod: undefined, admin: () => 'admin' },
    events,
    exit: exits.exit,
  }
  const configFile = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(configFile, yaml(settings, all))
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const logFile = join(options.dirs.logs, 'bridge.log')
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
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
    exits,
    rows,
    status,
    /** Starts the bridge, and waits until the host notices of its start have reached the plugins. */
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      await made.idle()
      return made
    },
    /**
     * Writes `next`, has the poll find it (helpers.ts, polled), lets the debounce run out, which queues the reload, and
     * waits until it has run.
     */
    reload: async (next: Settings): Promise<void> => {
      writeFileSync(configFile, yaml(next, all))
      polled(clock, logFile)
      clock.advance(DEBOUNCE_MS)
      await started().idle()
    },
    /** Moves the clock `ms` on and waits until what that queued has run. */
    walk: async (ms: number): Promise<void> => {
      clock.advance(ms)
      await started().idle()
    },
    /** Makes `breaker` (a name of test/fixtures/faults.ts) throw now, and returns what it threw. */
    thrown: (breaker: string): unknown => {
      const make = breakers.get(breaker)
      assert.ok(make, `${breaker} is set up`)
      make(0)
      try {
        clock.advance(0)
      } catch (error) {
        return error
      }
      return assert.fail('nothing was thrown')
    },
    /** Hands `error` to the bridge as an uncaught exception, and waits until what it queued has run. */
    uncaught: async (error: unknown): Promise<void> => {
      events.emit('uncaughtException', error)
      await started().idle()
    },
    /** The log lines of `event`. */
    lines: (event: string) => logLines(logFile).filter((line) => line['event'] === event),
    /** The state of `plugin` in the kernel; undefined when the kernel has no record of it. */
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

function parsed(text: string): unknown {
  return JSON.parse(text)
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'problems'].every((key) => key in value)
}

/** The event and message of a host.notice entry the listener heard. */
function noticeOf(entry: unknown): string[] {
  const notice: unknown = Array.isArray(entry) ? entry[1] : undefined
  assert.ok(typeof notice === 'object' && notice !== null && 'event' in notice && 'message' in notice)
  return [String(notice.event), String(notice.message)]
}

/** The host notice for the twin of the root `ignored`, left out for the one of the root `used`. */
function shadowedText(used: string, ignored: string): string {
  return `插件 twin 的目录在两个插件根目录里都有：装的是靠前的 ${join(used, 'twin')}，不装 ${join(ignored, 'twin')}`
}

test('the plugins of two roots are installed together: each runs, and the status lists both', async (t) => {
  const w = world(t, { on: ['alpha', 'beta'] })
  await w.start()
  assert.deepEqual((await w.status()).plugins.map((plugin) => `${plugin.name} ${plugin.state}`).toSorted(), [
    'alpha active',
    'beta active',
    'core active',
  ])
  const text = await w.statusText()
  assert.ok(text.includes('  alpha：active') && text.includes('  beta：active'), text.join('\n'))
  assert.deepEqual([w.rows('alpha').get('setups'), w.rows('beta').get('setups')], [1, 1])
  assert.deepEqual(
    await w.notices(),
    [['loader.shadowed', shadowedText(FIRST, SECOND)]],
    'the twin is told though it is off; nothing else, the names of both roots under plugins included',
  )
})

test("of two plugin directories of one name the earlier root's is loaded, the later one never imported; a host notice says which two, once", async (t) => {
  const w = world(t, { on: ['listener', 'twin'] })
  await w.start()
  assert.equal(w.state('twin'), 'active')
  const twin = w.rows('twin')
  assert.deepEqual(twin.get('built'), ['first'], "only the first root's factory was called")
  assert.equal(twin.get('running'), 'first')
  assert.ok(imported.has('first'))
  assert.equal(imported.has('second'), false, "the second root's index.ts was not imported")
  const used = join(FIRST, 'twin')
  const ignored = join(SECOND, 'twin')
  const message = shadowedText(FIRST, SECOND)
  assert.deepEqual(await w.notices(), [['loader.shadowed', message]])
  assert.deepEqual(
    w.lines('loader.shadowed').map((line) => [line['level'], line['detail']]),
    [['warn', { message, plugin: 'twin', used, ignored }]],
  )
  assert.deepEqual(w.heardNotices(), [['loader.shadowed', message]], 'host.notice took it to the plugins')
  await w.reload({ on: ['listener', 'twin'], defaultNew: true })
  assert.deepEqual(await w.notices(), [['loader.shadowed', message]], 'not again at the next reload')
  assert.deepEqual(w.heardNotices(), [['loader.shadowed', message]])
})

test('a name under plugins with a directory in either root is no stranger; one in neither root is noticed as before', async (t) => {
  const w = world(t, { on: ['alpha'], strangers: ['ghost'] })
  await w.start()
  assert.deepEqual(
    (await w.notices()).filter(([event]) => event === 'config.unknown-plugin'),
    [['config.unknown-plugin', 'plugins 下的 ghost 没有对应的插件目录，已忽略']],
    'beta, of the second root alone, is under plugins too',
  )
})

test('a plugin of the second root that throws from a timer of its own is paused alone, and enabled again a minute later', async (t) => {
  const w = world(t, { on: ['alpha', 'beta'] })
  await w.start()
  const error = w.thrown('beta')
  assert.ok(error instanceof Error && error.message === BETA_BREAKS, String(error))
  await w.uncaught(error)
  assert.equal(w.state('beta'), 'disabled')
  assert.equal(w.state('alpha'), 'active')
  assert.deepEqual(w.exits.codes, [], 'pinned on beta, not a fault of the host')
  assert.deepEqual(await w.held('beta'), { kind: 'paused', message: BETA_BREAKS })
  assert.deepEqual(
    (await w.notices()).filter(([event]) => event === 'plugin.paused'),
    [['plugin.paused', `插件 beta 抛出了没有接住的错误，已停用，${RETRY_TEXT}：${BETA_BREAKS}`]],
  )
  await w.walk(RETRY_MS - 1)
  assert.equal(w.state('beta'), 'disabled')
  await w.walk(1)
  assert.equal(w.state('beta'), 'active')
  assert.equal(w.rows('beta').get('setups'), 2, 'the same object set up once more')
  assert.equal(await w.held('beta'), null)
})

test("a plugin of the second root that the loader refuses is noticed with that root's index.ts; the others run", async (t) => {
  const w = world(t, { on: ['alpha', 'stray'] })
  await w.start()
  const file = join(SECOND, 'stray', 'index.ts')
  const message = `${file} 没有导出 plugin，没有装上；改完代码要重启桥接程序`
  assert.deepEqual(
    (await w.notices()).filter(([event]) => event === 'loader.rejected'),
    [['loader.rejected', message]],
  )
  assert.deepEqual(
    w.lines('loader.rejected').map((line) => line['detail']),
    [{ message, plugin: 'stray', file }],
  )
  assert.equal(w.state('alpha'), 'active')
  assert.equal(w.state('stray'), undefined)
})

test('a plugin of the second root turned on while the bridge runs is installed, and turned off is disabled', async (t) => {
  const w = world(t, { on: ['alpha'] })
  const bridge = await w.start()
  assert.equal(w.state('beta'), undefined, 'not installed while off')
  await w.reload({ on: ['alpha', 'beta'] })
  assert.equal(w.state('beta'), 'active')
  assert.equal(w.rows('beta').get('setups'), 1)
  assert.deepEqual(bridge.builtWith('beta'), {})
  await w.reload({ on: ['alpha'] })
  assert.equal(w.state('beta'), 'disabled')
  assert.equal(bridge.builtWith('beta'), undefined)
  assert.equal(w.state('alpha'), 'active')
  assert.equal(w.rows('alpha').get('setups'), 1, 'left alone throughout')
})

test('a shadowed directory is noticed as it appears: not again while it stays, again once it was gone and came back', async (t) => {
  const dir = scratch(t, '')
  const one = join(dir, 'one')
  const two = join(dir, 'two')
  mkdirSync(one)
  mkdirSync(two)
  standIn(one, join(FIRST, 'twin'))
  standIn(two, join(SECOND, 'twin'))
  const w = world(t, { on: ['twin'] }, [one, two], ['twin'])
  await w.start()
  const notice = ['loader.shadowed', shadowedText(one, two)]
  assert.deepEqual(await w.notices(), [notice])
  await w.reload({ on: ['twin'], defaultNew: true })
  assert.deepEqual(await w.notices(), [notice], 'not again while it stays')
  rmSync(join(two, 'twin'), { recursive: true })
  await w.reload({ on: ['twin'] })
  assert.deepEqual(await w.notices(), [notice], 'nothing as it goes')
  standIn(two, join(SECOND, 'twin'))
  await w.reload({ on: ['twin'], defaultNew: true })
  assert.deepEqual(await w.notices(), [notice, notice], 'again once it came back')
  assert.deepEqual(w.rows('twin').get('built'), ['first'])
})
