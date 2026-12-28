// The link to the bridge: registering, standing by and taking the session back, being replaced by a newer load, and
// what the status line says.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BridgeClient, type Transport } from '../src/client.ts'
import type { Kept } from '../src/host.ts'
import { Instance, LATE_HOOK_MS } from '../src/instance.ts'
import type { Identity } from '../src/link.ts'
import { type Activity, LIVENESS_CHECK_MS, POLL_HOLD_MS, type Registration, SESSIONS_PATH } from '../src/protocol.ts'
import { STATUS } from '../src/status.ts'
import type { ReferenceBridge } from '../e2e/bridge.ts'
import { CLOCK_START, FakeBridge, FakeClock, FakeHost, IDENTITY, referenceBridge, started } from './fakes.ts'

/** A transport that holds each registration's answer (or each request `matches` picks), after the bridge took it, until `release`. */
function holdingRegistrations(
  bridge: { transport: Transport },
  matches: (path: string) => boolean = (path) => path === SESSIONS_PATH,
): {
  transport: Transport
  release: () => void
  holding: () => boolean
} {
  let hold = false
  const waiting: (() => void)[] = []
  return {
    transport: async (request) => {
      if (!matches(request.path) || !hold) return bridge.transport(request)
      const answer = await bridge.transport(request)
      await new Promise<void>((resolve) => waiting.push(resolve))
      return answer
    },
    release: () => {
      hold = false
      for (const resolve of waiting.splice(0)) resolve()
    },
    holding: () => {
      hold = true
      return true
    },
  }
}

async function instanceOver(transport: Transport, host: FakeHost, identity: Identity = IDENTITY): Promise<Instance> {
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), identity, 's-1')
  instance.start()
  await host.clock.advance(0)
  return instance
}

test('a /clear while the registration is out registers the new id next, and only the new id is polled', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  const held = holdingRegistrations(bridge)
  held.holding()
  const instance = new Instance(host, new BridgeClient(held.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.sessionId),
    ['s-1'],
    'the registration of s-1 is out',
  )
  await instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  held.release()
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.sessionId),
    ['s-1', 's-2'],
  )
  assert.deepEqual(
    bridge.of('poll').map((seen) => seen.sessionId),
    ['s-2'],
  )
})

test('two moves while a registration is out end with the session the process is on registered and polled', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  const held = holdingRegistrations(bridge)
  const instance = await instanceOver(held.transport, host)
  held.holding()
  await instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  await instance.sessionEnded('clear', 's-2')
  instance.sessionBound({ id: 's-3' })
  held.release()
  await clock.advance(0)
  assert.equal(bridge.of('register').at(-1)?.body.sessionId, 's-3')
  const polled = bridge.of('poll').map((seen) => seen.sessionId)
  assert.equal(polled.at(-1), 's-3')
  assert.ok(!polled.includes('s-2'), 'the session passed through is never polled')
})

test('a session id that changed before this load heard of it is found when the next registration is made', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  host.sessionNow = 's-2'
  await instanceOver(bridge.transport, host)
  assert.deepEqual(
    bridge.of('register').map((seen) => [seen.body.sessionId, seen.body.fresh]),
    [['s-2', true]],
    'registered as a move to s-2, a use there',
  )
  assert.deepEqual(
    bridge.of('poll').map((seen) => seen.sessionId),
    ['s-2'],
  )
})

test('a state change while the registration is out is reported after it, so the bridge has the newer state', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  host.activityNow = { status: 'busy' }
  const bridge = new FakeBridge()
  const held = holdingRegistrations(bridge)
  held.holding()
  const instance = new Instance(host, new BridgeClient(held.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  host.activityNow = { status: 'idle' }
  instance.activityChanged(host.activityNow)
  held.release()
  await clock.advance(0)
  assert.deepEqual(bridge.of('register')[0]?.body.activity, { status: 'busy' })
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'activity', activity: { status: 'idle' } }])
})

test('one poll that got no answer does not say the bridge is down; the line says so from the second', async () => {
  const { clock, host, bridge } = await started((world) => {
    world.bridge.takeover = true
  })
  bridge.down = true
  bridge.send()
  await clock.advance(1000)
  assert.deepEqual(host.statuses, [STATUS.takenOver], 'the first failure is ridden out')
  bridge.down = false
  await clock.advance(1000)
  assert.deepEqual(host.statuses, [STATUS.takenOver])
  bridge.down = true
  bridge.send()
  await clock.advance(1000)
  await clock.advance(2000)
  assert.deepEqual(host.statuses, [STATUS.takenOver, STATUS.bridgeDown])
})

test('a poll that comes back from a loop that ended meanwhile changes nothing, failed or answered', async () => {
  const { clock, host, bridge, instance } = await started()
  await instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  const registrations = bridge.of('register').length
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(10_000)
  assert.equal(bridge.of('register').length, registrations, 'the old loop failing does not register again')
  assert.deepEqual(host.statuses, [STATUS.notTakenOver])
  assert.equal(bridge.held.length, 1, 'one loop, on s-2')
})

test('a bridge that asks for a registration right after taking one is at fault, and is asked with backoff', async () => {
  const { clock, host, bridge } = await started()
  for (const wait of [1000, 2000]) {
    bridge.answer({ kind: 'register' })
    await clock.advance(0)
    assert.deepEqual(clock.waiting(), [wait])
    await clock.advance(wait)
  }
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.equal(bridge.of('register').length, 3)
  assert.equal(host.lastStatus, STATUS.bridgeFaulty)
  assert.deepEqual(clock.waiting(), [4000])
})

test('a bridge restarted in the middle asks for a registration, which follows at once, with the use already adopted', async () => {
  const { clock, bridge } = await started()
  bridge.send()
  await clock.advance(1000)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('register').map((seen) => [seen.body.useSeq, seen.body.fresh]),
    [
      [1, true],
      [1, false],
    ],
  )
})

test('a poll answered `holder` to an instance standing by makes it register, rather than take the session', async () => {
  const { clock, bridge } = await started()
  bridge.answer({ kind: 'standby' })
  await clock.advance(0)
  assert.equal(bridge.of('poll').at(-1)?.body.role, 'standby')
  bridge.send()
  await clock.advance(0)
  assert.equal(bridge.of('register').length, 2)
  assert.equal(bridge.of('poll').at(-1)?.body.role, 'holder')
})

// --- who holds the session: the member used last (protocol rules 1 and 2) -------------------------------------------

interface Process {
  readonly host: FakeHost
  readonly instance: Instance
}

/** What `$.state` keeps for one process, shared by its loads. */
interface ProcessState {
  kept: Kept | undefined
}

interface Opening {
  readonly instanceId: string
  /** When the process started; by default as this load begins. */
  readonly startedAt?: number
  /** Whether the load came as the process entered the session (no prompt id yet), so that it is a use; by default so. */
  readonly enteredNow?: boolean
  readonly activity?: Activity
  /** Shared with the process's other loads. */
  readonly state?: ProcessState
  readonly session?: string
}

/** One load of the mod in the Claude Code process `pid`, on the shared clock, its first round run. */
async function open(clock: FakeClock, transport: Transport, pid: number, opening: Opening): Promise<Process> {
  const host = new FakeHost(clock)
  host.activityNow = opening.activity ?? { status: 'idle' }
  const state = opening.state
  if (state !== undefined) {
    host.kept = () => Promise.resolve(state.kept)
    host.keep = (value) => {
      state.kept = value
      return Promise.resolve()
    }
  }
  const identity = {
    ...IDENTITY,
    pid,
    instanceId: opening.instanceId,
    loadedAt: clock.now,
    startedAt: opening.startedAt ?? clock.now,
    enteredNow: opening.enteredNow ?? true,
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), identity, opening.session ?? 's-1')
  instance.start()
  await clock.advance(0)
  return { host, instance }
}

/** The requests of one kind an instance sent. */
function sent(bridge: ReferenceBridge, what: string, instanceId: string): number {
  return bridge.of(what).filter((entry) => (entry.body as { instanceId?: string }).instanceId === instanceId).length
}

/** The polls an instance sent as one standing by. */
function standbyPolls(bridge: ReferenceBridge, instanceId: string): number {
  return bridge.of('poll').filter((entry) => {
    const body = entry.body as { instanceId: string; role: string }
    return body.instanceId === instanceId && body.role === 'standby'
  }).length
}

function registrationsOf(bridge: ReferenceBridge, instanceId: string): Registration[] {
  return bridge.registrations.filter((read) => read.instanceId === instanceId)
}

/** Process a (pid 100) opened the session, then process b (pid 200) a second later; each has its `$.state`. */
async function twoProcesses(
  bridge: ReferenceBridge,
  clock: FakeClock,
): Promise<{ a: Process; b: Process; aState: ProcessState; bState: ProcessState }> {
  const aState: ProcessState = { kept: undefined }
  const bState: ProcessState = { kept: undefined }
  const a = await open(clock, bridge.transport, 100, { instanceId: 'i-a', state: aState })
  await clock.advance(1000)
  const b = await open(clock, bridge.transport, 200, { instanceId: 'i-b', state: bState })
  return { a, b, aState, bState }
}

test('a process opened later takes the session; the first stands by, polling as such, until the person types there', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a, b } = await twoProcesses(bridge, clock)
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  assert.equal(a.host.lastStatus, STATUS.standby)
  assert.equal(b.host.lastStatus, STATUS.takenOver)
  const polls = standbyPolls(bridge, 'i-a')
  a.instance.activityChanged({ status: 'busy' })
  await clock.advance(10 * 60_000)
  assert.equal(sent(bridge, 'register', 'i-a'), 1, 'a registers nothing on its own')
  const made = standbyPolls(bridge, 'i-a') - polls
  assert.ok(made >= 20 && made <= (10 * 60_000) / POLL_HOLD_MS + 1, `one standby poll out at a time, ${String(made)}`)

  void a.instance.promptSubmitted({ kind: 'composer' })
  a.instance.turnStarted('t-1', undefined, 'p-1')
  await clock.advance(0)
  const reclaimed = bridge.registrations.at(-1)
  assert.equal(reclaimed?.instanceId, 'i-a')
  assert.deepEqual(
    [reclaimed.usedAt, reclaimed.useSeq, reclaimed.fresh, reclaimed.observedAt],
    [clock.now, 2, true, clock.now],
    'it carries the use the person made',
  )
  assert.deepEqual(reclaimed.turn, { turnId: 't-1', promptId: 'p-1' }, 'the turn being started is in the registration')
  assert.equal(bridge.instanceOf('s-1'), 'i-a')
  assert.equal(a.host.lastStatus, STATUS.takenOver)
  assert.equal(b.host.lastStatus, STATUS.standby, 'b is told, and stands by in turn')
  assert.deepEqual(bridge.violations, [])
})

test('two processes left open never take the session from each other: only a prompt the person types counts', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a, b } = await twoProcesses(bridge, clock)
  const registrations = bridge.registrations.length
  await clock.advance(30 * 60_000)
  void a.instance.promptSubmitted({ kind: 'plugin' })
  void a.instance.promptSubmitted({ kind: 'task-notification' })
  void b.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.equal(bridge.registrations.length, registrations, 'a prompt from anyone but the person here takes nothing')
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  const used = bridge.events.flatMap((item) => (item.event.kind === 'used' ? [item.event] : []))
  assert.deepEqual(
    used.map((event) => [event.usedAt, event.useSeq]),
    [[clock.now, 2]],
    'the holder tells the bridge of the use, which adopts it',
  )

  await clock.advance(1000)
  void a.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.equal(bridge.instanceOf('s-1'), 'i-a', 'used after b was')
  assert.equal(b.host.lastStatus, STATUS.standby)
  assert.deepEqual(
    bridge.registrations.slice(registrations).map((read) => read.instanceId),
    ['i-a'],
    'b knows its use was adopted, and does not register it again',
  )
  await clock.advance(30 * 60_000)
  assert.equal(bridge.registrations.length, registrations + 1, 'and then it stays put')
  assert.deepEqual(bridge.violations, [])
})

test('two processes used within milliseconds: the use the bridge hears last takes the session, and that settles it', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a, b } = await twoProcesses(bridge, clock)
  void a.instance.promptSubmitted({ kind: 'composer' })
  clock.now += 10
  void b.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  // b's `used` event takes fewer steps than a's registration, and arrives first: a, heard last, holds. Ordered by
  // arrival, not by use, within the moment it takes a report to arrive (docs/limits.md, item 3).
  assert.deepEqual(
    bridge.log.filter((entry) => entry.what === 'register' || entry.what === 'events').map((entry) => entry.what),
    ['register', 'register', 'events', 'register'],
  )
  assert.equal(bridge.instanceOf('s-1'), 'i-a')
  assert.equal(b.host.lastStatus, STATUS.standby)
  const registrations = bridge.registrations.length
  await clock.advance(30 * 60_000)
  assert.equal(bridge.registrations.length, registrations, 'nobody registers again')
  assert.deepEqual(bridge.violations, [])
})

test('the holder used again after another took the session: its use is not adopted, and it registers and takes it back', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const a = await open(clock, bridge.transport, 100, { instanceId: 'i-a' })
  await clock.advance(1000)
  // b does not hear the answers to its polls until released: it believes it holds the session while a takes it.
  const late = holdingRegistrations(bridge, (path) => path.endsWith('/poll'))
  const b = await open(clock, late.transport, 200, { instanceId: 'i-b' })
  late.holding()
  bridge.cutHeld()
  await clock.advance(0)
  await clock.advance(1000)
  void a.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.equal(bridge.instanceOf('s-1'), 'i-a')
  clock.now += 10
  void b.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.equal(bridge.instanceOf('s-1'), 'i-b', 'typed in last, it holds')
  const last = registrationsOf(bridge, 'i-b').at(-1)
  assert.deepEqual([last?.fresh, last?.useSeq], [true, 2])
  late.release()
  await clock.advance(60_000)
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  assert.equal(a.host.lastStatus, STATUS.standby)
  assert.deepEqual(bridge.violations, [])
})

test('the answer `standby` lost on the way: the instance registers with the use already adopted, and stands by', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  let lose = true
  const lossy: Transport = async (request) => {
    const answer = await bridge.transport(request)
    if (lose && request.path.endsWith('/poll') && answer.text.includes('"standby"')) {
      lose = false
      throw new Error('socket hang up')
    }
    return answer
  }
  const a = await open(clock, lossy, 100, { instanceId: 'i-a' })
  await clock.advance(1000)
  await open(clock, bridge.transport, 200, { instanceId: 'i-b' })
  await clock.advance(60_000)
  assert.equal(lose, false, 'the answer was lost')
  assert.equal(bridge.instanceOf('s-1'), 'i-b', 'nobody typed in a: it does not take the session back')
  assert.deepEqual(
    registrationsOf(bridge, 'i-a').map((read) => [read.usedAt, read.fresh]),
    [
      [CLOCK_START, true],
      [CLOCK_START, false],
    ],
  )
  assert.equal(a.host.lastStatus, STATUS.standby)
  assert.deepEqual(bridge.violations, [])
})

test('an instance between rounds when another process opens the session registers after it, and stands by', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const a = await open(clock, bridge.transport, 100, { instanceId: 'i-a' })
  bridge.faults.refusePolls = true
  bridge.cutHeld()
  await clock.advance(0)
  bridge.faults.refusePolls = false
  await clock.advance(1)
  await open(clock, bridge.transport, 200, { instanceId: 'i-b' })
  await clock.advance(60_000)
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  assert.equal(a.host.lastStatus, STATUS.standby)
  assert.deepEqual(bridge.violations, [])
})

test('the holder’s mod turned off hands the session back at once; turned on again, it regains it by its earlier use', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a, b, bState } = await twoProcesses(bridge, clock)
  await b.instance.sessionEnded('unload', 's-1')
  await clock.advance(0)
  assert.equal(bridge.instanceOf('s-1'), 'i-a', 'b left: a, used last of those left, holds')
  assert.equal(registrationsOf(bridge, 'i-a').at(-1)?.fresh, false, 'a was chosen, not used')
  assert.equal(a.host.lastStatus, STATUS.takenOver)

  await clock.advance(5 * 60_000)
  const again = await open(clock, bridge.transport, 200, { instanceId: 'i-b2', state: bState })
  assert.deepEqual(
    registrationsOf(bridge, 'i-b2').map((read) => [read.usedAt, read.fresh]),
    [[CLOCK_START + 1000, false]],
    'turning the mod on is no use: it registers the use it had',
  )
  assert.equal(bridge.instanceOf('s-1'), 'i-b2', 'b was used after a')
  assert.equal(again.host.lastStatus, STATUS.takenOver)
  assert.deepEqual(bridge.violations, [])
})

test('once the holding process is gone, a member standing by gets the session within LIVENESS_CHECK_MS', async () => {
  const clock = new FakeClock()
  const gone = new Set<number>()
  const bridge = referenceBridge(clock, { gone })
  const a = await open(clock, bridge.transport, 100, { instanceId: 'i-a' })
  await clock.advance(1000)
  const exits: Transport = (request) =>
    gone.has(200) ? Promise.reject(new Error('the process is gone')) : bridge.transport(request)
  await open(clock, exits, 200, { instanceId: 'i-b' })
  await clock.advance(5 * 60_000)
  assert.equal(bridge.instanceOf('s-1'), 'i-b', 'while it runs, never')
  gone.add(200)
  await clock.advance(LIVENESS_CHECK_MS)
  assert.equal(bridge.instanceOf('s-1'), 'i-a')
  assert.equal(registrationsOf(bridge, 'i-a').at(-1)?.usedAt, CLOCK_START, 'nobody typed: the time it had')
  assert.equal(a.host.lastStatus, STATUS.takenOver)
  assert.deepEqual(bridge.violations, [])
})

test('a holder that moves to another session hands this one back at once', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a, b } = await twoProcesses(bridge, clock)
  await b.instance.sessionEnded('resume', 's-1')
  b.instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  assert.equal(bridge.instanceOf('s-2'), 'i-b')
  assert.equal(bridge.instanceOf('s-1'), 'i-a')
  assert.equal(a.host.lastStatus, STATUS.takenOver)
  assert.deepEqual(bridge.violations, [])
})

test('a bridge restarted without its store asks everyone to register; the process used last still ends up holding', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a } = await twoProcesses(bridge, clock)
  bridge.forget()
  await clock.advance(60_000)
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  assert.equal(a.host.lastStatus, STATUS.standby)
  const registrations = bridge.registrations.length
  await clock.advance(10 * 60_000)
  assert.equal(bridge.registrations.length, registrations)
  assert.deepEqual(bridge.violations, [])
})

test('a /clear while standing by registers the new session; the holder keeps the old one', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a } = await twoProcesses(bridge, clock)
  await a.instance.sessionEnded('clear', 's-1')
  a.instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  const last = bridge.registrations.at(-1)
  assert.deepEqual([last?.instanceId, last?.sessionId], ['i-a', 's-2'])
  assert.equal(bridge.instanceOf('s-2'), 'i-a')
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  assert.deepEqual(bridge.violations, [])
})

test('what an instance held when another took the session is not run when it takes it back: the bridge lists it again', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const a = await open(clock, bridge.transport, 100, { instanceId: 'i-a', activity: { status: 'busy' } })
  a.instance.turnStarted('t-1', undefined, 'p-1')
  bridge.enqueue('s-1', { kind: 'slash', id: 'c-1', name: 'cost', args: '' })
  await clock.advance(1000)
  await open(clock, bridge.transport, 200, {
    instanceId: 'i-b',
    activity: { status: 'waiting', waitingFor: 'permission prompt' },
  })
  a.host.activityNow = { status: 'idle' }
  a.instance.activityChanged(a.host.activityNow)
  await clock.advance(0)
  assert.deepEqual(a.host.commands, [], 'a dropped what it held when it stood by')
  void a.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.equal(bridge.instanceOf('s-1'), 'i-a')
  assert.deepEqual(a.host.commands, ['/cost'], 'listed to a again by the bridge, as one not confirmed')
  const starts = bridge.of('start').map((entry) => entry.body as { instanceId: string; decision: string })
  assert.deepEqual(
    starts.map((start) => [start.instanceId, start.decision]),
    [['i-a', 'execute']],
  )
  assert.deepEqual(bridge.violations, [])
})

test('replaced by a newer load of the mod in its own process, it ends quietly and never registers again', async () => {
  const { clock, host, bridge, instance } = await started()
  const kept = host.keptValue
  if (kept !== undefined) host.keptValue = { ...kept, loadSeq: kept.loadSeq + 1 }
  bridge.answer({ kind: 'replaced' })
  await clock.advance(60_000)
  await instance.promptSubmitted({ kind: 'composer' })
  assert.equal(host.keptValue?.useSeq, 2, 'a use it hears is kept, for the newer load to find')
  await instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(60_000)
  assert.equal(bridge.of('poll').length, 1)
  assert.equal(bridge.of('register').length, 1)
  assert.deepEqual(host.statuses, [STATUS.notTakenOver])
})

test('a use only the old load heard, kept as its prompt hook ended, is registered by the new load within LATE_HOOK_MS', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a, aState } = await twoProcesses(bridge, clock)
  await clock.advance(60_000)
  await open(clock, bridge.transport, 100, { instanceId: 'i-a2', state: aState, startedAt: CLOCK_START })
  // The old load's requests no longer go (measured: its work outside hooks stops when the new load begins).
  await a.instance.promptSubmitted({ kind: 'composer' })
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  await clock.advance(LATE_HOOK_MS)
  const found = registrationsOf(bridge, 'i-a2').at(-1)
  assert.deepEqual([found?.useSeq, found?.fresh, found?.observedAt], [2, true, clock.now - LATE_HOOK_MS])
  assert.equal(bridge.instanceOf('s-1'), 'i-a2')
  assert.deepEqual(bridge.violations, [])
})

test('LATE_HOOK_MS after a reload, a holder reports a use only its old load heard as its own; with none, nothing goes', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { b, aState, bState } = await twoProcesses(bridge, clock)
  await clock.advance(60_000)
  await open(clock, bridge.transport, 100, { instanceId: 'i-a2', state: aState, startedAt: CLOCK_START })
  await open(clock, bridge.transport, 200, { instanceId: 'i-b2', state: bState, startedAt: CLOCK_START })
  await b.instance.promptSubmitted({ kind: 'composer' })
  const before = [sent(bridge, 'poll', 'i-a2'), sent(bridge, 'poll', 'i-b2'), sent(bridge, 'register', 'i-b2')]
  const eventsBefore = bridge.of('events').length
  await clock.advance(LATE_HOOK_MS)
  const reported = bridge
    .of('events')
    .slice(eventsBefore)
    .flatMap((entry) => entry.body as { kind: string; useSeq?: number }[])
    .filter((event) => event.kind === 'used')
  assert.deepEqual(
    reported.map((event) => event.useSeq),
    [2],
    'the holder’s new load reports it in its events',
  )
  assert.deepEqual(
    [sent(bridge, 'poll', 'i-a2'), sent(bridge, 'poll', 'i-b2'), sent(bridge, 'register', 'i-b2')],
    before,
    'no poll given up for another, no registration',
  )
  assert.equal(bridge.instanceOf('s-1'), 'i-b2')
  assert.deepEqual(bridge.violations, [])
})

test('a reload changes nobody’s role: the new load goes on with the use kept, and the old one is replaced', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { aState, bState } = await twoProcesses(bridge, clock)
  await clock.advance(60_000)
  const aNew = await open(clock, bridge.transport, 100, { instanceId: 'i-a2', state: aState, startedAt: CLOCK_START })
  const bNew = await open(clock, bridge.transport, 200, { instanceId: 'i-b2', state: bState, startedAt: CLOCK_START })
  await clock.advance(60_000)
  assert.equal(bridge.instanceOf('s-1'), 'i-b2', 'b held, and its new load holds')
  assert.equal(aNew.host.lastStatus, STATUS.standby)
  assert.equal(bNew.host.lastStatus, STATUS.takenOver)
  assert.deepEqual(
    [...registrationsOf(bridge, 'i-a2'), ...registrationsOf(bridge, 'i-b2')].map((read) => [read.fresh, read.useSeq]),
    [
      [false, 1],
      [false, 1],
    ],
    'a reload is no use',
  )
  const loads = (instanceId: string): number => registrationsOf(bridge, instanceId)[0]?.loadSeq ?? 0
  assert.ok(loads('i-a2') > loads('i-a') && loads('i-b2') > loads('i-b'), 'each new load comes after its old one')
  assert.equal(sent(bridge, 'register', 'i-a'), 1, 'the old loads say nothing more')
  assert.equal(sent(bridge, 'register', 'i-b'), 1)
  assert.deepEqual(bridge.violations, [])
})

test('the old load of a reload that registers after the new one is replaced, and ends without a word', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const state: ProcessState = { kept: undefined }
  let letGo = (): void => undefined
  const gate = new Promise<void>((resolve) => {
    letGo = resolve
  })
  const late: Transport = async (request) => {
    if (request.path === SESSIONS_PATH) await gate
    return bridge.transport(request)
  }
  const old = await open(clock, late, 100, { instanceId: 'i-old', state })
  await clock.advance(500)
  const fresh = await open(clock, bridge.transport, 100, { instanceId: 'i-new', state, startedAt: CLOCK_START })
  letGo()
  await clock.advance(60_000)
  assert.equal(bridge.instanceOf('s-1'), 'i-new')
  assert.deepEqual(old.host.statuses, [], "the old load says nothing: the line is the new one's")
  assert.equal(sent(bridge, 'poll', 'i-old'), 0)
  assert.equal(fresh.host.lastStatus, STATUS.takenOver)
  assert.deepEqual(bridge.violations, [])
})

test('a reload while a command is held: the new load takes the session, and the held command runs there, once', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const state: ProcessState = { kept: undefined }
  const old = await open(clock, bridge.transport, 100, { instanceId: 'i-old', activity: { status: 'busy' }, state })
  old.instance.turnStarted('t-1', undefined, 'p-1')
  bridge.enqueue('s-1', { kind: 'slash', id: 'c-1', name: 'cost', args: '' })
  await clock.advance(1000)
  const fresh = await open(clock, bridge.transport, 100, { instanceId: 'i-new', state, startedAt: CLOCK_START })
  old.host.activityNow = { status: 'idle' }
  old.instance.activityChanged(old.host.activityNow)
  await clock.advance(60_000)
  assert.equal(bridge.instanceOf('s-1'), 'i-new')
  assert.deepEqual(old.host.commands, [])
  assert.deepEqual(fresh.host.commands, ['/cost'])
  const starts = bridge.of('start').map((entry) => entry.body as { instanceId: string; decision: string })
  assert.deepEqual(
    starts.map((start) => [start.instanceId, start.decision]),
    [['i-new', 'execute']],
  )
  assert.deepEqual(bridge.violations, [])
})

test('a first load made by a command is no use: turned on in a process open long since, it stands by', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  await clock.advance(10 * 60_000)
  await open(clock, bridge.transport, 200, { instanceId: 'i-b' })
  await clock.advance(1000)
  const startedAt = CLOCK_START
  const a = await open(clock, bridge.transport, 100, { instanceId: 'i-a', startedAt, enteredNow: false })
  assert.deepEqual(
    registrationsOf(bridge, 'i-a').map((read) => [read.usedAt, read.fresh]),
    [[startedAt, false]],
    'the process start stands for when it opened the session',
  )
  assert.equal(bridge.instanceOf('s-1'), 'i-b')
  assert.equal(a.host.lastStatus, STATUS.standby)
  assert.deepEqual(bridge.violations, [])
})

test('a terminal whose clock is behind still takes the session when the person types there', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a } = await twoProcesses(bridge, clock)
  const behind = 30_000
  a.host.now = () => clock.now - behind
  await clock.advance(1000)
  void a.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.ok((registrationsOf(bridge, 'i-a').at(-1)?.usedAt ?? 0) < CLOCK_START + 1000, 'it reports an earlier time')
  assert.equal(bridge.instanceOf('s-1'), 'i-a', 'used on the spot, it takes the session all the same')
  assert.deepEqual(bridge.violations, [])
})

test('a /resume typed here into a session another process holds is a use of this process: it takes the session', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const a = await open(clock, bridge.transport, 100, { instanceId: 'i-a' })
  const b = await open(clock, bridge.transport, 200, { instanceId: 'i-b', session: 's-9' })
  void b.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(1000)
  await a.instance.sessionEnded('resume', 's-1')
  a.instance.sessionBound({ id: 's-9' })
  await clock.advance(0)
  assert.equal(bridge.instanceOf('s-9'), 'i-a', 'moved there by the person, after b was last used')
  assert.equal(b.host.lastStatus, STATUS.standby)
  assert.deepEqual(bridge.violations, [])
})

test('a prompt typed while this instance holds the session is reported as a use, and registers nothing', async () => {
  const { clock, bridge, instance } = await started()
  void instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.equal(bridge.of('register').length, 1)
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'used', usedAt: clock.now, useSeq: 2 }])
  assert.equal(bridge.of('poll').length, 1, 'the loop goes on as it was')
})

test('a use the bridge did not adopt from the instance that thought it held is registered as fresh', async () => {
  const { clock, bridge, instance } = await started((world) => {
    world.bridge.adoptUses = false
  })
  void instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  const last = bridge.of('register').at(-1)?.body
  assert.deepEqual([last?.useSeq, last?.fresh, last?.observedAt], [2, true, clock.now])
})

test('/feishu typed by hand goes to the bridge only once the use it is was adopted', async () => {
  for (const adopt of [true, false]) {
    const { bridge, instance } = await started((world) => {
      world.bridge.adoptUses = adopt
    })
    await instance.terminalCommand('status', true)
    const order = bridge.seen
      .map((seen) => seen.path)
      .filter((path) => ['events', 'register', 'terminal'].includes(path))
    assert.deepEqual(order, adopt ? ['register', 'events', 'terminal'] : ['register', 'events', 'register', 'terminal'])
  }
})

test('a poll answered `standby` counts as the bridge answering: the next failure backs off from the start', async () => {
  const { clock, bridge } = await started()
  bridge.down = true
  bridge.send()
  await clock.advance(0)
  bridge.down = false
  await clock.advance(1000)
  bridge.answer({ kind: 'standby' })
  await clock.advance(0)
  bridge.answer({ kind: 'nonsense' })
  await clock.advance(0)
  assert.deepEqual(clock.waiting(), [1000])
})

test('a stopped instance takes no notice of a registration answered after it stopped, and tells the bridge it left', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  const held = holdingRegistrations(bridge)
  held.holding()
  const instance = new Instance(host, new BridgeClient(held.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  await instance.sessionEnded('unload', 's-1')
  held.release()
  await clock.advance(60_000)
  assert.equal(bridge.of('poll').length, 0)
  assert.deepEqual(
    bridge.of('leave').map((seen) => [seen.sessionId, seen.instanceId]),
    [['s-1', IDENTITY.instanceId]],
  )
  assert.deepEqual(host.statuses, [])
})

test('the leave goes before the session.end event, and a leave that fails is logged', async () => {
  const { bridge, host, instance } = await started()
  bridge.down = true
  await instance.sessionEnded('unload', 's-1')
  assert.ok(host.debugLines.some((line) => line.startsWith('the leave of s-1 got no answer: ')))
  const second = await started()
  await second.instance.sessionEnded('unload', 's-1')
  const order = second.bridge.seen.map((seen) => seen.path).filter((path) => path === 'leave' || path === 'events')
  assert.deepEqual(order, ['leave', 'events'])
})

test('once the mod is off, a /clear registers nothing', async () => {
  const { clock, bridge, instance } = await started()
  await instance.sessionEnded('unload', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(60_000)
  assert.equal(bridge.of('register').length, 1)
})

test('a prompt typed while the bridge is away tries to take the session back, logs why it could not, and keeps trying', async () => {
  const { clock, host, bridge, instance } = await started()
  bridge.answer({ kind: 'standby' })
  await clock.advance(0)
  bridge.down = true
  void instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.ok(host.debugLines.some((line) => line.startsWith('taking the session back: ')))
  bridge.down = false
  await clock.advance(5000)
  const last = bridge.of('register').at(-1)?.body
  assert.deepEqual([last?.usedAt, last?.fresh], [CLOCK_START, true])
  assert.equal(host.lastStatus, STATUS.notTakenOver)
})

test('a standby poll answered after its instance took the session back changes nothing', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { a } = await twoProcesses(bridge, clock)
  await clock.advance(POLL_HOLD_MS / 2)
  void a.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  assert.equal(bridge.instanceOf('s-1'), 'i-a')
  const standbys = standbyPolls(bridge, 'i-a')
  const taken = a.host.statuses.length
  await clock.advance(POLL_HOLD_MS)
  assert.equal(standbyPolls(bridge, 'i-a'), standbys, 'the standby poll that was out is the last one')
  assert.deepEqual(a.host.statuses.slice(taken - 1), [STATUS.takenOver], 'its late answer did not say otherwise')
  assert.deepEqual(bridge.violations, [])
})

test('a prompt typed after the clock went back is reported with the time of the use before it, and the next count', async () => {
  const clock = new FakeClock()
  const bridge = referenceBridge(clock)
  const { b } = await twoProcesses(bridge, clock)
  await clock.advance(1000)
  void b.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  const first = clock.now
  clock.now -= 5000
  void b.instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  const used = bridge.events.flatMap((item) => (item.event.kind === 'used' ? [item.event] : []))
  assert.deepEqual(
    used.map((event) => [event.usedAt, event.useSeq]),
    [
      [first, 2],
      [first, 3],
    ],
  )
  assert.deepEqual(bridge.violations, [])
})

test('turned off while a `standby` answer is being taken: no request after the leave (stopped is final)', async () => {
  const { clock, host, bridge, instance } = await started()
  let release: (() => void) | undefined
  const kept = host.kept.bind(host)
  host.kept = () =>
    new Promise<Kept | undefined>((resolve) => {
      release = () => {
        host.kept = kept
        resolve(host.keptValue)
      }
    })
  void instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  bridge.answer({ kind: 'standby' })
  await clock.advance(0)
  const ended = instance.sessionEnded('unload', 's-1')
  await clock.advance(0)
  const seen = bridge.seen.length
  const shown = host.statuses.length
  release?.()
  await ended
  await clock.advance(60_000)
  assert.deepEqual(
    bridge.seen.slice(seen).map((each) => each.path),
    [],
  )
  assert.ok(!host.statuses.slice(shown).includes(STATUS.standby), 'no role shown after the leave')
})

test('turned off while a registration’s answer is being taken: it settles into no role, and sends nothing more', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  const held = holdingRegistrations(bridge)
  held.holding()
  const instance = new Instance(host, new BridgeClient(held.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  void instance.sessionEnded('unload', 's-1')
  held.release()
  await clock.advance(60_000)
  assert.deepEqual(
    bridge.seen.map((each) => each.path),
    ['hello', 'register', 'leave'],
  )
  assert.ok(!host.statuses.includes(STATUS.notTakenOver), 'the registration is not taken as the holder’s')
})

test('turned off while a registration’s answer waits for a use being counted: it takes no role (stopped is final)', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  const held = holdingRegistrations(bridge)
  held.holding()
  const instance = new Instance(host, new BridgeClient(held.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  let release: (() => void) | undefined
  const kept = host.kept.bind(host)
  host.kept = () =>
    new Promise<Kept | undefined>((resolve) => {
      release = () => {
        host.kept = kept
        resolve(host.keptValue)
      }
    })
  void instance.promptSubmitted({ kind: 'composer' })
  held.release()
  await clock.advance(0)
  const ended = instance.sessionEnded('unload', 's-1')
  const shown = host.statuses.length
  release?.()
  await ended
  await clock.advance(60_000)
  assert.deepEqual(host.statuses.slice(shown), [], 'no role shown after the leave')
  assert.deepEqual(
    bridge.seen.map((each) => each.path),
    ['hello', 'register', 'leave'],
  )
})

test('a registration answered `standby` right after a refused one, then asked for again: it backs off', async () => {
  const { clock, bridge } = await started()
  bridge.send()
  await clock.advance(1000)
  const registrations = (): number => bridge.of('register').length
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  bridge.registerAnswers.push({ kind: 'standby', usedAt: 0 })
  await clock.advance(1000)
  const before = registrations()
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.equal(registrations(), before, 'the holder’s registration and this one both count: not at once')
})

test('the first registration answered `standby`, then asked for again (a handover): it registers again at once', async () => {
  const { clock, bridge } = await started(({ bridge: fake }) => {
    fake.registerAnswers.push({ kind: 'standby', usedAt: 0 })
  })
  assert.deepEqual(
    bridge.of('register').map((seen) => seen.body.sessionId),
    ['s-1'],
    'registered once, and polling as a standby',
  )
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.equal(bridge.of('register').length, 2, 'asked once after its first registration: at once')
})

test('a poll answered `standby` starts the count of registrations asked for again afresh', async () => {
  const { clock, bridge } = await started()
  bridge.send()
  await clock.advance(1000)
  const registrations = (): number => bridge.of('register').length
  bridge.registerAnswers.push({ kind: 'standby', usedAt: 0 }, { kind: 'standby', usedAt: 0 })
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  bridge.answer({ kind: 'standby' })
  await clock.advance(1000)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  const before = registrations()
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.equal(registrations(), before + 1, 'once after the standby poll: at once')
})

test('asked to register again right after each registration: from the second time it backs off, 1, 2, 4 s', async () => {
  const { clock, bridge } = await started()
  bridge.send()
  await clock.advance(1000)
  const registrations = (): number => bridge.of('register').length
  bridge.registerAnswers.push(...Array.from({ length: 20 }, () => ({ kind: 'standby', usedAt: 0 })))
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  const before = registrations()
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.equal(registrations(), before, 'not at once')
  await clock.advance(1000)
  assert.equal(registrations(), before + 1, 'after a second')
})

test('a registration answered `unverified` is retried with the backoff, and the line says why', async () => {
  const { clock, host, bridge } = await started()
  bridge.send()
  await clock.advance(1000)
  bridge.registerAnswers.push({ kind: 'unverified' }, { kind: 'unverified' })
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.equal(host.lastStatus, STATUS.unverified)
  const registrations = bridge.of('register').length
  await clock.advance(999)
  assert.equal(bridge.of('register').length, registrations, 'not before the backoff')
  await clock.advance(1)
  assert.equal(bridge.of('register').length, registrations + 1)
  await clock.advance(2000)
  assert.equal(host.lastStatus, STATUS.notTakenOver, 'registered at last')
})

test('a use counted by another load and not yet reported, then a poll answered `standby`: the next round registers it', async () => {
  const { clock, host, bridge } = await started()
  const kept = host.keptValue
  if (kept === undefined) throw new Error('nothing kept')
  // An older load's prompt hook, still running after the reload, counted a use this load never heard of.
  host.keptValue = { ...kept, useSeq: kept.useSeq + 1, usedAt: clock.now, observedAt: clock.now }
  bridge.answer({ kind: 'standby' })
  await clock.advance(0)
  const last = bridge.of('register').at(-1)?.body
  assert.deepEqual([last?.useSeq, last?.fresh], [kept.useSeq + 1, true])
})

test('a holder used while its poll is answered `standby`: the use is registered, and takes the session back', async () => {
  // The holder's events are held up before they reach the bridge, so its use stays not adopted.
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = referenceBridge(clock)
  const transport: Transport = async (request) => {
    if (request.path.endsWith('/events')) await held
    return bridge.transport(request)
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(1000)
  void instance.promptSubmitted({ kind: 'composer' })
  await clock.advance(0)
  // Another terminal opens the session: the bridge hands it over, and answers the first one's poll `standby`.
  const other: Registration = {
    ...bridge.registrations[0],
    instanceId: 'i-other',
    pid: 2,
    usedAt: clock.now,
    observedAt: clock.now,
    loadSeq: clock.now,
  } as Registration
  await bridge.transport({
    path: SESSIONS_PATH,
    body: JSON.stringify(other),
    headers: { authorization: 'Bearer tok' },
    timeoutMs: 0,
  })
  await clock.advance(3000)
  const again = bridge.registrations.filter((read) => read.instanceId === IDENTITY.instanceId && read.useSeq === 2)
  assert.ok(again.length >= 1, 'the use is registered')
  assert.equal(bridge.instanceOf('s-1'), IDENTITY.instanceId, 'the terminal used last holds')
  release()
  await clock.advance(30_000)
  assert.deepEqual(bridge.violations, [])
})
