// The configuration at the host seam (ticket 27, "在哪里测"): the bridge started through its one entry with its
// configuration directory in a temporary directory, driven by writing config.yaml, and watched through POST
// /admin/status and the log. File system events are real, but under load they come seconds late or not at all (tickets
// 46, 50), so a test has the poll find its save (helpers.ts, polled) and then moves the fake clock the 200 ms debounce;
// one test, of the watch itself, waits for the events it caused.

import assert from 'node:assert/strict'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { Worker } from 'node:worker_threads'
import { MIGRATIONS } from '../src/core/migrations.ts'
import { Bridge, type BridgeOptions, STOP_LIMIT_MS, startBridge } from '../src/host/bridge.ts'
import { CURRENT_INVALID, DEBOUNCE_MS, editConfig, POLL_MS } from '../src/host/config-file.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import type { AdminStatus } from '../src/host/server.ts'
import {
  APP_ID,
  atEnd,
  defaultConfig,
  Exits,
  FakeClock,
  FEISHU_SECTION,
  FIXTURE_CONFIG,
  fakeEvents,
  logLines,
  polled,
  post,
  reread,
  scratch,
  sleep,
  stopAtEnd,
} from './helpers.ts'

const START = '2026-12-09T08:00:00.000Z'

interface World {
  readonly clock: FakeClock
  readonly exits: Exits
  readonly options: BridgeOptions
  readonly file: string
  readonly logFile: string
  /** How many lines the log holds with this event. */
  count(event: string): number
  status(): Promise<AdminStatus>
  start(): Promise<Bridge>
  stop(): Promise<void>
  /** Sends SIGTERM and returns at once, the bridge part way into stopping; resolves to its exit code. */
  stopping(): Promise<number>
}

function world(t: TestContext, text?: string): World {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [join(dir, 'plugins')],
    clock,
    tokens: { mod: undefined, admin: () => 'admin' },
    events,
    exit: exits.exit,
  }
  const file = join(options.dirs.config, 'config.yaml')
  const logFile = join(options.dirs.logs, 'bridge.log')
  if (text !== undefined) {
    mkdirSync(options.dirs.config, { recursive: true })
    writeAtomically(file, text)
  }
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  return {
    clock,
    exits,
    options,
    file,
    logFile,
    count: (event) => (existsSync(logFile) ? logLines(logFile).filter((l) => l['event'] === event).length : 0),
    status: async () => {
      const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
      assert.equal(reply.status, 200)
      const status: unknown = JSON.parse(reply.body)
      assert.ok(isStatus(status), reply.body)
      return status
    },
    start: async () => {
      const bridge = await startBridge(options)
      assert.ok(bridge instanceof Bridge)
      return bridge
    },
    stop: async () => {
      const exit = exits.next()
      events.emit('SIGTERM')
      assert.equal(await exit, 0)
    },
    stopping: () => {
      const exit = exits.next()
      events.emit('SIGTERM')
      return exit
    },
  }
}

/** Whether `value` has the three parts of the status summary this ticket's tests read. */
function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'problems'].every((key) => key in value)
}

/** A save the way most programs that care do it: a temporary file in the same directory renamed over the file. */
function writeAtomically(file: string, text: string): void {
  const temp = `${file}.tmp-test`
  writeFileSync(temp, text)
  renameSync(temp, file)
}

/** Saves `text` (by `save`), has the poll find it (helpers.ts, polled), then lets the debounce run out. */
function saved(w: World, text: string, save = writeAtomically): void {
  save(w.file, text)
  polled(w.clock, w.logFile)
  w.clock.advance(DEBOUNCE_MS)
}

/**
 * How long the test of the watch waits for an event, in tries of a second. After a mutator run's churn of files a fast
 * check saw none come for 10 s (ticket 43). Under 300,000 files made and deleted while 4 test suites ran, a probe that
 * wrote every 2 s saw its events come 4.8 s late at the median and 54 s at the latest in one round, and in another got
 * none for its last 22 writes, 60 to 104 s (ticket 50): a silence longer than this is the risk the test accepts.
 */
const WATCH_TRIES = 120

/**
 * Waits until the file system events of what was made under `dir` so far have been handed out: a watch of `dir` of its
 * own sees a marker made after them, as FSEvents hands events out in order. A watch attached after this gets none of
 * them. The marker is made again each second, should the watch miss it (`delivered`).
 */
async function eventsPast(dir: string): Promise<void> {
  const marker = join(dir, 'marker')
  const seen = Promise.withResolvers<true>()
  const watcher = watch(dir, (_event, name) => {
    if (name === 'marker') seen.resolve(true)
  })
  try {
    for (let attempt = 0; attempt < WATCH_TRIES; attempt++) {
      writeFileSync(marker, '')
      if (await Promise.race([seen.promise, sleep(1000).then(() => false)])) return
    }
  } finally {
    watcher.close()
    rmSync(marker, { force: true })
  }
  assert.fail('the watch reported no event for the marker')
}

/**
 * Saves by `save` until the watch reports an event for it, each try a second. A save made soon after the watch is
 * attached can go unreported for good (docs/research/config-file-watching.md, conclusion 5; ticket 46), and saving the
 * same content again is harmless: the read takes it in once.
 */
async function delivered(w: World, save: () => void): Promise<void> {
  const before = w.count('config.event')
  for (let attempt = 0; attempt < WATCH_TRIES; attempt++) {
    save()
    const end = Date.now() + 1000
    while (Date.now() < end) {
      if (w.count('config.event') > before) return
      await sleep(5)
    }
  }
  assert.fail('the watch reported no event for the save')
}

/**
 * Once the watch has reported a save (`delivered`), the file is read only when the debounce runs out on the clock: until
 * a millisecond before, the configuration is as it was (`was`, its takeover.default_new) and nothing was read. Between
 * the event and here nothing awaits, so no later event can come in between.
 */
function debounced(w: World, bridge: Bridge, was: boolean): void {
  const before = reads(w)
  assert.equal(effective(bridge).takeover.default_new, was, 'the event came: not read at once')
  w.clock.advance(DEBOUNCE_MS - 1)
  assert.equal(effective(bridge).takeover.default_new, was, 'not read before the debounce runs out')
  assert.equal(reads(w), before)
  w.clock.advance(1)
  assert.equal(reads(w), before + 1, 'read once, as it runs out')
}

/** The configuration in effect, which there must be. */
function effective(bridge: Bridge): NonNullable<Bridge['config']['current']> {
  const config = bridge.config.current
  assert.ok(config, 'a configuration is in effect')
  return config
}

/** How many reads the bridge took in or found unchanged. */
function reads(w: World): number {
  return w.count('config.loaded') + w.count('config.invalid') + w.count('config.unchanged')
}

const VALID = FIXTURE_CONFIG
const ON = `takeover:\n  default_new: true\n${FEISHU_SECTION}`
const INVALID = `takeover:\n  default_new: maybe\n${FEISHU_SECTION}`
const INVALID_PROBLEM = 'takeover.default_new（第 2 行）：应是 true 或 false'

test('a configuration invalid at start stalls the bridge with the place of the error; put right, the start goes on', async (t) => {
  const w = world(t, INVALID)
  const bridge = await w.start()
  assert.equal(bridge.kernel, undefined, 'a stalled bridge installs nothing')
  const stalled = await w.status()
  const message = '配置文件无效：takeover.default_new（第 2 行）：应是 true 或 false'
  assert.deepEqual(stalled.bridge.stalled, { reason: 'config-invalid', message })
  assert.deepEqual(stalled.config, {
    loadedAt: null,
    pending: { readAt: START, problems: ['takeover.default_new（第 2 行）：应是 true 或 false'] },
    rejected: null,
    unstarted: null,
  })
  const line = logLines(w.logFile).find((l) => l['event'] === 'bridge.stalled')
  assert.equal(line?.['level'], 'error')
  assert.deepEqual(line['detail'], { reason: 'config-invalid', message, socket: runFiles(w.options.dirs.state).socket })
  w.clock.advance(1000)
  saved(w, ON)
  assert.ok(bridge.kernel, 'the start went on: the kernel is made')
  const going = await w.status()
  assert.equal(going.bridge.stalled, null)
  assert.deepEqual(going.config, {
    loadedAt: '2026-12-09T08:00:01.200Z',
    pending: null,
    rejected: null,
    unstarted: null,
  })
  assert.equal(effective(bridge).takeover.default_new, true)
  assert.equal(w.count('bridge.resumed'), 1)
})

test('stalled by its configuration, the bridge says why with the latest read, and does not exit by itself', async (t) => {
  const w = world(t, INVALID)
  const bridge = await w.start()
  w.clock.advance(1000)
  saved(w, `log:\n  include_content: [1]\n${FEISHU_SECTION}`)
  const problem = 'log.include_content（第 2 行）：应是 true 或 false'
  const status = await w.status()
  assert.deepEqual(status.bridge.stalled, { reason: 'config-invalid', message: `配置文件无效：${problem}` })
  assert.deepEqual(status.config.pending?.problems, [problem])
  assert.equal(bridge.kernel, undefined)
  w.clock.advance(STOP_LIMIT_MS * 10)
  await sleep(20)
  assert.deepEqual(w.exits.codes, [], 'the stalled bridge does not exit by itself')
})

test('with no configuration directory at start, the bridge makes it, watches it, stalls, and starts once the file comes', async (t) => {
  const w = world(t)
  assert.equal(existsSync(w.options.dirs.config), false)
  const bridge = await w.start()
  assert.ok(statSync(w.options.dirs.config).isDirectory(), 'the directory was made before the watch')
  assert.deepEqual((await w.status()).bridge.stalled, {
    reason: 'config-invalid',
    message: `配置文件无效：配置文件不在：${w.file}`,
  })
  saved(w, VALID)
  assert.ok(bridge.kernel)
  assert.equal((await w.status()).bridge.stalled, null)
})

test('an empty file at start stalls the bridge; a file of nothing but unknown keys and feishu.app_id starts it on the defaults', async (t) => {
  const w = world(t, '# nothing yet\n')
  const bridge = await w.start()
  assert.deepEqual((await w.status()).bridge.stalled, {
    reason: 'config-invalid',
    message: '配置文件无效：配置文件是空的，没有任何键',
  })
  saved(w, `extra:\n  granularity: verbose\n${FEISHU_SECTION}`)
  assert.ok(bridge.kernel)
  assert.deepEqual(bridge.config.current, defaultConfig())
  assert.deepEqual(
    (await w.status()).problems.map((p) => p.message),
    ['不认识的键 extra（第 1 行），已忽略'],
  )
})

test('without feishu.app_id at start the bridge stalls, config-invalid, naming the key; once it is written, the start goes on', async (t) => {
  const w = world(t, 'takeover:\n  default_new: false\nplugins:\n  feishu: false\n')
  const bridge = await w.start()
  assert.equal(bridge.kernel, undefined)
  const problem = 'feishu.app_id：没有写，这一项必填'
  assert.deepEqual((await w.status()).bridge.stalled, { reason: 'config-invalid', message: `配置文件无效：${problem}` })
  saved(w, 'takeover:\n  default_new: false\nfeishu:\n  app_id: cli_000000000000000g\n')
  assert.deepEqual((await w.status()).bridge.stalled, {
    reason: 'config-invalid',
    message: '配置文件无效：feishu.app_id（第 4 行）：应是 cli_ 加 16 位十六进制',
  })
  saved(w, VALID)
  assert.ok(bridge.kernel, 'the start went on')
  assert.equal((await w.status()).bridge.stalled, null)
})

test('feishu.app_id taken out while running, the file is not taken: the last good configuration stays, the status says why', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  saved(w, 'takeover:\n  default_new: true\n')
  assert.equal(effective(bridge).takeover.default_new, false, 'still the last good one')
  assert.equal(effective(bridge).feishu.app_id, APP_ID)
  const status = await w.status()
  assert.equal(status.bridge.stalled, null)
  assert.deepEqual(status.config.pending?.problems, ['feishu.app_id：没有写，这一项必填'])
})

test('made invalid while running, the file is not taken: the last good configuration stays, and the status says where', async (t) => {
  const w = world(t, ON)
  const bridge = await w.start()
  w.clock.advance(5000)
  saved(w, `takeover:\n  default_new: true\nlog:\n  include_content: [1]\n${FEISHU_SECTION}`)
  assert.equal(effective(bridge).takeover.default_new, true, 'still the last good one')
  assert.equal(effective(bridge).log.include_content, false)
  const status = await w.status()
  assert.equal(status.bridge.stalled, null, 'running on, not stalled')
  assert.deepEqual(status.config, {
    loadedAt: START,
    pending: { readAt: '2026-12-09T08:00:05.200Z', problems: ['log.include_content（第 4 行）：应是 true 或 false'] },
    rejected: null,
    unstarted: null,
  })
  const invalid = logLines(w.logFile).find((l) => l['event'] === 'config.invalid')
  assert.deepEqual(invalid?.['detail'], {
    file: w.file,
    problems: ['log.include_content（第 4 行）：应是 true 或 false'],
  })
  // Put back exactly as it was: compared with the last read (the broken one), not with what is in effect, so taken.
  saved(w, ON)
  assert.deepEqual((await w.status()).config, {
    loadedAt: '2026-12-09T08:00:05.400Z',
    pending: null,
    rejected: null,
    unstarted: null,
  })
})

/**
 * Clears a read the watch may have made due by events delivered so far: from here until the test's next await, no file
 * system event reaches the bridge, so what is read in that span is read by the poll alone.
 */
function settled(w: World): void {
  w.clock.advance(DEBOUNCE_MS)
}

test('deleted while running, the file is not there: the last good configuration stays', async (t) => {
  const w = world(t, ON)
  const bridge = await w.start()
  // A deletion cannot be made again should its events go unreported, so the poll is what notices it here.
  settled(w)
  rmSync(w.file, { force: true })
  w.clock.advance(POLL_MS + DEBOUNCE_MS)
  assert.equal(effective(bridge).takeover.default_new, true)
  assert.deepEqual((await w.status()).config.pending?.problems, [`配置文件不在：${w.file}`])
})

test('deleted, then put back as it was, the file is taken in again: the read that failed was the last one taken in', async (t) => {
  const w = world(t, ON)
  const bridge = await w.start()
  settled(w)
  rmSync(w.file, { force: true })
  w.clock.advance(POLL_MS + DEBOUNCE_MS)
  assert.deepEqual((await w.status()).config.pending?.problems, [`配置文件不在：${w.file}`])
  const loaded = w.count('config.loaded')
  saved(w, ON)
  assert.equal(w.count('config.loaded'), loaded + 1, 'not the same as the last read, which found no file')
  assert.equal((await w.status()).config.pending, null, 'the status no longer says the file is not there')
  assert.equal(effective(bridge).takeover.default_new, true)
})

test('stopping cancels a read the debounce has made due: the file is not read after', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  writeAtomically(w.file, ON)
  polled(w.clock, w.logFile)
  assert.equal(w.clock.pending(DEBOUNCE_MS), 1, 'a read is due')
  await w.stop()
  assert.equal(w.clock.pending(DEBOUNCE_MS), 0, 'stopping cancelled it')
  const before = reads(w)
  w.clock.advance(DEBOUNCE_MS)
  assert.equal(reads(w), before)
  assert.equal(effective(bridge).takeover.default_new, false)
})

test('a write-back while the bridge stops is taken in, and queues no reload', async (t) => {
  // A plugin's call that the kernel's drain lets finish can write the configuration back (config.update) as the bridge
  // stops: the write is made and taken in as the last read, and the bridge does not apply it. The reload it would have
  // queued notices the name under plugins that has no plugin directory.
  const w = world(t, VALID)
  const bridge = await w.start()
  const exit = w.stopping()
  assert.deepEqual(bridge.config.write([{ path: ['plugins', 'ghost'], value: false }]), { ok: true })
  assert.equal(await exit, 0)
  assert.equal(w.count('config.loaded'), 2, 'the start, then the write-back')
  assert.equal(w.count('config.unknown-plugin'), 0, 'no reload ran for it')
})

test('a save the watch does not report is read at the next poll, within POLL_MS and DEBOUNCE_MS of the clock', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  settled(w)
  // The first poll is due POLL_MS after the start; settled() moved the clock DEBOUNCE_MS.
  writeAtomically(w.file, ON)
  w.clock.advance(POLL_MS - DEBOUNCE_MS - 1)
  assert.equal(w.count('config.polled'), 0, 'not before the poll')
  w.clock.advance(1)
  assert.equal(w.count('config.polled'), 1)
  w.clock.advance(DEBOUNCE_MS - 1)
  assert.equal(
    effective(bridge).takeover.default_new,
    false,
    'the poll counts as an event: the read waits out the timer',
  )
  w.clock.advance(1)
  assert.equal(effective(bridge).takeover.default_new, true)
  assert.equal(bridge.config.status().loadedAt, new Date(Date.parse(START) + POLL_MS + DEBOUNCE_MS).toISOString())
  // Polls go on: the next save the watch does not report is read at the poll after it.
  writeAtomically(w.file, VALID)
  w.clock.advance(POLL_MS)
  assert.equal(effective(bridge).takeover.default_new, false)
  assert.equal(w.count('config.loaded'), 3)
})

test('a poll that finds the file as last taken in reads nothing more, a write-back included', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  settled(w)
  const before = reads(w)
  w.clock.advance(POLL_MS * 5)
  assert.deepEqual(bridge.config.write([{ path: ['takeover', 'default_new'], value: true }]), { ok: true })
  w.clock.advance(POLL_MS * 5)
  assert.equal(w.count('config.polled'), 0)
  assert.equal(reads(w), before + 1, 'only the write-back, taken in as it was written')
  bridge.config.stop()
  writeAtomically(w.file, VALID)
  w.clock.advance(POLL_MS * 2)
  assert.equal(w.count('config.polled'), 0, 'stopped, it polls no more')
})

test('a new valid read updates when the configuration in effect was read', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  assert.equal((await w.status()).config.loadedAt, START)
  w.clock.advance(60_000)
  saved(w, ON)
  assert.equal((await w.status()).config.loadedAt, '2026-12-09T08:01:00.200Z')
  assert.equal(effective(bridge).takeover.default_new, true)
})

test('a save through a temporary file, and one the way vim saves by default, are both read', async (t) => {
  // The one test of the watch itself (spec §16.1 "监听"); the others have the poll find their saves (helpers.ts,
  // polled). The clock stays short of the first poll, so each read here is the watch's, DEBOUNCE_MS after its event.
  // It holds under load because it waits each event out (WATCH_TRIES): a save the watch missed is made again, and
  // whichever event comes first, of this save or a late one of the save before, the read finds this save's content,
  // written before the wait. What remains is a watch that reports nothing for WATCH_TRIES seconds.
  // The first save is written in place, and the directory and the file are made before the start, their events handed
  // out before the watch is attached (eventsPast): so the first save's events name config.yaml alone, and a watch that
  // dropped the file's own name would report nothing.
  const w = world(t)
  mkdirSync(w.options.dirs.config)
  writeFileSync(w.file, VALID)
  await eventsPast(dirname(w.options.dirs.config))
  const bridge = await w.start()
  await delivered(w, () => {
    writeFileSync(w.file, ON)
  })
  debounced(w, bridge, false)
  assert.equal(effective(bridge).takeover.default_new, true, 'a write in place')
  await delivered(w, () => {
    writeAtomically(w.file, VALID)
  })
  debounced(w, bridge, true)
  assert.equal(effective(bridge).takeover.default_new, false, 'a save through a temporary file')
  // vim's default (backupcopy=auto): the file is renamed to a backup, written anew, and the backup deleted.
  await delivered(w, () => {
    renameSync(w.file, `${w.file}~`)
    writeFileSync(w.file, ON)
    rmSync(`${w.file}~`)
  })
  debounced(w, bridge, false)
  assert.equal(effective(bridge).takeover.default_new, true, "vim's")
  assert.equal(w.count('config.polled'), 0, "every read was the watch's")
})

test('each event restarts the 200 ms timer, and the file is read once, when it runs out', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  const before = reads(w)
  // The events are the poll's, which counts as one (helpers.ts, polled): the watch's own are tested above.
  writeAtomically(w.file, `takeover:\n  default_new: true\nlog: {}\n${FEISHU_SECTION}`)
  polled(w.clock, w.logFile)
  w.clock.advance(DEBOUNCE_MS - 50)
  writeAtomically(w.file, ON)
  polled(w.clock, w.logFile)
  w.clock.advance(DEBOUNCE_MS - 50)
  assert.equal(reads(w), before, 'not read yet: the second save restarted the timer')
  assert.equal(effective(bridge).takeover.default_new, false)
  w.clock.advance(50)
  assert.equal(reads(w), before + 1, 'read once')
  assert.equal(w.count('config.loaded'), 2)
  assert.equal(effective(bridge).takeover.default_new, true)
})

test('the several events of one save are taken in once', async (t) => {
  const w = world(t, VALID)
  await w.start()
  saved(w, ON)
  // A late event of the same save starts another read, which finds the content unchanged (helpers.ts, reread).
  const unchanged = w.count('config.unchanged')
  reread(w.clock, w.file, w.logFile)
  assert.equal(w.count('config.loaded'), 2, 'the start, then the save, once')
  assert.equal(w.count('config.unchanged'), unchanged + 1)
})

test('an unknown key is noticed once; again when its content changes, not for other changes, again after a restart', async (t) => {
  const w = world(t, `takeover:\n  default_new: false\nextra: 1\n${FEISHU_SECTION}`)
  await w.start()
  const texts = async (): Promise<string[]> => (await w.status()).problems.map((p) => p.message)
  assert.deepEqual(await texts(), ['不认识的键 extra（第 3 行），已忽略'])
  const notice = logLines(w.logFile).find((l) => l['event'] === 'config.unknown-key')
  assert.deepEqual(
    [notice?.['level'], notice?.['detail']],
    ['warn', { message: '不认识的键 extra（第 3 行），已忽略', file: w.file, key: 'extra' }],
  )
  saved(w, `takeover:\n  default_new: true\nextra: 1\n${FEISHU_SECTION}`)
  saved(w, `# moved down\ntakeover:\n  default_new: true\nextra: 1\n${FEISHU_SECTION}`)
  assert.equal(w.count('config.loaded'), 3)
  assert.deepEqual(
    await texts(),
    ['不认识的键 extra（第 3 行），已忽略'],
    'other changes, and a new line, notice nothing',
  )
  saved(w, `# moved down\ntakeover:\n  default_new: true\nextra: 2\n${FEISHU_SECTION}`)
  assert.deepEqual(await texts(), ['不认识的键 extra（第 3 行），已忽略', '不认识的键 extra（第 4 行），已忽略'])
  saved(w, ON)
  saved(w, `takeover:\n  default_new: true\nextra: 2\n${FEISHU_SECTION}`)
  assert.equal((await texts()).length, 3, 'gone and back is a new appearance')
  await w.stop()
  await w.start()
  assert.deepEqual(await texts(), ['不认识的键 extra（第 3 行），已忽略'], 'a restarted bridge notices it again')
})

test('a write-back keeps comments and key order, renames a temporary file over the file, and is taken in once', async (t) => {
  const original = [
    '# feishu-cc',
    'log:',
    '  include_content: false # keep it out',
    '# who may give orders',
    'security:',
    '  allowlist: [ou_1]',
    'takeover:',
    '  default_new: false',
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
  const w = world(t, original)
  chmodSync(w.file, 0o640)
  const bridge = await w.start()
  const inode = statSync(w.file).ino
  w.clock.advance(3000)
  const result = bridge.config.write([
    { path: ['takeover', 'default_new'], value: true },
    { path: ['security', 'allowlist'], value: ['ou_1', 'ou_2'] },
  ])
  assert.deepEqual(result, { ok: true })
  const text = readFileSync(w.file, 'utf8')
  const comments = (s: string): string[] => s.split('\n').filter((l) => l.includes('#'))
  assert.deepEqual(comments(text), comments(original))
  assert.deepEqual(
    text.split('\n').filter((l) => /^\w/.test(l)),
    ['log:', 'security:', 'takeover:', 'feishu:'],
  )
  assert.notEqual(statSync(w.file).ino, inode, 'renamed over, not written in place')
  assert.equal(statSync(w.file).mode & 0o777, 0o640, 'with the mode the file had')
  assert.deepEqual(readdirSync(w.options.dirs.config), ['config.yaml'], 'no temporary file left')
  assert.equal(effective(bridge).takeover.default_new, true)
  assert.deepEqual(effective(bridge).security.allowlist, ['ou_1', 'ou_2'])
  assert.equal((await w.status()).config.loadedAt, '2026-12-09T08:00:03.000Z')
  assert.equal(w.count('config.written'), 1)
  // The watch sees the rename; its read hashes the same as what was written, so nothing is taken in twice. That read is
  // made here through the poll (helpers.ts, reread): the watch's events come late or not at all under load (ticket 50).
  const unchanged = w.count('config.unchanged')
  reread(w.clock, w.file, w.logFile)
  assert.equal(w.count('config.loaded'), 2, 'the start and the write-back')
  assert.equal(w.count('config.unchanged'), unchanged + 1)
})

test('a write-back removes a key given no value', async (t) => {
  const w = world(t, `takeover:\n  default_new: true\nlog:\n  include_content: true\n${FEISHU_SECTION}`)
  const bridge = await w.start()
  assert.deepEqual(bridge.config.write([{ path: ['log'], value: undefined }]), { ok: true })
  assert.equal(readFileSync(w.file, 'utf8'), ON)
  assert.equal(effective(bridge).log.include_content, false)
})

test('a write-back into a section left empty adds its lines there and leaves the comments after it unindented', () => {
  const rest = '#   threshold: 30m   # how long\n\n# takeover:\n#   default_new: true\n'
  const mute = { path: ['reminder', 'per_session', 's1'], value: 'off' }
  const lines = '  per_session:\n    s1: off\n'
  const text = (current: string, ...changes: Parameters<typeof editConfig>[1]) => {
    const edited = editConfig(current, changes)
    return 'text' in edited ? edited.text : assert.fail(edited.reason)
  }
  const head = `${FEISHU_SECTION}\nreminder:\n`
  assert.equal(text(head + rest, mute), `${head}${lines}\n${rest}`)
  assert.equal(text(head.trimEnd(), mute), head + lines)
  assert.equal(
    text(head + rest, mute, { path: ['reminder', 'max_times'], value: 2 }),
    `${head}${lines}  max_times: 2\n\n${rest}`,
  )
  assert.equal(text(`${head}  per_session:\n  max_times: 2\n`, mute), `${head}${lines}  max_times: 2\n`)
  assert.equal(text(`${FEISHU_SECTION}\nreminder: ~\n`, mute), `${FEISHU_SECTION}\nreminder:\n${lines}`)
})

test('a write-back that leaves every value as it was writes nothing and takes nothing in', async (t) => {
  // Each line here is one yaml would write otherwise: padding inside brackets, and comments aligned by spaces.
  const original = [
    'security:',
    '  allowlist: [ "ou_old" ]      # who may give orders',
    'takeover:',
    '  default_new: false          # new sessions',
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
  const w = world(t, original)
  const bridge = await w.start()
  const inode = statSync(w.file).ino
  const result = bridge.config.write([
    { path: ['takeover', 'default_new'], value: false },
    { path: ['security', 'allowlist'], value: ['ou_old'] },
    { path: ['log', 'include_content'], value: undefined },
  ])
  assert.deepEqual(result, { ok: true })
  assert.equal(readFileSync(w.file, 'utf8'), original)
  assert.equal(statSync(w.file).ino, inode, 'not replaced')
  assert.equal(w.count('config.written'), 0)
  assert.equal(w.count('config.loaded'), 1, 'the start only: no reload queued')
})

test('a write-back of one key leaves an inline list it did not touch as written', async (t) => {
  const w = world(t, `security:\n  allowlist: ["ou_old"]\ntakeover:\n  default_new: false\n${FEISHU_SECTION}`)
  const bridge = await w.start()
  assert.deepEqual(bridge.config.write([{ path: ['takeover', 'default_new'], value: true }]), { ok: true })
  assert.equal(
    readFileSync(w.file, 'utf8'),
    `security:\n  allowlist: ["ou_old"]\ntakeover:\n  default_new: true\n${FEISHU_SECTION}`,
  )
  assert.equal(w.count('config.written'), 1)
})

test('a write-back whose result does not validate is refused, and the file is left as it was', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  const result = bridge.config.write([{ path: ['takeover', 'default_new'], value: 'yes' }])
  assert.deepEqual(result, {
    ok: false,
    reason: '改动后的配置不合格：takeover.default_new（第 2 行）：应是 true 或 false',
  })
  assert.equal(readFileSync(w.file, 'utf8'), VALID)
  assert.equal(w.count('config.written'), 0)
})

test('a write-back while the file on disk does not validate is refused, and the unfinished edit is left alone', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  // The debounce has not run out: the write-back judges the file as it is on disk now, not the last read.
  const unfinished = `takeover:\n  default_new: tr\n${FEISHU_SECTION}`
  writeFileSync(w.file, unfinished)
  assert.deepEqual(bridge.config.write([{ path: ['takeover', 'default_new'], value: true }]), {
    ok: false,
    reason: CURRENT_INVALID,
  })
  assert.equal(readFileSync(w.file, 'utf8'), unfinished)
  rmSync(w.file)
  assert.deepEqual(bridge.config.write([]), { ok: false, reason: CURRENT_INVALID }, 'and while it is not there')
})

test('a write-back the directory refuses throws its error, and leaves the file as it was and no temporary file', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  const dir = w.options.dirs.config
  chmodSync(dir, 0o555)
  try {
    assert.throws(() => bridge.config.write([{ path: ['takeover', 'default_new'], value: true }]), { code: 'EACCES' })
  } finally {
    chmodSync(dir, 0o755)
  }
  assert.equal(readFileSync(w.file, 'utf8'), VALID)
  assert.deepEqual(readdirSync(dir), ['config.yaml'])
  assert.equal(w.count('config.written'), 0)
  assert.equal(effective(bridge).takeover.default_new, false)
})

test('while write-backs replace the file, a reader sees an old or a new file whole, never part of one', async (t) => {
  const w = world(t, VALID)
  const bridge = await w.start()
  const stop = new Int32Array(new SharedArrayBuffer(4))
  const reader = new Worker(
    `const { readFileSync } = require('node:fs')
     const { workerData, parentPort } = require('node:worker_threads')
     const seen = new Set()
     while (Atomics.load(workerData.stop, 0) === 0) seen.add(readFileSync(workerData.file, 'utf8'))
     parentPort.postMessage([...seen])`,
    { eval: true, workerData: { file: w.file, stop } },
  )
  atEnd(t, async () => {
    Atomics.store(stop, 0, 1)
    await reader.terminate()
  })
  const seen = new Promise<string[]>((resolve) => reader.once('message', resolve))
  const written = new Set([VALID])
  for (let i = 0; i < 40; i++) {
    assert.deepEqual(bridge.config.write([{ path: ['security', 'allowlist'], value: [`ou_${String(i)}`] }]), {
      ok: true,
    })
    written.add(readFileSync(w.file, 'utf8'))
  }
  Atomics.store(stop, 0, 1)
  const texts = await seen
  await reader.terminate()
  assert.ok(texts.length > 1, 'the reader saw the file change')
  for (const text of texts) assert.ok(written.has(text), JSON.stringify(text))
})

test('a stalled bridge stops as a running one does, and its watch with it', async (t) => {
  // Whether a watch is still open is read from the process's active handles: an open fs.watch is one FSEventWrap. Waiting
  // for an event that does not come could not tell a closed watch from a late one.
  const w = world(t, '{}\n')
  const watches = (): number => process.getActiveResourcesInfo().filter((name) => name === 'FSEventWrap').length
  const before = watches()
  const bridge = await w.start()
  assert.equal(watches(), before + 1, 'the bridge watches the configuration directory')
  assert.equal(bridge.kernel, undefined)
  assert.ok(bridge.store?.isOpen, 'the configuration stalls it past step 2: the store is open')
  await w.stop()
  // A closed handle leaves the list once its close callback has run, in the closing phase of a turn of the event loop,
  // which comes after the turn's immediates; stopping a stalled bridge awaits nothing that needs a turn. Two immediates
  // are past that phase.
  for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setImmediate(resolve))
  assert.equal(watches(), before, 'stopped, it watches nothing')
  assert.equal(bridge.store.isOpen, false, 'and closed on stopping')
  assert.equal(existsSync(`${storeFile(w.options.dirs.state)}-wal`), false)
  assert.equal(bridge.kernel, undefined)
  assert.equal(existsSync(runFiles(w.options.dirs.state).socket), false)
})

/** Writes a state store whose structure version is past what the code knows, which stalls the bridge (spec §4.2). */
function newerStore(w: World): void {
  mkdirSync(w.options.dirs.state, { recursive: true })
  const db = new DatabaseSync(storeFile(w.options.dirs.state))
  db.exec(`PRAGMA user_version = ${String(MIGRATIONS.length + 1000)}`)
  db.close()
}

test('a configuration put right does not lift a stall the state store caused; the configuration is still read and watched', async (t) => {
  const w = world(t, INVALID)
  newerStore(w)
  const bridge = await w.start()
  const before = await w.status()
  assert.equal(before.bridge.stalled?.reason, 'store-newer', 'both hold: the store, from the earlier step, is given')
  assert.deepEqual(before.config, {
    loadedAt: null,
    pending: { readAt: START, problems: [INVALID_PROBLEM] },
    rejected: null,
    unstarted: null,
  })
  w.clock.advance(1000)
  saved(w, VALID)
  const after = await w.status()
  assert.deepEqual(
    after.config,
    { loadedAt: '2026-12-09T08:00:01.200Z', pending: null, rejected: null, unstarted: null },
    'the configuration is taken',
  )
  assert.deepEqual(after.bridge.stalled, before.bridge.stalled, 'still stalled for the store')
  assert.equal(bridge.kernel, undefined, 'nothing was made')
  assert.equal(bridge.stalled?.reason, 'store-newer')
  assert.equal(w.count('bridge.resumed'), 0)
  const stalls = logLines(w.logFile).filter((l) => l['event'] === 'bridge.stalled')
  assert.deepEqual(
    stalls.map((l) => l['detail']),
    [{ ...before.bridge.stalled, socket: runFiles(w.options.dirs.state).socket }],
    "one stall logged, the store's",
  )
})

test('a state store put right does not lift a stall the configuration caused: restarted, it stalls for the configuration until that is put right', async (t) => {
  const w = world(t, INVALID)
  newerStore(w)
  const first = await w.start()
  assert.equal(first.stalled?.reason, 'store-newer')
  rmSync(storeFile(w.options.dirs.state))
  assert.equal(first.stalled.reason, 'store-newer', 'the store is not watched: a restart takes it up')
  await w.stop()
  const second = await w.start()
  assert.deepEqual((await w.status()).bridge.stalled, {
    reason: 'config-invalid',
    message: `配置文件无效：${INVALID_PROBLEM}`,
  })
  assert.ok(second.store?.isOpen, 'the store opened this time')
  assert.equal(second.kernel, undefined)
  saved(w, VALID)
  assert.ok(second.kernel, 'the configuration put right, the start goes on')
  assert.equal((await w.status()).bridge.stalled, null)
  assert.equal(w.count('bridge.resumed'), 1)
})
