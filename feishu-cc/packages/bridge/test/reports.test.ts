// The report port and the cache directory at the host seam (brief, "在哪里测"; spec §5.2 "工厂收到的东西"): the bridge
// started through its one entry, its plugin root pointed at test/fixtures/report-plugins/, its cache root at a directory
// of the test's that is never made. A fixture reports when the test tells it to (teller, through the ports kept in
// test/fixtures/reports.ts), from its setup and its dispose() (herald), from a timer of its own, or from a setup that
// then fails (starter); stalling holds an upgrade open and fails it when told. The bridge is driven by saving
// config.yaml, by the fake source of process events for a fault (test/fault.test.ts), and by the fake clock; what it
// keeps is read from POST /admin/status and from `feishu-cc status`'s lines.

import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parseStatus, statusLines } from '../src/cli/cli.ts'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { RETRY_MS } from '../src/host/fault.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import { REPORT_SHAPE } from '../src/host/reports.ts'
import type { AdminStatus, PluginView } from '../src/host/server.ts'
import { ALWAYS } from './fixtures/report-plugins/starter/index.ts'
import { REFUSE, STALL, STALL_MS } from './fixtures/report-plugins/stalling/index.ts'
import { LATE_MS, TELLER_BREAKS } from './fixtures/report-plugins/teller/index.ts'
import { breakers } from './fixtures/faults.ts'
import { tellers } from './fixtures/reports.ts'
import { APP_ID, Exits, FakeClock, fakeEvents, logLines, polled, post, scratch, stopAtEnd, until } from './helpers.ts'

const ROOT = fileURLToPath(new URL('fixtures/report-plugins/', import.meta.url))
const ALL = ['herald', 'rival', 'stalling', 'starter', 'teller']

/** What a test sets in config.yaml; the rest is as the defaults. */
interface Settings {
  /** The plugins on; the others of the plugin root are turned off. */
  readonly on: readonly string[]
  readonly defaultNew?: boolean
  readonly allowlist?: readonly string[]
  readonly dirs?: readonly string[]
}

function yaml(settings: Settings): string {
  const off = ALL.filter((name) => !settings.on.includes(name))
  return [
    'takeover:',
    `  default_new: ${String(settings.defaultNew ?? false)}`,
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

function world(t: TestContext, settings: Settings) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const cacheRoot = join(dir, 'cache')
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: cacheRoot },
    pluginRoots: [ROOT],
    clock,
    tokens: { mod: undefined, admin: () => 'admin' },
    events,
    exit: exits.exit,
  }
  const configFile = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(configFile, yaml(settings))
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
  const plugin = async (name: string): Promise<PluginView> => {
    const found = (await status()).plugins.find((p) => p.name === name)
    assert.ok(found, `${name} is listed`)
    return found
  }
  /** Writes `next`, has the poll find it (helpers.ts, polled), and lets the debounce run out, which queues the reload. */
  const save = (next: Settings): void => {
    writeFileSync(configFile, yaml(next))
    polled(clock, logFile)
    clock.advance(DEBOUNCE_MS)
  }
  return {
    clock,
    cacheRoot,
    status,
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      await made.idle()
      return made
    },
    save,
    /** Saves `next` and waits until the reload it queued has run. */
    reload: async (next: Settings): Promise<void> => {
      save(next)
      await started().idle()
    },
    /** Moves the clock `ms` on and waits until what that queued has run. */
    walk: async (ms: number): Promise<void> => {
      clock.advance(ms)
      await started().idle()
    },
    /** What `name` reported last, as the status summary lists it. */
    report: async (name: string): Promise<PluginView['report']> => (await plugin(name)).report,
    /** The state and the hold of `name`, as the status summary lists them. */
    standing: async (name: string): Promise<[string, string | undefined]> => {
      const found = await plugin(name)
      return [found.state, found.held?.kind]
    },
    /** The lines `feishu-cc status` prints for this bridge. */
    statusText: async (): Promise<string[]> => {
      const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
      return statusLines(parseStatus(reply.body))
    },
    /** The rows of `name` in the state store, by key, values parsed; through a connection of the test's own. */
    rows: (name: string): Map<string, unknown> => {
      const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
      try {
        const found = db.prepare('SELECT key, value FROM plugin_kv WHERE plugin = ?').all(name)
        return new Map(found.map((row) => [String(row['key']), parsedJson(String(row['value']))]))
      } finally {
        db.close()
      }
    },
    /** Makes teller throw now, and hands what it threw to the bridge as an uncaught exception. */
    fault: async (): Promise<void> => {
      const make = breakers.get('teller')
      assert.ok(make, 'teller is set up')
      make(0)
      let thrown: unknown
      try {
        clock.advance(0)
      } catch (error) {
        thrown = error
      }
      assert.ok(thrown instanceof Error && thrown.message === TELLER_BREAKS, String(thrown))
      events.emit('uncaughtException', thrown)
      await started().idle()
    },
    /** The log lines of `event`. */
    lines: (event: string) => logLines(logFile).filter((line) => line['event'] === event),
  }
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'problems'].every((key) => key in value)
}

function parsedJson(text: string): unknown {
  return JSON.parse(text)
}

/** Has the `n`-th object of teller report `message`, through the port it got. */
function tell(n: number, message: string): void {
  const port = tellers.get(n)
  assert.ok(port, `teller's object ${String(n)} was set up`)
  port({ message })
}

/** The lines `feishu-cc status` prints under its heading `插件：`, up to the next heading. */
function pluginPart(lines: readonly string[]): string[] {
  const from = lines.indexOf('插件：')
  assert.ok(from >= 0, lines.join('\n'))
  const part = lines.slice(from + 1)
  const end = part.findIndex((line) => !line.startsWith('  '))
  return end < 0 ? part : part.slice(0, end)
}

test('the factory gets a report port bound to its plugin: the status keeps the latest report of each, and feishu-cc status prints it under the plugin', async (t) => {
  const w = world(t, { on: ['herald', 'teller'] })
  await w.start()
  assert.deepEqual(await w.report('teller'), null, 'nothing reported yet')
  assert.deepEqual(await w.report('herald'), { message: 'setup 1', n: 1 }, 'its setup reported, with a fact beside it')
  assert.deepEqual(await w.report('core'), null)
  const port = tellers.get(1)
  assert.ok(port)
  port({ message: 'one', up: true, at: 3, why: null, list: ['a'] })
  assert.deepEqual(await w.report('teller'), { message: 'one', up: true, at: 3, why: null, list: ['a'] })
  tell(1, 'two')
  assert.deepEqual(await w.report('teller'), { message: 'two' }, 'only the latest, as it was reported')
  assert.deepEqual(await w.report('herald'), { message: 'setup 1', n: 1 }, "teller's reports leave herald's alone")
  assert.deepEqual(pluginPart(await w.statusText()), [
    '  core：active',
    '  herald：active',
    '    setup 1',
    '  teller：active',
    '    two',
  ])
})

test('a report is kept as the JSON it was at the call; a detail of another shape throws a TypeError and changes nothing', async (t) => {
  const w = world(t, { on: ['teller'] })
  await w.start()
  const detail = { message: 'as it was', at: 1 }
  const port = tellers.get(1)
  assert.ok(port)
  port(detail)
  detail.message = 'changed after'
  detail.at = 2
  assert.deepEqual(await w.report('teller'), { message: 'as it was', at: 1 })
  const loose = port as (detail: unknown) => void
  for (const wrong of [undefined, null, 'text', 3, [], ['message'], {}, { message: 3 }, { message: null }]) {
    assert.throws(
      () => {
        loose(wrong)
      },
      { name: 'TypeError', message: REPORT_SHAPE },
      JSON.stringify(wrong),
    )
  }
  const cycle: Record<string, unknown> = { message: 'cycle' }
  cycle['self'] = cycle
  assert.throws(() => {
    loose(cycle)
  }, TypeError)
  assert.throws(() => {
    loose({ message: 'big', n: 1n })
  }, TypeError)
  assert.throws(
    () => {
      loose({ message: 'odd', toJSON: () => 'not an object' })
    },
    { name: 'TypeError', message: REPORT_SHAPE },
  )
  assert.deepEqual(await w.report('teller'), { message: 'as it was', at: 1 }, 'none of them was kept')
})

test("turned off by the configuration, a plugin's report is gone; its dispose() and its timer report into nothing; turned on again, it has none until it reports", async (t) => {
  const w = world(t, { on: ['teller'] })
  await w.start()
  tell(1, 'one')
  await w.reload({ on: [] })
  assert.deepEqual(await w.standing('teller'), ['disabled', undefined])
  assert.equal(await w.report('teller'), null, 'neither what it said before nor `dispose 1`')
  assert.deepEqual(pluginPart(await w.statusText()), ['  core：active', '  teller：disabled'])
  assert.equal(w.clock.pending(LATE_MS), 1, 'its timer waits')
  await w.walk(LATE_MS)
  assert.equal(w.clock.pending(LATE_MS), 0, 'its timer ran')
  tell(1, 'after it stopped')
  assert.equal(await w.report('teller'), null, '`late 1` and a later report of the stopped object are not kept')
  await w.reload({ on: ['teller'] })
  assert.equal(await w.report('teller'), null, 'its new object has reported nothing')
  tell(2, 'two')
  assert.deepEqual(await w.report('teller'), { message: 'two' })
  tell(1, 'old')
  assert.deepEqual(await w.report('teller'), { message: 'two' }, 'the old object reports into nothing')
})

test("paused by the fault boundary, a plugin's report is gone; enabled again a minute later, it has none until it reports; stopped for good, gone again", async (t) => {
  const w = world(t, { on: ['teller'] })
  await w.start()
  tell(1, 'one')
  await w.fault()
  assert.deepEqual(await w.standing('teller'), ['disabled', 'paused'])
  assert.equal(await w.report('teller'), null)
  tell(1, 'while paused')
  assert.equal(await w.report('teller'), null, 'not kept while it is paused')
  await w.walk(RETRY_MS)
  assert.deepEqual(await w.standing('teller'), ['active', undefined])
  assert.equal(await w.report('teller'), null, 'running again, it has reported nothing since')
  tell(1, 'back')
  assert.deepEqual(await w.report('teller'), { message: 'back' }, "the same object's port works again")
  await w.fault()
  assert.deepEqual(await w.standing('teller'), ['disabled', 'stopped'])
  assert.equal(await w.report('teller'), null)
})

test('a plugin whose setup reports and then fails has no report while it waits for its retry; started by the retry, its report shows', async (t) => {
  const w = world(t, { on: ['starter'] })
  await w.start()
  assert.deepEqual(await w.standing('starter'), ['failed', 'paused'])
  assert.equal(await w.report('starter'), null, 'not `setup 1`, which its failed setup reported')
  await w.walk(RETRY_MS)
  assert.deepEqual(await w.standing('starter'), ['active', undefined])
  assert.deepEqual(await w.report('starter'), { message: 'setup 2' })
})

test('a plugin whose setup fails again on its retry has no report', async (t) => {
  const w = world(t, { on: ['starter'], allowlist: [ALWAYS] })
  await w.start()
  assert.equal(await w.report('starter'), null)
  await w.walk(RETRY_MS)
  assert.deepEqual(await w.standing('starter'), ['failed', undefined])
  assert.equal(w.rows('starter').get('setups'), 2, 'the retry ran its setup, which reported `setup 2`')
  assert.equal(await w.report('starter'), null)
})

test('disabled for a key another plugin taps, a plugin has no report; brought back by a change of what it reads, its new object reports', async (t) => {
  const w = world(t, { on: ['herald', 'rival'] })
  await w.start()
  assert.deepEqual(await w.standing('herald'), ['disabled', 'clash'])
  assert.equal(w.rows('herald').get('setups'), 1, 'its setup ran, and reported `setup 1`')
  assert.equal(await w.report('herald'), null)
  await w.reload({ on: ['herald'], defaultNew: true })
  assert.deepEqual(await w.standing('herald'), ['active', undefined])
  assert.deepEqual(await w.report('herald'), { message: 'setup 2', n: 2 })
})

test("an upgrade taken: the new object's report from its setup stands, not the one the old object made in its dispose()", async (t) => {
  const w = world(t, { on: ['herald'] })
  await w.start()
  assert.deepEqual(await w.report('herald'), { message: 'setup 1', n: 1 })
  await w.reload({ on: ['herald'], defaultNew: true })
  assert.equal(w.rows('herald').get('setups'), 2, 'upgraded')
  assert.equal(w.rows('herald').get('disposed-1'), true, 'the old object was disposed, reporting `dispose 1`')
  assert.deepEqual(await w.report('herald'), { message: 'setup 2', n: 2 })
})

test("an upgrade taken: until the new object reports, the old one's report stands; the old one reports no more, from its dispose() or its timer", async (t) => {
  const w = world(t, { on: ['teller'] })
  await w.start()
  tell(1, 'one')
  await w.reload({ on: ['teller'], defaultNew: true })
  assert.equal(w.rows('teller').get('setups'), 2, 'upgraded')
  assert.deepEqual(await w.report('teller'), { message: 'one' }, 'not `dispose 1`')
  tell(1, 'old')
  assert.deepEqual(await w.report('teller'), { message: 'one' })
  tell(2, 'two')
  assert.deepEqual(await w.report('teller'), { message: 'two' })
  await w.walk(LATE_MS)
  assert.equal(w.clock.pending(LATE_MS), 0, "the old object's timer ran")
  assert.deepEqual(await w.report('teller'), { message: 'two' }, 'not `late 1`')
})

test('an upgrade the kernel refuses: the plugin keeps the report of the object it kept, not what the new one reported', async (t) => {
  const w = world(t, { on: ['herald', 'stalling'] })
  await w.start()
  await w.reload({ on: ['herald', 'stalling'], defaultNew: true, dirs: [REFUSE] })
  assert.equal(w.rows('herald').get('setups'), 2, 'the new object was set up, reporting `setup 2`')
  assert.equal(w.rows('herald').get('disposed-2'), true, 'and rolled back, reporting `dispose 2`')
  assert.deepEqual(await w.standing('herald'), ['active', undefined])
  assert.deepEqual(await w.report('herald'), { message: 'setup 1', n: 1 })
})

test('while an upgrade runs, what the object it would replace reports is held: dropped once the upgrade is taken', async (t) => {
  const w = world(t, { on: ['teller', 'stalling'] })
  await w.start()
  tell(1, 'before')
  w.save({ on: ['teller', 'stalling'], defaultNew: true, dirs: [STALL] })
  await until(() => w.lines('stalling.waiting').length === 1)
  tell(1, 'during')
  assert.deepEqual(await w.report('teller'), { message: 'before' }, 'held while the upgrade runs')
  await w.walk(STALL_MS)
  assert.equal(w.rows('teller').get('setups'), 2, 'upgraded')
  assert.deepEqual(await w.report('teller'), { message: 'before' }, 'neither `during` nor `dispose 1`')
})

test('while an upgrade runs, what the object it would replace reports is held: recorded once the upgrade is refused, and only that once', async (t) => {
  const w = world(t, { on: ['teller', 'stalling'] })
  await w.start()
  tell(1, 'before')
  w.save({ on: ['teller', 'stalling'], defaultNew: true, dirs: [STALL, REFUSE] })
  await until(() => w.lines('stalling.waiting').length === 1)
  tell(1, 'during')
  assert.deepEqual(await w.report('teller'), { message: 'before' }, 'held while the upgrade runs')
  await w.walk(STALL_MS)
  assert.match((await w.status()).config.rejected?.message ?? '', /UPGRADE_FAILED/, 'the upgrade was refused')
  assert.deepEqual(await w.report('teller'), { message: 'during' }, 'the old object is still the current one')
  tell(1, 'after')
  assert.deepEqual(await w.report('teller'), { message: 'after' })
  await w.reload({ on: ['teller', 'stalling'], defaultNew: true, dirs: [REFUSE] })
  assert.match((await w.status()).config.rejected?.message ?? '', /UPGRADE_FAILED/, 'refused again')
  assert.deepEqual(await w.report('teller'), { message: 'after' }, 'what the first upgrade held is not recorded twice')
})

test("a plugin's cacheDir is <cache root>/<its name>, its own, the same for its next object; the host makes neither it nor the cache root", async (t) => {
  const w = world(t, { on: ['herald', 'teller'] })
  await w.start()
  assert.deepEqual(w.rows('teller').get('cacheDirs'), [join(w.cacheRoot, 'teller')])
  assert.deepEqual(w.rows('herald').get('cacheDirs'), [join(w.cacheRoot, 'herald')])
  assert.equal(existsSync(w.cacheRoot), false, 'the cache root is not made')
  await w.reload({ on: ['herald', 'teller'], defaultNew: true })
  assert.equal(w.rows('teller').get('setups'), 2, 'upgraded')
  assert.deepEqual(w.rows('teller').get('cacheDirs'), [join(w.cacheRoot, 'teller'), join(w.cacheRoot, 'teller')])
  assert.deepEqual(w.rows('herald').get('cacheDirs'), [join(w.cacheRoot, 'herald'), join(w.cacheRoot, 'herald')])
  assert.equal(existsSync(w.cacheRoot), false)
})
