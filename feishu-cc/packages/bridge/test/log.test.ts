// The log rotated by day and kept 14 days (spec §3.3, §18), on a fake clock: the sink in-process, and the bridge
// started through its one entry, whose fake clock walks past a day.

import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Bridge, startBridge } from '../src/host/bridge.ts'
import { datedFile, firstDay, KEEP_DAYS, LOG_FILE, openLog, prune } from '../src/host/log.ts'
import { runFiles } from '../src/host/paths.ts'
import { Exits, FakeClock, fakeEvents, FIXTURE_CONFIG, logLines, scratch, stopAtEnd, writeConfig } from './helpers.ts'

const DAY_MS = 86_400_000

function setup(t: TestContext) {
  const dir = join(scratch(t, ''), 'logs')
  const clock = new FakeClock()
  return { dir, clock, file: join(dir, LOG_FILE) }
}

/** The events of the lines in `file` above debug. */
function events(file: string): unknown[] {
  return logLines(file)
    .filter((line) => line['level'] !== 'debug')
    .map((line) => line['event'])
}

test('a line goes to bridge.log; the first line of a later day moves the file to the dated file of its day', (t) => {
  const { dir, clock, file } = setup(t)
  const log = openLog(dir, clock)
  log.write('info', 'one')
  log.bound('example').write('warn', 'two', { session: 's1' })
  assert.deepEqual(logLines(file), [
    { time: '2026-12-09T08:00:00.000Z', level: 'info', plugin: null, session: null, event: 'one' },
    { time: '2026-12-09T08:00:00.000Z', level: 'warn', plugin: 'example', session: 's1', event: 'two' },
  ])
  clock.advance(15 * 3_600_000 + 59 * 60_000)
  log.write('info', 'still the 9th, UTC')
  assert.equal(existsSync(datedFile(dir, '2026-12-09')), false)
  clock.advance(60_000)
  log.bound('example').write('info', 'the 10th')
  assert.deepEqual(events(datedFile(dir, '2026-12-09')), ['one', 'two', 'still the 9th, UTC'])
  assert.deepEqual(logLines(file), [
    { time: '2026-12-10T00:00:00.000Z', level: 'info', plugin: 'example', session: null, event: 'the 10th' },
  ])
  log.write('info', 'the 10th again')
  assert.deepEqual(events(file), ['the 10th', 'the 10th again'], 'rotated once, by whichever view wrote first')
  clock.advance(3 * DAY_MS)
  log.write('info', 'the 13th')
  assert.deepEqual(readdirSync(dir).sort(), [LOG_FILE, `${LOG_FILE}.2026-12-09`, `${LOG_FILE}.2026-12-10`])
})

test('the dated files 14 days old or older are deleted as a day turns; other files stay', (t) => {
  const { dir, clock } = setup(t)
  mkdirSync(dir, { recursive: true })
  const names = ['2026-11-24', '2026-11-25', '2026-11-26', '2026-12-08'].map((day) => `${LOG_FILE}.${day}`)
  const others = ['bridge.log.old', 'bridge.log.2026-11-1', 'notes.txt', 'bridge.log.2026-11-20.gz']
  for (const name of [...names, ...others]) writeFileSync(join(dir, name), 'kept?\n')
  const log = openLog(dir, clock)
  log.write('info', 'the 9th')
  assert.deepEqual(
    readdirSync(dir).sort(),
    [LOG_FILE, ...others, `${LOG_FILE}.2026-11-26`, `${LOG_FILE}.2026-12-08`].sort(),
    `the 25th is ${String(KEEP_DAYS)} days before the 9th`,
  )
  clock.advance(DAY_MS)
  log.write('info', 'the 10th')
  assert.equal(existsSync(join(dir, `${LOG_FILE}.2026-11-26`)), false, 'one day later the 26th goes too')
  assert.equal(existsSync(join(dir, `${LOG_FILE}.2026-12-08`)), true)
  assert.deepEqual(prune(dir, '2026-12-23').sort(), [`${LOG_FILE}.2026-12-08`, `${LOG_FILE}.2026-12-09`])
})

test('the day bridge.log holds is read from its first line: a restart on a later day rotates what an earlier run wrote', (t) => {
  const { dir, clock, file } = setup(t)
  openLog(dir, clock).write('info', 'before the restart')
  clock.advance(2 * DAY_MS)
  openLog(dir, clock).write('info', 'after the restart')
  assert.deepEqual(events(datedFile(dir, '2026-12-09')), ['before the restart'])
  assert.deepEqual(events(file), ['after the restart'])
  assert.equal(firstDay(file), '2026-12-11')
  assert.equal(firstDay(join(dir, 'missing')), undefined)
})

test('a file another process rotated already is not rotated again, and a dated file that exists is appended to', (t) => {
  const { dir, clock, file } = setup(t)
  const first = openLog(dir, clock)
  first.write('info', 'first on the 9th')
  clock.advance(DAY_MS)
  openLog(dir, clock).write('info', 'second on the 10th')
  first.write('info', 'first on the 10th')
  assert.deepEqual(events(datedFile(dir, '2026-12-09')), ['first on the 9th'])
  assert.deepEqual(events(file), ['second on the 10th', 'first on the 10th'])
  writeFileSync(file, readFileSync(datedFile(dir, '2026-12-09'), 'utf8'))
  writeFileSync(datedFile(dir, '2026-12-09'), '{"time":"2026-12-09T09:00:00.000Z","event":"already there"}\n')
  openLog(dir, clock).write('info', 'a third on the 10th')
  assert.deepEqual(events(datedFile(dir, '2026-12-09')), ['already there', 'first on the 9th'])
  assert.deepEqual(events(file), ['a third on the 10th'])
})

test('a bridge.log whose start is not a line of the log is taken as today’s and written on', (t) => {
  const { dir, clock, file } = setup(t)
  mkdirSync(dir, { recursive: true })
  writeFileSync(file, 'written by hand\n')
  openLog(dir, clock).write('info', 'appended')
  assert.match(readFileSync(file, 'utf8'), /^written by hand\n\{"time":"2026-12-09T08:00:00\.000Z".*"appended"\}\n$/)
  assert.deepEqual(readdirSync(dir), [LOG_FILE])
})

test('content is merged into detail only while the log is told to show it', (t) => {
  const { dir, clock, file } = setup(t)
  const log = openLog(dir, clock)
  const plugin = log.bound('example')
  plugin.write('info', 'hidden', { detail: { key: 'k' }, content: { text: 'secret' } })
  plugin.write('info', 'hidden alone', { content: { text: 'secret' } })
  let show = true
  log.showContent(() => show)
  plugin.write('info', 'shown', { detail: { key: 'k' }, content: { text: 'open' } })
  plugin.write('info', 'shown alone', { content: { text: 'open' } })
  show = false
  plugin.write('info', 'hidden again', { content: { text: 'secret' } })
  assert.deepEqual(
    logLines(file).map((line) => [line['event'], line['detail']]),
    [
      ['hidden', { key: 'k' }],
      ['hidden alone', undefined],
      ['shown', { key: 'k', text: 'open' }],
      ['shown alone', { text: 'open' }],
      ['hidden again', undefined],
    ],
  )
  assert.equal(readFileSync(file, 'utf8').includes('secret'), false)
})

/** The permission bits of `path`. */
function mode(path: string): number {
  return statSync(path).mode & 0o777
}

/** A file in `dir` holding `text`, made wider than the log's own (as an earlier version made them, or anyone could). */
function wide(dir: string, name: string, text: string): string {
  const path = join(dir, name)
  writeFileSync(path, text)
  chmodSync(path, 0o644)
  return path
}

/** A line of the log on `day`, as an earlier run would have written it. */
const lineOn = (day: string, event: string) => `{"time":"${day}T09:00:00.000Z","event":"${event}"}\n`

test('the log is its owner’s alone: the directory it makes is 0700, bridge.log 0600, and the dated file a day turns it into 0600', (t) => {
  const { dir, clock, file } = setup(t)
  const log = openLog(dir, clock)
  assert.equal(mode(dir), 0o700, 'made with its mode, before any line')
  log.write('info', 'the 9th', { content: { text: 'a message' } })
  assert.equal(mode(file), 0o600)
  clock.advance(DAY_MS)
  log.write('info', 'the 10th')
  assert.deepEqual(
    [mode(datedFile(dir, '2026-12-09')), mode(file)],
    [0o600, 0o600],
    'the rotated file, and the new bridge.log',
  )
})

test('a log directory and log files found wider are narrowed, before any line is written in them; other files stay as they are', (t) => {
  const { dir, clock, file } = setup(t)
  mkdirSync(dir, { recursive: true })
  chmodSync(dir, 0o755)
  wide(dir, LOG_FILE, lineOn('2026-12-09', 'earlier today'))
  const old = wide(dir, `${LOG_FILE}.2026-12-07`, lineOn('2026-12-07', 'left by an earlier version'))
  const other = wide(dir, 'bridge.log.old', 'not the log’s\n')
  const log = openLog(dir, clock)
  assert.equal(mode(dir), 0o700, 'narrowed as the log opens')
  log.write('info', 'the 9th')
  assert.deepEqual(events(file), ['earlier today', 'the 9th'], 'today’s file, written on')
  assert.deepEqual([mode(file), mode(old), mode(other)], [0o600, 0o600, 0o644])
})

test('a wider bridge.log of an earlier day is rotated narrowed, whether renamed or appended to a dated file found wider', (t) => {
  for (const dated of [false, true]) {
    const { dir, clock, file } = setup(t)
    mkdirSync(dir, { recursive: true })
    wide(dir, LOG_FILE, lineOn('2026-12-08', 'the 8th'))
    if (dated) wide(dir, `${LOG_FILE}.2026-12-08`, lineOn('2026-12-08', 'rotated already'))
    openLog(dir, clock).write('info', 'the 9th')
    const what = dated ? 'appended' : 'renamed'
    assert.deepEqual(events(datedFile(dir, '2026-12-08')), dated ? ['rotated already', 'the 8th'] : ['the 8th'], what)
    assert.deepEqual([mode(datedFile(dir, '2026-12-08')), mode(file)], [0o600, 0o600], what)
  }
})

test('a started bridge whose clock walks past a day writes the new day to a new bridge.log and deletes the old files', async (t) => {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const ev = fakeEvents()
  const exits = new Exits()
  const dirs = { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') }
  writeConfig(dirs.config, FIXTURE_CONFIG)
  mkdirSync(dirs.logs, { recursive: true })
  writeFileSync(datedFile(dirs.logs, '2026-11-25'), 'too old\n')
  writeFileSync(datedFile(dirs.logs, '2026-11-26'), 'kept for now\n')
  stopAtEnd(t, ev, runFiles(dirs.state).lock)
  const bridge = await startBridge({
    dirs,
    pluginRoots: [join(dir, 'plugins')],
    clock,
    tokens: { mod: undefined, admin: () => 'admin' },
    events: ev,
    exit: exits.exit,
  })
  assert.ok(bridge instanceof Bridge)
  assert.deepEqual(readdirSync(dirs.logs).sort(), [LOG_FILE, `${LOG_FILE}.2026-11-26`])
  clock.advance(DAY_MS)
  const exit = exits.next()
  ev.emit('SIGTERM')
  assert.equal(await exit, 0)
  const file = join(dirs.logs, LOG_FILE)
  assert.deepEqual(events(datedFile(dirs.logs, '2026-12-09')), ['config.loaded', 'bridge.started'])
  assert.deepEqual(events(file), ['bridge.stopping', 'bridge.stopped'])
  assert.deepEqual(readdirSync(dirs.logs).sort(), [LOG_FILE, `${LOG_FILE}.2026-12-09`])
})
