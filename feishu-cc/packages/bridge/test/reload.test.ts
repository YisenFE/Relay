// The configuration driver at the host seam (brief, "在哪里测"; spec §5.2 "配置驱动"): the bridge started through its one
// entry, its plugin root pointed at fixture plugins, driven by saving config.yaml, and watched through POST
// /admin/status, the log, the kernel's explain() and what the plugins write to their stores. The cases a fault boundary
// makes (a plugin paused until its retry, or stopped for good) are made, until ticket 31, by the host's own disable
// through the lifecycle queue (Bridge.suspend).

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { parseStatus, statusLines } from '../src/cli/cli.ts'
import { STALE_STORE } from '../src/core/plugin-store.ts'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { RETRY_TEXT } from '../src/host/fault.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import type { AdminStatus, PluginView } from '../src/host/server.ts'
import { ASK_MS, NEW, OLD } from './fixtures/reload-plugins/asker/index.ts'
import { DRAIN_MS } from './fixtures/reload-plugins/drainer/index.ts'
import { FACTORY_ERROR, FACTORY_FAIL, FAIL, FLAKY_ERROR } from './fixtures/reload-plugins/flaky/index.ts'
import { HANG, HANG_MS } from './fixtures/reload-plugins/hanging/index.ts'
import { LATE_MS } from './fixtures/reload-plugins/keeper/index.ts'
import { PROVIDE } from './fixtures/reload-plugins/shifty/index.ts'
import { APP_ID, Exits, FakeClock, fakeEvents, logLines, polled, post, scratch, stopAtEnd, until } from './helpers.ts'

/** The plugin root of this file's fixtures. */
const RELOAD = fileURLToPath(new URL('fixtures/reload-plugins/', import.meta.url))
/** The plugin root of ticket 28's fixtures, the example plugin among them. */
const PLUGINS = fileURLToPath(new URL('fixtures/plugins/', import.meta.url))
const ALL = [
  'asker',
  'bystander',
  'drainer',
  'flaky',
  'follower',
  'hanging',
  'holder',
  'keeper',
  'looper',
  'misshapen',
  'route-a',
  'route-b',
  'router',
  'shifty',
]
/** Ticket 28's fixtures but the example plugin and neighbor, which reads no section. */
const NOT_EXAMPLE = [
  'bad-sections',
  'broken-factory',
  'core',
  'dependent',
  'failing',
  'malformed',
  'misnamed',
  'nameless',
  'no-factory',
  'throwing-module',
  'transacting',
  'unbound',
  'unloadable',
]
const START = '2026-12-09T08:00:00.000Z'

/** What a test sets in config.yaml; the rest is as the defaults. */
interface Settings {
  /** The plugins on; the others of the plugin root are turned off by `plugins.<name>: false`. */
  readonly on: readonly string[]
  readonly defaultNew?: boolean
  readonly includeContent?: boolean
  readonly allowlist?: readonly string[]
  readonly dirs?: readonly string[]
  /** More names under `plugins`, each turned off. */
  readonly strangers?: readonly string[]
}

function yaml(settings: Settings, all: readonly string[] = ALL): string {
  const off = [...all.filter((name) => !settings.on.includes(name)), ...(settings.strangers ?? [])]
  return [
    'takeover:',
    `  default_new: ${String(settings.defaultNew ?? false)}`,
    'log:',
    `  include_content: ${String(settings.includeContent ?? false)}`,
    'security:',
    `  allowlist: ${JSON.stringify(settings.allowlist ?? [])}`,
    'claude:',
    `  config_dirs: ${JSON.stringify(settings.dirs ?? ['~/.claude'])}`,
    ...(off.length === 0 ? [] : ['plugins:', ...off.map((name) => `  ${name}: false`)]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

function world(t: TestContext, settings: Settings, root = RELOAD) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const all = root === PLUGINS ? [...NOT_EXAMPLE, 'example', 'neighbor'] : ALL
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [root],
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
  const lines = (event: string) => logLines(logFile).filter((line) => line['event'] === event)
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
  }
  /** Writes the configuration, has the poll find it (helpers.ts, polled), and lets the debounce run out, which queues the reload. */
  const save = (next: Settings | string): void => {
    writeFileSync(configFile, typeof next === 'string' ? next : yaml(next, all))
    polled(clock, logFile)
    clock.advance(DEBOUNCE_MS)
  }
  const status = async (): Promise<AdminStatus> => {
    const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
    assert.equal(reply.status, 200)
    const status: unknown = JSON.parse(reply.body)
    assert.ok(isStatus(status), reply.body)
    return status
  }
  return {
    clock,
    exits,
    configFile,
    lines,
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      return made
    },
    save,
    /** Saves `next` and waits until the reload it queued has run. */
    reload: async (next: Settings | string): Promise<void> => {
      save(next)
      await started().idle()
    },
    status,
    statusText: async (): Promise<string[]> => {
      const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
      return statusLines(parseStatus(reply.body))
    },
    /** The rows of `plugin` in the state store, by key, values parsed; through a connection of the test's own. */
    rows: (plugin: string): Map<string, unknown> => {
      const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
      try {
        const found = db.prepare('SELECT key, value FROM plugin_kv WHERE plugin = ?').all(plugin)
        return new Map(found.map((row) => [String(row['key']), parsed(String(row['value']))]))
      } finally {
        db.close()
      }
    },
    /** The state of `plugin` in the kernel; undefined when the kernel has no record of it. */
    state: (plugin: string): string | undefined =>
      started()
        .kernel?.explain()
        .plugins.find((p) => p.name === plugin)?.state,
    /** The events and messages of the recent problems. */
    notices: async (): Promise<string[][]> =>
      (await status()).problems.map((problem) => [problem.event, problem.message]),
  }
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'problems'].every((key) => key in value)
}

function parsed(text: string): unknown {
  return JSON.parse(text)
}

function byName(plugins: readonly PluginView[]): Map<string, PluginView> {
  return new Map(plugins.map((plugin) => [plugin.name, plugin]))
}

/** The times of the log lines of `event`, ISO 8601. */
function times(lines: readonly Record<string, unknown>[]): string[] {
  return lines.map((line) => String(line['time']))
}

test('the example plugin turned off is disabled and its record cleared; turned on, step 2 gives it a new object', async (t) => {
  const w = world(t, { on: ['example', 'neighbor'] }, PLUGINS)
  const bridge = await w.start()
  assert.equal(w.rows('example').get('setups'), 1)
  await w.reload({ on: ['neighbor'] })
  assert.equal(w.state('example'), 'disabled')
  assert.equal(bridge.builtWith('example'), undefined, 'its record is cleared')
  await w.reload({ on: ['example', 'neighbor'] })
  assert.equal(w.state('example'), 'active')
  assert.equal(w.rows('example').get('setups'), 2, 'a new object, activated once more')
  assert.deepEqual(bridge.builtWith('example'), { takeover: { default_new: false } })
  assert.equal(w.rows('neighbor').get('setups'), 1, 'neighbor was left alone throughout')
  assert.deepEqual(await w.notices(), [])
})

test('a change of the section the example plugin reads gives it a new object with the new value; neighbor is left alone', async (t) => {
  const w = world(t, { on: ['example', 'neighbor'] }, PLUGINS)
  const bridge = await w.start()
  await w.reload({ on: ['example', 'neighbor'], defaultNew: true })
  const example = w.rows('example')
  assert.equal(example.get('setups'), 2, 'upgraded once')
  assert.equal(example.get('default_new'), true, 'the new object got the new value')
  assert.deepEqual(bridge.builtWith('example'), { takeover: { default_new: true } })
  assert.equal(w.rows('neighbor').get('setups'), 1, 'it reads no section that changed')
  assert.equal(w.state('example'), 'active')
  assert.deepEqual(bridge.kernel?.explain().rejected, [])
  await w.reload({ on: ['example', 'neighbor'], defaultNew: true, includeContent: true })
  assert.equal(w.rows('example').get('setups'), 2, 'a change of a section it does not read leaves it alone')
})

test('a plugin turned off stays off when the section it reads changes', async (t) => {
  const w = world(t, { on: ['keeper'] })
  const bridge = await w.start()
  await w.reload({ on: [] })
  assert.equal(w.state('keeper'), 'disabled')
  await w.reload({ on: [], defaultNew: true })
  assert.equal(w.state('keeper'), 'disabled', 'not brought back: use() would enable a plugin it has a record of')
  assert.equal(w.rows('keeper').get('setups'), 1)
  assert.equal(bridge.builtWith('keeper'), undefined)
})

test('a plugin paused until its retry gets a new object in step 2 when what it reads changes, and its retry is cancelled', async (t) => {
  const w = world(t, { on: ['keeper', 'bystander'] })
  const bridge = await w.start()
  let cancelled = 0
  await bridge.suspend('keeper', { kind: 'paused', message: '测试里暂停' }, () => {
    cancelled += 1
  })
  assert.equal(w.state('keeper'), 'disabled')
  assert.deepEqual(byName((await w.status()).plugins).get('keeper')?.held, { kind: 'paused', message: '测试里暂停' })
  await w.reload({ on: ['keeper', 'bystander'], includeContent: true })
  assert.equal(w.state('keeper'), 'disabled', 'what it reads did not change: left as it is')
  assert.equal(cancelled, 0)
  await w.reload({ on: ['keeper', 'bystander'], includeContent: true, defaultNew: true })
  assert.equal(w.state('keeper'), 'active')
  assert.equal(w.rows('keeper').get('setups'), 2)
  assert.equal(w.rows('keeper').get('default_new'), true)
  assert.equal(cancelled, 1, 'the pending retry is void')
  assert.equal(byName((await w.status()).plugins).get('keeper')?.held, null)
})

test('a plugin stopped for good is left alone while what it reads stays, and retried in step 2 once it changes', async (t) => {
  const w = world(t, { on: ['keeper', 'bystander'] })
  const bridge = await w.start()
  await bridge.suspend('keeper', { kind: 'stopped', message: '测试里一直停用' })
  await bridge.idle()
  assert.equal(w.rows('keeper').get('disposed-1'), true, 'its dispose() wrote before the handle was switched off')
  assert.throws(
    () => {
      w.clock.advance(LATE_MS)
    },
    { code: 'STALE', message: `${STALE_STORE}: keeper` },
    'a plugin the host keeps disabled writes through a handle switched off',
  )
  await w.reload({ on: ['keeper', 'bystander'], includeContent: true })
  assert.equal(w.state('keeper'), 'disabled')
  assert.equal(w.rows('keeper').get('setups'), 1)
  const text = await w.statusText()
  assert.ok(text.includes('  keeper：disabled（被故障边界一直停用：测试里一直停用）'), text.join('\n'))
  await w.reload({ on: ['keeper', 'bystander'], includeContent: true, defaultNew: true })
  assert.equal(w.state('keeper'), 'active')
  assert.equal(w.rows('keeper').get('setups'), 2)
  assert.equal(byName((await w.status()).plugins).get('keeper')?.held, null)
})

test('a plugin paused until its retry and then stopped for good has its pending retry cancelled', async (t) => {
  const w = world(t, { on: ['keeper'] })
  const bridge = await w.start()
  let cancelled = 0
  await bridge.suspend('keeper', { kind: 'paused', message: '第一次' }, () => {
    cancelled += 1
  })
  await bridge.suspend('keeper', { kind: 'stopped', message: '第二次' })
  assert.equal(cancelled, 1, 'the first hold ended with the second')
  assert.deepEqual(byName((await w.status()).plugins).get('keeper')?.held, { kind: 'stopped', message: '第二次' })
})

test('a plugin stopped for good comes back when plugins.<name> is turned off and on again', async (t) => {
  const w = world(t, { on: ['keeper'] })
  const bridge = await w.start()
  await bridge.suspend('keeper', { kind: 'stopped', message: '测试里一直停用' })
  await w.reload({ on: [] })
  assert.equal(byName((await w.status()).plugins).get('keeper')?.held, null, 'turned off: no longer held')
  assert.equal(bridge.builtWith('keeper'), undefined)
  await w.reload({ on: ['keeper'] })
  assert.equal(w.state('keeper'), 'active')
  assert.equal(w.rows('keeper').get('setups'), 2)
})

test('turned off and its section changed in one save, a plugin is only disabled in step 3, never upgraded first', async (t) => {
  const w = world(t, { on: ['keeper'] })
  const bridge = await w.start()
  await w.reload({ on: [], defaultNew: true })
  assert.equal(w.state('keeper'), 'disabled')
  assert.equal(w.rows('keeper').get('setups'), 1, 'no new object was activated')
  assert.equal(w.rows('keeper').get('default_new'), false)
  assert.equal(bridge.builtWith('keeper'), undefined)
})

test('an upgrade the kernel refuses fails the reload: the running stay as they were, nothing new starts, status says so', async (t) => {
  const w = world(t, { on: ['keeper', 'flaky'] })
  const bridge = await w.start()
  const before = { on: ['keeper', 'flaky'] }
  const refused = yaml({ on: ['keeper', 'flaky', 'bystander'], defaultNew: true, allowlist: [FAIL] })
  await w.reload(refused)
  assert.equal(w.state('keeper'), 'active')
  assert.equal(w.state('flaky'), 'active')
  assert.deepEqual(
    bridge.builtWith('keeper'),
    { takeover: { default_new: false } },
    'still on the configuration before',
  )
  assert.deepEqual(bridge.builtWith('flaky'), { security: { allowlist: [], dirs: [] } })
  assert.equal(w.state('bystander'), undefined, 'the plugin it turned on was not started')
  assert.equal(w.rows('keeper').get('setups'), 2, "keeper's new object was built, and rolled back with flaky's")
  const status = await w.status()
  assert.equal(status.config.loadedAt, START, 'the configuration in effect is the one read at the start')
  const rejected = status.config.rejected
  assert.ok(rejected, 'the status says a configuration is not in effect')
  assert.match(
    rejected.message,
    /^配置没有生效：在跑的插件换代被内核拒绝（UPGRADE_FAILED）：.*flaky.*；生效的仍是上一份$/,
  )
  assert.ok(rejected.message.includes(FLAKY_ERROR), rejected.message)
  assert.deepEqual(await w.notices(), [['config.rejected', rejected.message]])
  assert.equal(readFileSync(w.configFile, 'utf8'), refused, 'the file is not written back')
  assert.ok((await w.statusText()).includes(rejected.message))
  assert.throws(
    () => {
      w.clock.advance(2 * LATE_MS)
    },
    { code: 'STALE', message: `${STALE_STORE}: keeper` },
    "the timer of keeper's rolled-back object writes through a handle switched off",
  )
  assert.equal(w.rows('keeper').has('late-1'), true, "the running object's own timer wrote before it")
  await w.reload(before)
  assert.equal((await w.status()).config.rejected, null, 'the file put back is in effect again')
})

test("a running plugin's factory that fails for the new configuration fails the reload as well", async (t) => {
  const w = world(t, { on: ['keeper', 'flaky'] })
  const bridge = await w.start()
  await w.reload({ on: ['keeper', 'flaky'], defaultNew: true, allowlist: [FACTORY_FAIL] })
  assert.deepEqual(bridge.builtWith('keeper'), { takeover: { default_new: false } })
  assert.equal(w.rows('keeper').get('setups'), 1)
  const message = `配置没有生效：插件 flaky 的工厂出错：${FACTORY_ERROR}；生效的仍是上一份`
  assert.deepEqual(await w.notices(), [['config.rejected', message]])
  assert.equal((await w.status()).config.rejected?.message, message)
})

test('the core checks the allowlist of the configuration in effect: a reload not in effect leaves the one before', async (t) => {
  const w = world(t, { on: ['flaky', 'asker'], allowlist: [OLD] })
  await w.start()
  /** Lets the asker claim once more from each sender, and resolves to what each claim answered. */
  const ask = async (round: number): Promise<unknown> => {
    w.clock.advance(ASK_MS)
    await until(() => w.rows('asker').has(`round-${String(round)}`))
    return w.rows('asker').get(`round-${String(round)}`)
  }
  assert.deepEqual(await ask(2), { [OLD]: 'first', [NEW]: 'refused' })
  await w.reload({ on: ['flaky', 'asker'], allowlist: [NEW, FAIL] })
  assert.ok((await w.status()).config.rejected, "flaky's upgrade was refused: the configuration is not in effect")
  assert.deepEqual(await ask(3), { [OLD]: 'first', [NEW]: 'refused' }, 'still the allowlist before')
  await w.reload({ on: ['flaky', 'asker'], allowlist: [NEW] })
  assert.equal((await w.status()).config.rejected, null)
  assert.deepEqual(await ask(4), { [OLD]: 'refused', [NEW]: 'first' }, 'the allowlist now in effect')
})

test('a plugin that step 2 starts already sees the configuration of its reload in effect', async (t) => {
  const w = world(t, { on: [], allowlist: [OLD] })
  await w.start()
  await w.reload({ on: ['asker'], allowlist: [NEW] })
  await until(() => w.rows('asker').has('round-1'))
  assert.deepEqual(w.rows('asker').get('round-1'), { [OLD]: 'refused', [NEW]: 'first' }, 'claimed in its setup')
})

test('a plugin turned on that fails to activate does not fail the reload: the rest is in effect, it is failed with a notice', async (t) => {
  const w = world(t, { on: ['keeper'], allowlist: [FAIL] })
  const bridge = await w.start()
  await w.reload({ on: ['keeper', 'flaky'], allowlist: [FAIL], defaultNew: true })
  assert.equal(w.rows('keeper').get('default_new'), true, 'the other change of the same save is in effect')
  assert.equal(w.state('flaky'), 'failed')
  assert.deepEqual(bridge.builtWith('flaky'), { security: { allowlist: [FAIL], dirs: [] } })
  const status = await w.status()
  assert.equal(status.config.rejected, null)
  assert.deepEqual(times(w.lines('config.loaded')).at(-1), status.config.loadedAt)
  const reason = byName(status.plugins).get('flaky')?.reason ?? ''
  assert.ok(reason.includes(FLAKY_ERROR), reason)
  assert.deepEqual(await w.notices(), [['plugin.failed', `插件 flaky 启动失败：${reason}；${RETRY_TEXT}`]])
  assert.ok(!(await w.statusText()).some((line) => line.includes('配置没有生效')))
})

test('in step 2 a plugin the kernel refuses is dropped with a notice, the rest resubmitted start, and it is not tried again', async (t) => {
  const w = world(t, { on: [] })
  const bridge = await w.start()
  await w.reload({ on: ['misshapen', 'bystander'] })
  assert.equal(w.state('bystander'), 'active')
  assert.equal(w.state('misshapen'), undefined)
  const notices = await w.notices()
  assert.equal(notices.length, 1)
  assert.match(
    notices[0]?.[1] ?? '',
    /^插件 misshapen 被内核拒绝（INVALID）：.*stup.*，没有装上；改完代码要重启桥接程序$/,
  )
  await w.reload({ on: ['misshapen', 'bystander'], includeContent: true })
  assert.equal((await w.notices()).length, 1, 'not submitted again: its code needs a restart')
  assert.equal(w.rows('bystander').get('setups'), 2)
  assert.equal(bridge.builtWith('misshapen'), undefined)
})

test('a plugin the loader refused is not loaded again by a later reload, nor noticed again', async (t) => {
  const w = world(t, { on: ['example', 'neighbor', 'misnamed'] }, PLUGINS)
  const bridge = await w.start()
  const notices = await w.notices()
  assert.deepEqual(
    notices.map(([event]) => event),
    ['loader.rejected'],
  )
  await w.reload({ on: ['example', 'neighbor', 'misnamed'], defaultNew: true })
  assert.deepEqual(await w.notices(), notices, 'its code needs a restart')
  assert.equal(w.rows('example').get('setups'), 2, 'the reload ran')
  assert.equal(bridge.builtWith('misnamed'), undefined)
})

test('in step 2 a plugin left inactive is no failure and is not retried; its notice says what it waits for', async (t) => {
  const w = world(t, { on: [] })
  const bridge = await w.start()
  await w.reload({ on: ['follower'] })
  assert.equal(w.state('follower'), 'inactive')
  assert.deepEqual(await w.notices(), [['plugin.inactive', '插件 follower 没有启动，在等：missing plugin keeper']])
  const status = await w.status()
  assert.equal(status.config.rejected, null)
  assert.equal(byName(status.plugins).get('follower')?.held, null)
  assert.deepEqual(bridge.builtWith('follower'), {})
  await w.reload({ on: ['follower', 'keeper'] })
  assert.equal(w.state('follower'), 'active', 'the kernel activates it once keeper runs')
  assert.equal(w.rows('follower').get('setups'), 1)
})

test('a save that upgrades running plugins and starts others never gives the kernel a mixed batch', async (t) => {
  const w = world(t, { on: ['keeper', 'route-b'] })
  await w.start()
  await w.reload({ on: ['keeper', 'route-b', 'bystander', 'router'], defaultNew: true, includeContent: true })
  for (const name of ['keeper', 'route-b', 'bystander', 'router']) assert.equal(w.state(name), 'active', name)
  assert.equal(w.rows('keeper').get('setups'), 2)
  assert.equal(w.rows('route-b').get('setups'), 2)
  assert.deepEqual((await w.status()).problems, [])
})

test('of the reloads queued while one runs only the last is made', async (t) => {
  const w = world(t, { on: ['keeper'] })
  const bridge = await w.start()
  w.save({ on: ['keeper', 'hanging'], dirs: [HANG], defaultNew: true })
  await until(() => w.lines('hanging.waiting').length === 1)
  w.save({ on: ['keeper', 'hanging'], dirs: [HANG], defaultNew: false })
  w.save({ on: ['keeper', 'hanging'], dirs: [HANG], defaultNew: true })
  assert.equal(w.lines('config.loaded').length, 4, 'every save was read')
  w.clock.advance(HANG_MS)
  await bridge.idle()
  assert.equal(w.state('hanging'), 'active')
  assert.equal(w.rows('keeper').get('setups'), 2, 'the middle one, which turned default_new back, was never made')
  assert.deepEqual(bridge.builtWith('keeper'), { takeover: { default_new: true } })
})

test('a file put back the way it was while a reload runs is applied after it, not dropped as an echo', async (t) => {
  const first = { on: ['keeper'] }
  const w = world(t, first)
  const bridge = await w.start()
  w.save({ on: ['keeper', 'hanging'], dirs: [HANG], defaultNew: true })
  await until(() => w.lines('hanging.waiting').length === 1)
  w.save(first)
  w.clock.advance(HANG_MS)
  await bridge.idle()
  assert.deepEqual(
    bridge.builtWith('keeper'),
    { takeover: { default_new: false } },
    'the file as put back is in effect',
  )
  assert.equal(w.rows('keeper').get('setups'), 3)
  assert.equal(w.state('hanging'), 'disabled')
  assert.equal((await w.status()).config.loadedAt, times(w.lines('config.loaded')).at(-1))
})

test('two plugins on one key of a keyed hook at the start are both disabled, with a notice; the bridge runs on', async (t) => {
  const w = world(t, { on: ['router', 'route-a', 'route-b'], includeContent: true })
  const bridge = await w.start()
  assert.equal(w.state('route-a'), 'disabled')
  assert.equal(w.state('route-b'), 'disabled')
  assert.equal(w.state('router'), 'active')
  const message =
    '插件 route-a、route-b 挂了钩子 router/route 的同一个键 home：停用了 route-a、route-b；改到它的配置或重启桥接程序后再试'
  assert.deepEqual(await w.notices(), [['plugin.key-clash', message]])
  const [line] = w.lines('plugin.key-clash')
  assert.deepEqual(line?.['detail'], {
    message,
    hook: 'router/route',
    key: 'home',
    plugins: ['route-a', 'route-b'],
    disabled: ['route-a', 'route-b'],
  })
  const plugins = byName((await w.status()).plugins)
  assert.deepEqual(plugins.get('route-a')?.held, {
    kind: 'clash',
    message: '和 route-b 挂了钩子 router/route 的同一个键 home',
  })
  assert.equal(plugins.get('route-b')?.held?.kind, 'clash')
  assert.deepEqual(w.exits.codes, [])
  assert.equal(bridge.stalled, null)
  const text = await w.statusText()
  assert.ok(
    text.includes('  route-b：disabled（因为抢键被停用：和 route-a 挂了钩子 router/route 的同一个键 home）'),
    text.join('\n'),
  )
})

test('a plugin turned on that clashes with a running one is disabled, not the running one; the configuration is in effect', async (t) => {
  const w = world(t, { on: ['router', 'route-a'], includeContent: true })
  await w.start()
  await w.reload({ on: ['router', 'route-a', 'route-b', 'keeper'], includeContent: true, defaultNew: true })
  assert.equal(w.state('route-b'), 'disabled')
  assert.equal(w.state('route-a'), 'active')
  assert.equal(w.state('keeper'), 'active')
  const status = await w.status()
  assert.equal(status.config.rejected, null)
  assert.equal(byName(status.plugins).get('route-b')?.held?.kind, 'clash')
  assert.deepEqual(
    status.problems.map((problem) => problem.event),
    ['plugin.key-clash'],
  )
})

test('when an upgrade brings a clash between two running plugins, the upgraded one is disabled and held until it changes', async (t) => {
  const w = world(t, { on: ['router', 'route-a', 'route-b', 'bystander'] })
  const bridge = await w.start()
  await w.reload({ on: ['router', 'route-a', 'route-b', 'bystander'], includeContent: true })
  assert.equal(w.state('route-b'), 'disabled', 'upgraded onto home, which route-a holds')
  assert.equal(w.state('route-a'), 'active')
  assert.equal(w.rows('bystander').get('setups'), 2, 'upgraded too, and clashing with nothing')
  assert.equal(w.state('bystander'), 'active')
  assert.deepEqual(bridge.builtWith('route-b'), { log: { include_content: true } }, 'held, its record kept')
  await w.reload({ on: ['router', 'route-a', 'route-b', 'bystander', 'keeper'], includeContent: true })
  assert.equal(w.state('route-b'), 'disabled', 'held for good while what it reads stays')
  await w.reload({ on: ['router', 'route-a', 'route-b', 'bystander', 'keeper'] })
  assert.equal(w.state('route-b'), 'active', 'back on away once it changed')
  assert.equal(byName((await w.status()).plugins).get('route-b')?.held, null)
})

test("an old object's store handle throws once a new object replaced it and once the plugin is disabled; the new one reads its data", async (t) => {
  const w = world(t, { on: ['keeper'] })
  await w.start()
  await w.reload({ on: ['keeper'], defaultNew: true })
  assert.equal(w.rows('keeper').get('previous'), false, "the new object's handle reads what the old one wrote")
  assert.equal(
    w.rows('keeper').get('disposed-1'),
    true,
    'the old dispose() wrote: the handle is off once it is disposed',
  )
  assert.throws(
    () => {
      w.clock.advance(LATE_MS)
    },
    { code: 'STALE', message: `${STALE_STORE}: keeper` },
    'the replaced object writes through its handle',
  )
  assert.equal(w.rows('keeper').has('late-1'), false)
  await w.reload({ on: [], defaultNew: true })
  assert.throws(
    () => {
      w.clock.advance(2 * LATE_MS)
    },
    { code: 'STALE', message: `${STALE_STORE}: keeper` },
    'the disabled object writes through its handle',
  )
  assert.equal(w.rows('keeper').has('late-2'), false)
})

test("a replaced object's call in flight still writes through its handle while the kernel drains it", async (t) => {
  const w = world(t, { on: ['drainer'] })
  const bridge = await w.start()
  w.save({ on: ['drainer'], defaultNew: true })
  await until(() => isDeepStrictEqual(bridge.builtWith('drainer'), { takeover: { default_new: true } }))
  w.clock.advance(DRAIN_MS)
  await bridge.idle()
  const rows = w.rows('drainer')
  assert.equal(rows.get('drained-1'), true, "the old object's call finished its write after the new one took over")
  assert.equal(rows.get('drained-2'), true)
  assert.deepEqual(w.lines('drainer.failed'), [])
  assert.deepEqual(w.lines('drainer.late-write'), [])
})

test("once the kernel has drained a replaced object, cutting its call short, the call's late write throws", async (t) => {
  const w = world(t, { on: ['drainer'] })
  await w.start()
  await w.reload({ on: ['drainer'], defaultNew: true })
  assert.equal(w.rows('drainer').has('drained-1'), false, 'idle() waited out the drain (5 s), the clock never moved')
  assert.match(String(w.lines('drainer.failed')[0]?.['error']), /aborted after 5000ms drain/, 'the kernel cut it short')
  w.clock.advance(DRAIN_MS)
  await until(() => w.lines('drainer.late-write').length === 1)
  const [line] = w.lines('drainer.late-write')
  assert.ok(String(line?.['error']).includes(STALE_STORE), String(line?.['error']))
  assert.equal(w.rows('drainer').has('drained-1'), false)
  assert.equal(w.rows('drainer').get('drained-2'), true, "the new object's call wrote")
})

test('a plugin turned on that makes an ordering cycle with a running one, named by the running one, does not stop the bridge', async (t) => {
  const w = world(t, { on: ['bystander'] })
  const bridge = await w.start()
  await w.reload({ on: ['bystander', 'looper', 'keeper'] })
  assert.deepEqual(w.exits.codes, [], 'a save never ends the bridge')
  assert.equal(w.state('looper'), undefined, 'not started')
  assert.equal(w.state('keeper'), undefined, 'nor the other plugin of its batch')
  assert.equal(w.state('bystander'), 'active', 'the running plugin is untouched')
  assert.equal(w.rows('bystander').get('setups'), 1)
  const message = `插件 keeper、looper 没有启动：内核拒绝了这一批（CYCLE），点名的 bystander 不在这一批里：ordering cycle: bystander → looper → bystander；下次改配置时再试`
  assert.deepEqual(await w.notices(), [['plugin.batch-refused', message]])
  const status = await w.status()
  assert.deepEqual(status.config.unstarted, { plugins: ['keeper', 'looper'], message })
  assert.equal(status.config.rejected, null, 'the configuration is in effect')
  assert.ok((await w.statusText()).includes(message))
  await w.reload({ on: ['bystander', 'looper', 'keeper'], includeContent: true })
  assert.equal((await w.notices()).length, 2, 'tried again at the next save')
  assert.equal(w.rows('bystander').get('setups'), 2)
  await w.reload({ on: ['bystander', 'keeper'], includeContent: true })
  assert.equal(w.state('keeper'), 'active', 'started once the cycle is gone')
  assert.equal((await w.status()).config.unstarted, null)
  assert.equal(bridge.stalled, null)
})

test('a new object that clashes with a plugin installed after its own record, named by that one, does not stop the bridge', async (t) => {
  const w = world(t, { on: ['shifty'] })
  await w.start()
  await w.reload({ on: ['shifty', 'holder'] })
  await w.reload({ on: ['holder'] })
  assert.equal(w.state('shifty'), 'disabled', 'its record stays, older than holder’s')
  await w.reload({ on: ['holder', 'shifty'], dirs: [PROVIDE] })
  assert.deepEqual(w.exits.codes, [])
  assert.equal(w.state('shifty'), 'disabled', 'not started')
  assert.equal(w.state('holder'), 'active')
  const [notice] = await w.notices()
  assert.equal(notice?.[0], 'plugin.batch-refused')
  assert.match(
    notice[1] ?? '',
    /^插件 shifty 没有启动：内核拒绝了这一批（CONFLICT），点名的 holder 不在这一批里：service shared\/thing is provided by both shifty and holder；下次改配置时再试$/,
  )
  assert.deepEqual((await w.status()).config.unstarted?.plugins, ['shifty'])
})

test('a name under plugins with no plugin directory is noticed once, as it appears', async (t) => {
  const w = world(t, { on: ['bystander'], strangers: ['kepeer'] })
  await w.start()
  const notice = ['config.unknown-plugin', 'plugins 下的 kepeer 没有对应的插件目录，已忽略']
  assert.deepEqual(await w.notices(), [notice])
  await w.reload({ on: ['bystander'], strangers: ['kepeer'], includeContent: true })
  assert.deepEqual(await w.notices(), [notice], 'not again while it stays')
  await w.reload({ on: ['bystander'] })
  await w.reload({ on: ['bystander'], strangers: ['kepeer'] })
  assert.deepEqual(await w.notices(), [notice, notice], 'again once it was gone and came back')
})

test('a fault of the host in a later reload, such as a plugin root gone unreadable, is logged and exits 1', async (t) => {
  const root = join(scratch(t, ''), 'plugins')
  mkdirSync(root)
  const w = world(t, { on: [] }, root)
  await w.start()
  rmSync(root, { recursive: true })
  writeFileSync(root, '')
  await w.reload({ on: [], defaultNew: true })
  assert.deepEqual(w.exits.codes, [1])
  const [line] = w.lines('host.fault')
  assert.equal(line?.['level'], 'error')
  assert.match(String(line['error']), /ENOTDIR/)
  assert.equal(w.exits.stderr.length, 1)
  assert.match(w.exits.stderr[0] ?? '', /^feishu-cc: host\.fault: Error: ENOTDIR/)
})

test('stopped while an upgrade is being built, the bridge ends it without saying the configuration is not in effect', async (t) => {
  const w = world(t, { on: ['hanging'] })
  const bridge = await w.start()
  w.save({ on: ['hanging'], dirs: [HANG] })
  await until(() => w.lines('hanging.waiting').length === 1)
  const exit = w.exits.next()
  await bridge.stop('SIGTERM')
  assert.equal(await exit, 0)
  assert.deepEqual(w.lines('config.rejected'), [])
  assert.deepEqual(w.lines('host.fault'), [])
})
