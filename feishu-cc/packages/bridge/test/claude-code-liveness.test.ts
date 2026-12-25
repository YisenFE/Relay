// The `claude-code` plugin's check of who holds each session open (M6 ticket 40; brief seams 1 and 5; spec §7.2
// "多久查一次", "在场", "会话的三种情况", "`setup()` 里报什么"): the bridge started through its one entry on the plugin's
// fixture (test/claude-code-world.ts), the fake machine's processes and records changed, the fake clock moved, and what
// came of it read from the core: each session's liveness, and where its messages stand.

import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { HOLDER_LIMIT_MS } from '../src/core/decide.ts'
import type { Generation } from '../src/plugins/claude-code/generation.ts'
import { MEMBERS_KEY } from '../src/plugins/claude-code/generation.ts'
import { LivenessTimer } from '../src/plugins/claude-code/liveness.ts'
import { processStart } from '../src/plugins/claude-code/process-start.ts'
import { WATCH_EVERY_MS, WATCH_LIMIT_MS } from '../src/plugins/claude-code/resume.ts'
import { UNREGISTERED_MS } from '../src/plugins/claude-code/unregistered.ts'
import { CONFIG_DIR, realRoot, registrationOf, type World, world } from './claude-code-world.ts'
import { BROKEN_READ, machine, recordKey } from './fixtures/machine.ts'
import { scratch, until } from './helpers.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** The first check, after the core took the generation as current: the mod's longest backoff, and a second. */
const FIRST = 6000

/** The check after it. */
const EVERY = 2000

/** Takes `sessionId` over, binds its topic and claims the message `key` there: where it went. */
async function claimed(w: World, key: string, sessionId: string): Promise<string> {
  w.via().takeover.set(sessionId, true, 'test')
  const claim = await w.via().inbound.claim(w.message(key, w.bind(sessionId)))
  return claim.outcome === 'first' ? claim.state : claim.outcome
}

/** Where the message `key` stands: its state, and what it waits for or the code of why it failed or was turned away. */
function where(w: World, key: string): [string | undefined, string | null | undefined] {
  const record = w.via().inbound.get(key)
  return [record?.state, record?.waitingFor ?? record?.reason?.code]
}

/** The liveness of each of `sessionIds`, as the core holds it. */
function liveness(w: World, ...sessionIds: string[]): (string | null | undefined)[] {
  return sessionIds.map((sessionId) => w.via().sessions.get(sessionId)?.liveness)
}

test('setup() reports attached at once for each stored session with an eligible member; the others are reported by the first check, 6 s after, each once, even one whose liveness did not change, and their messages wait for it as not reported', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  await w.register(registrationOf('i-3', 103, T, { sessionId: 's-3' }))
  await w.leave('i-3', 's-3')
  await w.register(registrationOf('i-4', 104, T, { sessionId: 's-4' }))
  w.clock.advance(FIRST)
  machine.gone.add(104)
  w.clock.advance(EVERY)
  assert.deepEqual(liveness(w, 's-1', 's-2', 's-3', 's-4'), ['attached', 'attached', 'blocked', 'detached'])
  machine.gone.add(102)
  await w.restart()
  assert.equal(await claimed(w, 'om_1', 's-1'), 'queued', 's-1 was reported attached in setup()')
  // Not for the report: for the handover setup() reports of the stored holder, until it registers (ticket 26).
  assert.deepEqual(where(w, 'om_1'), ['queued', 'handover'])
  for (const [key, sessionId] of [
    ['om_2', 's-2'],
    ['om_3', 's-3'],
    ['om_4', 's-4'],
  ] as const)
    assert.equal(await claimed(w, key, sessionId), 'queued', `${sessionId} is not reported yet`)
  w.clock.advance(FIRST - 1)
  await w.idle()
  assert.deepEqual(
    ['om_2', 'om_3', 'om_4'].map((key) => where(w, key)),
    [
      ['queued', 'report'],
      ['queued', 'report'],
      ['queued', 'report'],
    ],
  )
  assert.deepEqual(liveness(w, 's-2'), ['attached'], 'what the core knew, not reported again')
  w.clock.advance(1)
  await w.idle()
  assert.deepEqual(liveness(w, 's-1', 's-2', 's-3', 's-4'), ['attached', 'detached', 'blocked', 'detached'])
  // Detached: resumed in the background, the messages waiting for it (ticket 30).
  await until(() => machine.runs.length === 2)
  assert.deepEqual(
    ['om_1', 'om_2', 'om_3', 'om_4'].map((key) => where(w, key)),
    [
      ['queued', 'handover'],
      ['queued', 'resume'],
      ['rejected', 'blocked'],
      ['queued', 'resume'],
    ],
  )
  assert.deepEqual(
    machine.runs.map((run) => run.argv.slice(-1)).sort((a, b) => String(a).localeCompare(String(b))),
    [['s-2'], ['s-4']],
  )
  assert.deepEqual(w.lines('claude-code.check-failed'), [], 'the generation the restart stopped checks no more')
  await until(() => w.clock.pending(WATCH_EVERY_MS) === 2)
  w.clock.advance(WATCH_LIMIT_MS)
})

test('a resume before the first check reports only the sessions whose liveness changed: one not reported yet whose liveness did not change waits for the first check', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-3', 103, T, { sessionId: 's-3' }))
  await w.leave('i-3', 's-3')
  w.clock.advance(FIRST)
  assert.deepEqual(liveness(w, 's-1', 's-3'), ['attached', 'blocked'])
  await w.restart()
  assert.equal(await claimed(w, 'om_3', 's-3'), 'queued', 's-3 is not reported yet')
  assert.equal(await w.adapter('claude-code', { op: 'resume', sessionId: 's-1' }), true, 's-1 is attached')
  await w.idle()
  assert.deepEqual(where(w, 'om_3'), ['queued', 'report'])
  w.clock.advance(FIRST)
  await w.idle()
  assert.deepEqual(where(w, 'om_3'), ['rejected', 'blocked'], 'the first check reports it')
})

test('every 2 s: a member whose process ended, a zombie as much (no start is read for it), is dropped, what its instance confirmed is unknown, and its session detached', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  assert.equal(await claimed(w, 'om_1', 's-1'), 'sent')
  assert.deepEqual(w.via().delivery.confirm('om_1~1', 'i-1', true), { decision: 'execute' })
  w.clock.advance(FIRST)
  machine.gone.add(101)
  w.clock.advance(EVERY - 1)
  assert.deepEqual([where(w, 'om_1'), liveness(w, 's-1')], [['submitting', undefined], ['attached']])
  w.clock.advance(1)
  await w.idle()
  assert.deepEqual([where(w, 'om_1'), liveness(w, 's-1')], [['unknown', undefined], ['detached']])
  assert.deepEqual(w.stored().get(MEMBERS_KEY), { places: [], newest: [], configDirs: [CONFIG_DIR] })
})

test('a process whose start cannot be read keeps what was judged, until a read says it ended; one whose pid another process took has ended', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  w.clock.advance(FIRST)
  machine.unreadable.add(101)
  machine.starts.set(102, 'later')
  w.clock.advance(EVERY)
  assert.deepEqual(liveness(w, 's-1', 's-2'), ['attached', 'detached'])
  machine.unreadable.delete(101)
  machine.gone.add(101)
  w.clock.advance(EVERY)
  assert.deepEqual(liveness(w, 's-1'), ['detached'])
})

test('blocked while a process is present with no eligible member: a member whose mod is off still on the session, or a process the records of an installed or a registered config dir show; detached once none is', async (t) => {
  const w = world(t, { installed: ['/u/installed'] })
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.leave('i-1')
  machine.records.set(recordKey(CONFIG_DIR, 101), 's-1')
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  await w.leave('i-2', 's-2')
  machine.records.set(recordKey(CONFIG_DIR, 102), 's-9')
  await w.register(registrationOf('i-3', 103, T, { sessionId: 's-3' }))
  machine.records.set(recordKey('/u/installed', 300), 's-3')
  await w.register(registrationOf('i-4', 104, T, { sessionId: 's-4', configDir: '/u/two' }))
  machine.records.set(recordKey('/u/two', 400), 's-4')
  await w.register(registrationOf('i-5', 105, T, { sessionId: 's-5' }))
  machine.records.set(recordKey('/u/elsewhere', 500), 's-5')
  machine.records.set(recordKey('/u/installed', 501), 's-5')
  machine.gone.add(501)
  for (const pid of [103, 104, 105]) machine.gone.add(pid)
  w.clock.advance(FIRST)
  assert.deepEqual(liveness(w, 's-1', 's-2', 's-3', 's-4', 's-5'), [
    'blocked',
    'detached',
    'blocked',
    'blocked',
    'detached',
  ])
  machine.gone.add(300)
  w.clock.advance(EVERY)
  assert.deepEqual(liveness(w, 's-3', 's-4'), ['detached', 'blocked'])
})

test('a detached session with an unregistered process on it is blocked once that was seen for 10 s, counted anew once it is gone; the first check of a new generation reports it detached until then', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  machine.gone.add(101)
  w.clock.advance(FIRST)
  assert.deepEqual(liveness(w, 's-1'), ['detached'])
  machine.records.set(recordKey(CONFIG_DIR, 300), 's-1')
  w.clock.advance(UNREGISTERED_MS)
  assert.deepEqual(liveness(w, 's-1'), ['detached'], 'seen for 8 s')
  machine.gone.add(300)
  w.clock.advance(EVERY)
  machine.gone.delete(300)
  w.clock.advance(UNREGISTERED_MS)
  assert.deepEqual(liveness(w, 's-1'), ['detached'], 'gone in between')
  w.clock.advance(EVERY)
  assert.deepEqual(liveness(w, 's-1'), ['blocked'])
  machine.gone.add(300)
  w.clock.advance(EVERY)
  machine.gone.delete(300)
  await w.restart()
  assert.equal(await claimed(w, 'om_1', 's-1'), 'queued')
  assert.deepEqual(where(w, 'om_1'), ['queued', 'report'])
  w.clock.advance(FIRST)
  await w.idle()
  // Reported detached, so a resume is asked for, whose check counts the process at once.
  await until(() => where(w, 'om_1')[0] === 'rejected')
  assert.deepEqual(where(w, 'om_1'), ['rejected', 'blocked'])
  assert.deepEqual(machine.runs, [])
})

test("a session the core forgot is not reported, though its members' processes are read and the ended dropped; another agent's session is left alone", async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  w.via().sessions.forget('s-1')
  w.via().sessions.upsert({
    sessionId: 'o-1',
    agent: 'other',
    configDir: '/o',
    cwd: '/work',
    transcriptPath: '/o/t.jsonl',
    kind: 'terminal',
    name: null,
    capabilities: [],
  })
  machine.gone.add(101)
  w.clock.advance(FIRST)
  await w.idle()
  assert.deepEqual(liveness(w, 's-1', 'o-1'), ['attached', null])
  assert.deepEqual(w.stored().get(MEMBERS_KEY), { places: [], newest: [], configDirs: [CONFIG_DIR] })
})

test('a check that throws changes nothing and is logged; the next runs, reporting every session when the one that threw was to', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  w.clock.advance(FIRST)
  machine.gone.add(101)
  w.clock.advance(EVERY)
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  await w.restart()
  assert.equal(await claimed(w, 'om_1', 's-1'), 'queued')
  machine.breaks.add(102)
  w.clock.advance(FIRST)
  await w.idle()
  assert.match(JSON.stringify(w.lines('claude-code.check-failed')), new RegExp(BROKEN_READ))
  assert.deepEqual(where(w, 'om_1'), ['queued', 'report'])
  machine.breaks.delete(102)
  w.clock.advance(EVERY)
  await w.idle()
  assert.deepEqual(where(w, 'om_1'), ['queued', 'resume'], 'reported detached, and resumed')
  assert.equal(w.lines('claude-code.check-failed').length, 1)
  await until(() => w.clock.pending(WATCH_EVERY_MS) === 1)
  assert.deepEqual(
    machine.runs.map((run) => run.argv.slice(1)),
    [['--bg', '--resume', 's-1']],
  )
  w.clock.advance(WATCH_LIMIT_MS)
})

test('a generation disposed checks no more: the plugin turned off reports nothing of a process that ended', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.reload({ off: ['claude-code'] })
  machine.gone.add(101)
  w.clock.advance(FIRST + EVERY * 2)
  await w.idle()
  assert.deepEqual(liveness(w, 's-1'), ['attached'])
  assert.deepEqual(w.lines('claude-code.check-failed'), [])
})

test('a timer stopped before it started stops nothing', () => {
  new LivenessTimer({} as unknown as Generation).stop()
})

test("on its real ports the check reads Claude Code's records of an installed config dir: a record whose procStart is its process's start is a terminal on the session; a stale one, only where the starts compare", async (t) => {
  const dir = scratch(t, '/p')
  const configDir = join(dir, 'cc')
  mkdirSync(join(configDir, 'sessions'), { recursive: true })
  const record = join(configDir, 'sessions', `${String(process.pid)}.json`)
  const w = world(t, { installed: [configDir] }, [realRoot(dir, ['reach'])])
  await w.start()
  await w.register(registrationOf('i-1', process.pid, T))
  await w.register(registrationOf('i-1', process.pid, T, { sessionId: 's-2' }))
  writeFileSync(record, JSON.stringify({ sessionId: 's-1', procStart: 'Thu Jan  1 00:00:00 1970' }))
  w.clock.advance(FIRST)
  assert.deepEqual(liveness(w, 's-1', 's-2'), [process.platform === 'darwin' ? 'detached' : 'blocked', 'attached'])
  writeFileSync(record, JSON.stringify({ sessionId: 's-1', procStart: processStart(process.pid) }))
  w.clock.advance(UNREGISTERED_MS + EVERY)
  assert.deepEqual(liveness(w, 's-1'), ['blocked'])
})

test('a stopped bridge cancels its core’s timers: a wait the core counted is not left armed once it stopped', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.restart()
  assert.equal(await claimed(w, 'om_1', 's-1'), 'queued')
  assert.deepEqual(where(w, 'om_1'), ['queued', 'handover'])
  assert.equal(w.clock.pending(HOLDER_LIMIT_MS), 1, 'the wait counted')
  await w.forget()
  assert.equal(w.clock.pending(HOLDER_LIMIT_MS), 0, 'stopped, and the new store holds no wait')
})
