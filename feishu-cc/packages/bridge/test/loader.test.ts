// The loader and the `core` plugin at the host seam (brief, "在哪里测"): the bridge started through its one entry, its
// plugin root pointed at the fixture plugins in test/fixtures/plugins/, and watched through POST /admin/status, the
// log, and the plugins' rows in the state store.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { parseStatus, statusLines } from '../src/cli/cli.ts'
import { MIGRATIONS } from '../src/core/migrations.ts'
import { openStore } from '../src/core/store.ts'
import { ASYNC_REFUSED } from '../src/core/transaction.ts'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { buildPlugin, pluginDirs } from '../src/host/loader.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import { RETRY_TEXT } from '../src/host/fault.ts'
import type { AdminStatus, PluginView } from '../src/host/server.ts'
import { TIMER_MS } from './fixtures/plugins/example/index.ts'
import { SETUP_ERROR } from './fixtures/plugins/failing/index.ts'
import { SLOW_MS } from './fixtures/slow-plugins/slow/index.ts'
import {
  atEnd,
  Exits,
  FakeClock,
  FEISHU_SECTION,
  fakeEvents,
  logLines,
  polled,
  post,
  scratch,
  sleep,
  stopAtEnd,
  until,
  writeConfig,
} from './helpers.ts'

const FIXTURES = fileURLToPath(new URL('fixtures/plugins/', import.meta.url))
/** A plugin root whose one plugin's setup waits for the fake clock to reach SLOW_MS. */
const SLOW = fileURLToPath(new URL('fixtures/slow-plugins/', import.meta.url))
const START = Date.UTC(2026, 11, 9, 8, 0, 0)
const FIX = '没有装上；改完代码要重启桥接程序'
/** A configuration that does not validate: the bridge stalls on it. */
const INVALID = `takeover:\n  default_new: maybe\n${FEISHU_SECTION}`

function world(t: TestContext, config: string, overrides: Partial<BridgeOptions> = {}) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [FIXTURES],
    clock,
    tokens: { mod: undefined, admin: () => 'admin' },
    events,
    exit: exits.exit,
    ...overrides,
  }
  writeConfig(options.dirs.config, config)
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const logFile = join(options.dirs.logs, 'bridge.log')
  return {
    clock,
    exits,
    options,
    logFile,
    store: storeFile(options.dirs.state),
    start: async () => {
      const bridge = await startBridge(options)
      assert.ok(bridge instanceof Bridge)
      return bridge
    },
    status: async (): Promise<AdminStatus> => {
      const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
      assert.equal(reply.status, 200)
      const status: unknown = JSON.parse(reply.body)
      assert.ok(isStatus(status), reply.body)
      return status
    },
    statusText: async (): Promise<string[]> => {
      const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
      return statusLines(parseStatus(reply.body))
    },
    events: (event: string) => (existsSync(logFile) ? logLines(logFile).filter((line) => line['event'] === event) : []),
    files: runFiles(options.dirs.state),
  }
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'problems'].every((key) => key in value)
}

/** Every fixture on; the ones a test does not look at turned off by `plugins.<name>: false`. */
function configWith(off: readonly string[] = []): string {
  const plugins = off.map((name) => `  ${name}: false\n`).join('')
  return `takeover:\n  default_new: false\n${off.length === 0 ? '' : `plugins:\n${plugins}`}${FEISHU_SECTION}`
}

/** The fixtures a test about the good plugins turns off, so that their notices stay out of the way. */
/** The fixtures that cannot be loaded, or whose factory gives no plugin object. */
const UNBUILT = ['bad-sections', 'broken-factory', 'core', 'nameless', 'no-factory', 'throwing-module', 'unloadable']

const BAD = ['failing', 'dependent', 'misnamed', 'malformed', 'unbound', ...UNBUILT]

/** The rows of `plugin` in the state store, by key, values parsed; read through a connection of the test's own. */
/** The takeover table: session, enabled and source of each row. */
function takeoverRows(store: string): unknown[] {
  const db = new DatabaseSync(store, { readOnly: true })
  try {
    return db
      .prepare('SELECT session_id, enabled, source FROM takeover ORDER BY session_id')
      .all()
      .map((row) => [row['session_id'], row['enabled'], row['source']])
  } finally {
    db.close()
  }
}

function rows(store: string, plugin: string): Map<string, unknown> {
  const db = new DatabaseSync(store, { readOnly: true })
  try {
    const found = db.prepare('SELECT key, value FROM plugin_kv WHERE plugin = ?').all(plugin)
    return new Map(found.map((row) => [String(row['key']), parsed(String(row['value']))]))
  } finally {
    db.close()
  }
}

function parsed(text: string): unknown {
  return JSON.parse(text)
}

/** Writes `text` as config.yaml, has the poll find it (helpers.ts, polled), then lets the debounce run out. */
function saved(w: ReturnType<typeof world>, text: string): void {
  writeConfig(w.options.dirs.config, text)
  polled(w.clock, w.logFile)
  w.clock.advance(DEBOUNCE_MS)
}

/** The plugins of a status, by name. */
function byName(plugins: readonly PluginView[]): Map<string, PluginView> {
  return new Map(plugins.map((plugin) => [plugin.name, plugin]))
}

function file(plugin: string): string {
  return join(FIXTURES, plugin, 'index.ts')
}

function view(name: string, state: string, reason: string | null = null): PluginView {
  return { name, version: name === 'core' ? manifest.version : '1.0.0', state, reason, held: null, report: null }
}

test('the bridge installs core first, not from the plugin root; explain() and the status list it', async (t) => {
  const w = world(t, configWith(BAD))
  const bridge = await w.start()
  const [first] = bridge.kernel?.explain().plugins ?? []
  assert.ok(first, 'the kernel has plugins')
  assert.deepEqual(
    [first.name, first.state, first.provides],
    [
      'core',
      'active',
      [
        'core/transaction',
        'core/sessions',
        'core/bindings',
        'core/takeover',
        'core/inbound',
        'core/delivery',
        'core/spawn',
        'core/sync',
        'core/questions',
        'core/cards',
        'core/config',
      ],
    ],
  )
  const status = await w.status()
  assert.deepEqual(status.plugins[0], view('core', 'active'))
  assert.deepEqual(
    status.plugins.map((plugin) => plugin.name).toSorted(),
    ['core', 'example', 'neighbor', 'transacting'],
    'the core directory under the plugin root is not what was installed: it is off here',
  )
  assert.equal(bridge.builtWith('core'), undefined, 'core is not built from the configuration')
  assert.deepEqual(status.problems, [])
})

test('the example plugin is loaded and activated at start, and the status shows it running', async (t) => {
  const w = world(t, configWith(BAD))
  await w.start()
  const status = await w.status()
  assert.deepEqual(byName(status.plugins).get('example'), view('example', 'active'))
  const text = await w.statusText()
  assert.ok(text.includes('插件：'), text.join('\n'))
  assert.ok(text.includes('  example：active'), text.join('\n'))
  assert.ok(text.includes('  core：active'), text.join('\n'))
})

test("the factory gets its declared sections by name, its own store, a log with its name, and the bridge's clock", async (t) => {
  const off = BAD.map((name) => `  ${name}: false\n`).join('')
  const w = world(t, `takeover:\n  default_new: true\nlog:\n  include_content: true\nplugins:\n${off}${FEISHU_SECTION}`)
  const bridge = await w.start()
  const example = rows(w.store, 'example')
  assert.deepEqual(example.get('sections'), ['takeover'], 'only the section it declared, keyed by its name')
  assert.equal(example.get('default_new'), true, 'the section as validated')
  assert.equal(
    example.get('neighbor-key-seen'),
    false,
    "neighbor's key is not in example's store, though neighbor ran first",
  )
  assert.equal(example.get('shared'), 'example')
  const neighbor = rows(w.store, 'neighbor')
  assert.equal(neighbor.get('shared'), 'neighbor', "the same key in neighbor's store is neighbor's")
  assert.equal(neighbor.get('only-neighbor'), true)
  const [started, ...more] = w.events('example.started')
  assert.ok(started, 'the example logged its start')
  assert.equal(more.length, 0)
  assert.equal(started['plugin'], 'example', "the log line carries the plugin's name")
  assert.deepEqual(started['detail'], { now: START })
  assert.equal(example.get('timer'), undefined)
  w.clock.advance(TIMER_MS)
  assert.equal(rows(w.store, 'example').get('timer'), START + TIMER_MS, 'its timer runs on the fake clock')
  assert.deepEqual(bridge.builtWith('example'), { takeover: { default_new: true } }, 'what it was built from')
  assert.deepEqual(bridge.builtWith('neighbor'), {})
})

test('a plugin reaches the core through ctx.use: store and core table writes commit together, a throw rolls them back, a Promise is refused; a claim meets the allowlist in effect', async (t) => {
  const w = world(t, `security:\n  allowlist: [ou_fixture]\n${configWith(BAD)}`)
  await w.start()
  const written = rows(w.store, 'transacting')
  assert.equal(written.get('committed-a'), 1)
  assert.equal(written.get('committed-b'), 2)
  assert.equal(written.get('returned'), 'returned at once', 'the value came back synchronously')
  assert.equal(written.has('thrown-away'), false, 'rolled back')
  assert.deepEqual(written.get('thrown'), { name: 'KernelError', code: 'HANDLER', cause: 'thrown on purpose' })
  assert.equal(written.has('async-before-await'), false, 'what the async fn wrote before its await is rolled back')
  assert.deepEqual(written.get('refused'), { name: 'KernelError', code: 'HANDLER', cause: ASYNC_REFUSED })
  const switched = takeoverRows(w.store)
  assert.deepEqual(
    switched,
    [['committed-session', 1, 'transacting']],
    'the core table write went with each transaction',
  )
})

test('a plugin turned off by plugins.<name>: false is not installed at start', async (t) => {
  const w = world(t, configWith([...BAD, 'example']))
  const bridge = await w.start()
  const status = await w.status()
  assert.equal(byName(status.plugins).has('example'), false)
  assert.deepEqual(byName(status.plugins).get('neighbor'), view('neighbor', 'active'))
  assert.equal(bridge.builtWith('example'), undefined)
  assert.equal(rows(w.store, 'example').size, 0, 'its setup never ran')
  assert.equal(w.events('example.started').length, 0)
  assert.equal(
    bridge.kernel?.explain().plugins.some((plugin) => plugin.name === 'example'),
    false,
  )
})

test('a plugin named otherwise than its directory is not installed; the others start; status and log say why', async (t) => {
  const w = world(t, configWith(BAD.filter((name) => name !== 'misnamed')))
  const bridge = await w.start()
  const status = await w.status()
  const plugins = byName(status.plugins)
  assert.equal(plugins.has('misnamed'), false)
  assert.equal(plugins.has('other-name'), false)
  assert.deepEqual(plugins.get('example'), view('example', 'active'))
  const message = `插件目录 misnamed 里的插件名是 other-name，和目录名不一致，${FIX}`
  assert.deepEqual(status.problems, [{ time: new Date(START).toISOString(), event: 'loader.rejected', message }])
  const [line] = w.events('loader.rejected')
  assert.equal(line?.['level'], 'warn')
  assert.deepEqual(line['detail'], { message, plugin: 'misnamed', file: join(FIXTURES, 'misnamed', 'index.ts') })
  assert.equal(bridge.builtWith('misnamed'), undefined)
})

test('a setup that throws leaves its plugin failed with a notice; those not depending on it run, its dependent waits', async (t) => {
  const w = world(t, configWith(BAD.filter((name) => name !== 'failing' && name !== 'dependent')))
  const bridge = await w.start()
  const plugins = byName((await w.status()).plugins)
  const failed = plugins.get('failing')
  assert.equal(failed?.state, 'failed')
  assert.ok(failed.reason?.includes(SETUP_ERROR), failed.reason ?? 'no reason')
  assert.deepEqual(plugins.get('dependent'), view('dependent', 'inactive', 'plugin failing is failed'))
  for (const name of ['core', 'example', 'neighbor', 'transacting'])
    assert.equal(plugins.get(name)?.state, 'active', name)
  const notices = (await w.status()).problems.map((problem) => [problem.event, problem.message])
  assert.deepEqual(notices, [
    ['plugin.failed', `插件 failing 启动失败：${failed.reason ?? ''}；${RETRY_TEXT}`],
    ['plugin.inactive', '插件 dependent 没有启动，在等：plugin failing is failed'],
  ])
  assert.deepEqual(bridge.builtWith('failing'), {}, 'installed, so its configuration is recorded')
  const text = await w.statusText()
  const held = '被故障边界暂停，等重试：启动失败'
  assert.ok(text.includes(`  failing：failed（${failed.reason ?? ''}；${held}）`), text.join('\n'))
})

test('a plugin of the wrong shape makes use() refuse with INVALID: it is dropped with a notice, the rest resubmitted run', async (t) => {
  const w = world(t, configWith(BAD.filter((name) => name !== 'malformed')))
  const bridge = await w.start()
  const status = await w.status()
  const plugins = byName(status.plugins)
  assert.equal(plugins.has('malformed'), false)
  for (const name of ['core', 'example', 'neighbor', 'transacting'])
    assert.equal(plugins.get(name)?.state, 'active', name)
  assert.equal(status.problems.length, 1)
  const [problem] = status.problems
  assert.equal(problem?.event, 'plugin.refused')
  assert.match(problem.message, /^插件 malformed 被内核拒绝（INVALID）：.*comand.*，没有装上；改完代码要重启桥接程序$/)
  assert.equal(bridge.builtWith('malformed'), undefined)
  assert.ok(bridge.builtWith('example'), 'the resubmitted ones are recorded')
})

test('a plugin that cannot be loaded or built is not installed, each with a notice saying why', async (t) => {
  const w = world(t, configWith(BAD.filter((name) => !UNBUILT.includes(name))))
  const bridge = await w.start()
  const status = await w.status()
  assert.deepEqual(
    status.plugins.filter((plugin) => plugin.name === 'core'),
    [view('core', 'active')],
  )
  assert.equal(bridge.kernel?.explain().plugins.find((plugin) => plugin.name === 'core')?.version, manifest.version)
  assert.deepEqual(
    status.problems.map((problem) => problem.message),
    [
      `${file('bad-sections')} 的 plugin.sections 应是配置段名的列表（security、takeover、plugins、log、claude、display、reminder、new_session、power、feishu），${FIX}`,
      `插件 broken-factory 的工厂出错：the factory fails on purpose，${FIX}`,
      `插件目录 core 和宿主自己的能力插件同名，${FIX}`,
      `插件目录 nameless 的工厂没有返回带名字和版本的插件对象，${FIX}`,
      `${file('no-factory')} 的 plugin.factory 应是函数，${FIX}`,
      `加载 ${file('throwing-module')} 出错：the module fails on purpose，${FIX}`,
      `${file('unloadable')} 没有导出 plugin，${FIX}`,
    ],
  )
  for (const name of UNBUILT) assert.equal(bridge.builtWith(name), undefined, name)
})

test('every fixture on: each good plugin runs, and each bad one has its own notice', async (t) => {
  const w = world(t, configWith())
  await w.start()
  const status = await w.status()
  assert.deepEqual(
    status.plugins.map((plugin) => [plugin.name, plugin.state]).toSorted(([a = ''], [b = '']) => a.localeCompare(b)),
    [
      ['core', 'active'],
      ['dependent', 'inactive'],
      ['example', 'active'],
      ['failing', 'failed'],
      ['neighbor', 'active'],
      ['transacting', 'active'],
      ['unbound', 'failed'],
    ],
  )
  assert.deepEqual(
    status.problems.map((problem) => problem.event),
    [
      ...Array.from({ length: 8 }, () => 'loader.rejected'),
      'plugin.refused',
      'plugin.failed',
      'plugin.inactive',
      'plugin.failed',
    ],
  )
})

test('a binding that lacks a method, refused as the plugin activates, leaves that plugin failed and the bridge running', async (t) => {
  const w = world(t, configWith(BAD.filter((name) => name !== 'unbound')))
  await w.start()
  const status = await w.status()
  const unbound = byName(status.plugins).get('unbound')
  assert.equal(unbound?.state, 'failed')
  assert.match(unbound.reason ?? '', /without method\(s\) run/)
  assert.deepEqual(
    status.problems.map((problem) => [problem.event, problem.message]),
    [['plugin.failed', `插件 unbound 启动失败：${unbound.reason ?? ''}；${RETRY_TEXT}`]],
  )
  assert.equal(byName(status.plugins).get('example')?.state, 'active')
  assert.deepEqual(w.exits.codes, [])
})

test('the admin token and the socket wait until the plugins are installed', async (t) => {
  const w = world(t, configWith(), { pluginRoots: [SLOW] })
  const starting = w.start()
  atEnd(t, async () => {
    w.clock.advance(SLOW_MS)
    await starting
  })
  await until(() => w.events('slow.waiting').length === 1)
  await sleep(20)
  assert.equal(existsSync(w.files.token), false, 'no admin token while a setup runs')
  assert.equal(existsSync(w.files.socket), false, 'no socket while a setup runs')
  assert.equal(w.events('bridge.started').length, 0)
  w.clock.advance(SLOW_MS)
  await starting
  assert.ok(existsSync(w.files.token))
  assert.deepEqual(byName((await w.status()).plugins).get('slow'), view('slow', 'active'))
  assert.equal(rows(w.store, 'slow').get('ready'), START + SLOW_MS)
})

test('the core recovers before the socket opens: a message left received is routed, a limit passed while down ends, registrations are cleared', async (t) => {
  const w = world(t, configWith(BAD))
  mkdirSync(w.options.dirs.state, { recursive: true })
  const opening = openStore(w.store, MIGRATIONS, START)
  assert.equal(opening.kind, 'open')
  const before = START - 3 * 60 * 1000
  opening.db.exec(`
    INSERT INTO sessions (session_id, agent, config_dir, cwd, transcript_path, kind, liveness, state, waiting_for,
      prompt_id, capabilities, last_seen)
      VALUES ('s1', 'a', 'd', 'c', 't', 'terminal', 'detached', 'waiting', 'question', 'p1', '[]', 0);
    INSERT INTO bindings (session_id, chat_id, root_message_id, thread_id) VALUES ('s1', 'oc', 'om_root', 'omt_s1');
    INSERT INTO inbound (key, kind, thread_id, path, state, attempt, create_time, text)
      VALUES ('om_off', 'prompt', 'omt_s1', 'catchup', 'received', 1, 0, 'hello');
    INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text, waiting_since, waiting_for)
      VALUES ('om_wait', 'prompt', 's1', 'live', 'queued', 1, 0, 'hello', ${String(before)}, 'resume')`)
  opening.db.close()
  await w.start()
  const db = new DatabaseSync(w.store, { readOnly: true })
  try {
    const state = (key: string) => db.prepare('SELECT state FROM inbound WHERE key = ?').get(key)?.['state']
    assert.deepEqual([state('om_off'), state('om_wait')], ['discarded', 'failed'])
    const session = db.prepare('SELECT liveness, state, waiting_for, prompt_id FROM sessions').get()
    assert.deepEqual({ ...session }, { liveness: 'detached', state: null, waiting_for: null, prompt_id: null })
  } finally {
    db.close()
  }
})

test('a bridge resumed from a configuration stall says so once its plugins are installed, not before', async (t) => {
  const w = world(t, INVALID, { pluginRoots: [SLOW] })
  const bridge = await w.start()
  saved(w, configWith())
  await until(() => w.events('slow.waiting').length === 1)
  await sleep(20)
  assert.equal(w.events('bridge.resumed').length, 0, 'the plugins are still being installed')
  w.clock.advance(SLOW_MS)
  await bridge.installed()
  assert.equal(w.events('bridge.resumed').length, 1)
})

test('stopped while a plugin is still being installed, the bridge ends it and exits 0, reporting no failure', async (t) => {
  const w = world(t, INVALID, { pluginRoots: [SLOW] })
  const bridge = await w.start()
  saved(w, configWith())
  await until(() => w.events('slow.waiting').length === 1)
  const exit = w.exits.next()
  await bridge.stop('SIGTERM')
  assert.equal(await exit, 0)
  assert.equal(bridge.store?.isOpen, false, 'the store was closed after the install ended')
  assert.equal(rows(w.store, 'slow').size, 0, 'the setup never finished')
  assert.deepEqual(
    logLines(w.logFile)
      .filter((line) => line['level'] === 'warn' || line['level'] === 'error')
      .map((line) => line['event']),
    ['config.invalid', 'bridge.stalled'],
    'nothing past the stall it started in: no plugin.failed, no kernel.error, no host.fault',
  )
})

test('stopped while a plugin is still being installed, the bridge does not recover: a message left received, or waiting past its limit, stays so for the next start', async (t) => {
  const w = world(t, INVALID, { pluginRoots: [SLOW] })
  mkdirSync(w.options.dirs.state, { recursive: true })
  const opening = openStore(w.store, MIGRATIONS, START)
  assert.equal(opening.kind, 'open')
  opening.db.exec(`
    INSERT INTO inbound (key, kind, thread_id, path, state, attempt, create_time, text)
      VALUES ('om_left', 'prompt', NULL, 'live', 'received', 1, 0, 'hello');
    INSERT INTO inbound (key, kind, path, state, attempt, create_time, text, waiting_since, waiting_for)
      VALUES ('om_wait', 'prompt', 'live', 'awaiting_pick', 1, 0, 'hello', 0, 'pick')`)
  opening.db.close()
  const bridge = await w.start()
  saved(w, configWith())
  await until(() => w.events('slow.waiting').length === 1)
  const exit = w.exits.next()
  await bridge.stop('SIGTERM')
  assert.equal(await exit, 0)
  const db = new DatabaseSync(w.store, { readOnly: true })
  try {
    const state = (key: string) => db.prepare('SELECT state FROM inbound WHERE key = ?').get(key)?.['state']
    assert.deepEqual([state('om_left'), state('om_wait')], ['received', 'awaiting_pick'])
  } finally {
    db.close()
  }
})

test('a stalled bridge calls no factory and installs nothing from the plugin root; put right, the start goes on', async (t) => {
  const w = world(t, INVALID)
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'config-invalid')
  assert.deepEqual((await w.status()).plugins, [])
  assert.equal(w.events('example.started').length, 0, 'no setup ran')
  assert.equal(rows(w.store, 'example').size, 0, 'nothing was written: the store is open, the plugins are not')
  saved(w, configWith(BAD))
  await bridge.installed()
  assert.equal(bridge.stalled, null)
  assert.equal(byName((await w.status()).plugins).get('example')?.state, 'active')
  assert.equal(w.events('bridge.resumed').length, 1, 'logged once the plugins are installed')
})

test('a bridge stalled by its state store calls no factory either', async (t) => {
  const w = world(t, configWith(BAD))
  mkdirSync(w.options.dirs.state, { recursive: true })
  const db = new DatabaseSync(w.store)
  db.exec(`PRAGMA user_version = ${String(MIGRATIONS.length + 1000)}`)
  db.close()
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'store-newer')
  assert.deepEqual((await w.status()).plugins, [])
  assert.equal(w.events('example.started').length, 0)
  assert.equal(bridge.builtWith('example'), undefined)
})

test('a store the core cannot recover from at the start is a fault of the host: the bridge logs it and exits 1', async (t) => {
  const w = world(t, configWith(BAD))
  mkdirSync(w.options.dirs.state, { recursive: true })
  const opening = openStore(w.store, MIGRATIONS, START)
  assert.equal(opening.kind, 'open')
  opening.db.exec('DROP TABLE sessions')
  opening.db.close()
  await w.start()
  assert.deepEqual(w.exits.codes, [1])
  const [line] = w.events('host.fault')
  assert.equal(line?.['level'], 'error')
  assert.match(String(line['error']), /no such table: sessions/)
})

test('a plugin root that cannot be read is a fault of the host: the bridge logs it and exits 1', async (t) => {
  const dir = scratch(t, '')
  const file = join(dir, 'not-a-directory')
  writeFileSync(file, '')
  const w = world(t, configWith(), { pluginRoots: [file] })
  await w.start()
  assert.deepEqual(w.exits.codes, [1])
  const [line] = w.events('host.fault')
  assert.equal(line?.['level'], 'error')
  assert.match(String(line['error']), /ENOTDIR/)
})

test('the plugins of a root are its directories that hold an index.ts, a link to one included; a file there is none', (t) => {
  const dir = scratch(t, '')
  const root = join(dir, 'plugins')
  mkdirSync(join(root, 'with-index'), { recursive: true })
  writeFileSync(join(root, 'with-index', 'index.ts'), '')
  mkdirSync(join(root, 'without-index'))
  writeFileSync(join(root, 'notes.ts'), '')
  mkdirSync(join(dir, 'elsewhere', 'linked'), { recursive: true })
  writeFileSync(join(dir, 'elsewhere', 'linked', 'index.ts'), '')
  symlinkSync(join(dir, 'elsewhere', 'linked'), join(root, 'linked'))
  assert.deepEqual(pluginDirs([root]), {
    dirs: [
      { name: 'linked', dir: join(root, 'linked') },
      { name: 'with-index', dir: join(root, 'with-index') },
    ],
    shadowed: [],
  })
})

test('the plugins of several roots: each name once, from the first root that has it, by the order of the roots; a later directory of a name is shadowed', (t) => {
  const dir = scratch(t, '')
  /** Makes the root `root` with a plugin directory, an index.ts in it, for each of `names`. */
  const made = (root: string, ...names: string[]): string => {
    for (const name of names) {
      mkdirSync(join(dir, root, name), { recursive: true })
      writeFileSync(join(dir, root, name, 'index.ts'), '')
    }
    return join(dir, root)
  }
  const one = made('one', 'y', 'x')
  const two = made('two', 'z', 'y', 'w')
  const three = made('three', 'y')
  assert.deepEqual(pluginDirs([one, join(dir, 'missing'), two, three]), {
    dirs: [
      { name: 'x', dir: join(one, 'x') },
      { name: 'y', dir: join(one, 'y') },
      { name: 'w', dir: join(two, 'w') },
      { name: 'z', dir: join(two, 'z') },
    ],
    shadowed: [
      { name: 'y', used: join(one, 'y'), ignored: join(two, 'y') },
      { name: 'y', used: join(one, 'y'), ignored: join(three, 'y') },
    ],
  })
})

test('a factory that gives no object, or a name or a version that is not a string, gives the loader’s reason', () => {
  const loaded = (made: unknown) => ({ name: 'p', file: '/plugins/p/index.ts', sections: [], factory: () => made })
  // These factories read nothing of their input.
  const input = {} as never
  for (const made of [undefined, null, 'p', { name: 'p', version: 1 }, { name: 1, version: '1' }, { version: '1' }])
    assert.equal(
      buildPlugin(loaded(made), input),
      '插件目录 p 的工厂没有返回带名字和版本的插件对象',
      JSON.stringify(made),
    )
})
