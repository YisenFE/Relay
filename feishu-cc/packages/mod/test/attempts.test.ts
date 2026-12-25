// A message from Feishu caught by a /clear while its start is out, through the mod and the reference bridge: whichever
// way the start goes, the message never runs in the new session; it is queued again, as a new attempt with a new id, on
// the session it was sent to, and runs once there when a process is back on it (protocol rules 5 to 8).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReferenceBridge } from '../e2e/bridge.ts'
import { BridgeClient, type HttpAnswer, type HttpRequest, type Transport } from '../src/client.ts'
import { Instance } from '../src/instance.ts'
import { POLL_HOLD_MS } from '../src/protocol.ts'
import { FakeClock, FakeHost, IDENTITY, referenceBridge } from './fakes.ts'

/** What happens to the first start: answered after the /clear, lost before the bridge, or taken and its answer lost. */
type FirstStart = 'answered late' | 'lost before' | 'answer lost'

interface World {
  readonly clock: FakeClock
  readonly host: FakeHost
  readonly bridge: ReferenceBridge
  readonly instance: Instance
  /** Resolves once the first start is out and was dealt with as `FirstStart` says, except for its late answer. */
  readonly startOut: Promise<void>
  /** Lets the late answer of the first start through. */
  readonly answer: () => void
}

function isStart(request: HttpRequest): boolean {
  return request.path.endsWith('/start')
}

/** A transport to `bridge` that treats the first start as `first` says. */
function firstStartTransport(
  bridge: ReferenceBridge,
  first: FirstStart,
): Pick<World, 'startOut' | 'answer'> & {
  transport: Transport
} {
  let seen = false
  let out: () => void = () => undefined
  let release: () => void = () => undefined
  const startOut = new Promise<void>((resolve) => {
    out = resolve
  })
  const answered = new Promise<void>((resolve) => {
    release = resolve
  })
  const transport = async (request: HttpRequest): Promise<HttpAnswer> => {
    if (!isStart(request) || seen) return bridge.transport(request)
    seen = true
    out()
    if (first === 'lost before') throw new Error('socket hang up')
    const answer = await bridge.transport(request)
    if (first === 'answer lost') throw new Error('socket hang up')
    await answered
    return answer
  }
  return { transport, startOut, answer: release }
}

async function world(first: FirstStart): Promise<World> {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = referenceBridge(clock)
  const { transport, startOut, answer } = firstStartTransport(bridge, first)
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  return { clock, host, bridge, instance, startOut, answer }
}

async function clearWhileStarting(first: FirstStart): Promise<World> {
  const w = await world(first)
  w.bridge.enqueue('s-1', { kind: 'submit', id: 'c-1', text: 'hello' })
  await w.startOut
  await w.instance.sessionEnded('clear', 's-1')
  w.instance.sessionBound({ id: 's-2' })
  await w.clock.advance(0)
  w.answer()
  await w.clock.advance(60_000)
  return w
}

/**
 * Not run in s-2: a new attempt waits on s-1, where nobody is; a /resume back runs it once, reported. Nothing spins
 * meanwhile: one held poll at a time.
 */
async function assertRanOnceBackInItsSession(w: World): Promise<void> {
  assert.deepEqual(w.host.submitted, [], 'not run in the session moved to')
  const attempt = w.bridge.latestOf('c-1') ?? ''
  assert.notEqual(attempt, 'c-1', 'queued again as a new attempt')
  assert.deepEqual([w.bridge.sessionOf(attempt), w.bridge.stateOf(attempt)], ['s-1', 'sent'], 'where it was sent')
  assert.equal(w.bridge.instanceOf('s-2'), IDENTITY.instanceId)
  const polls = w.bridge.of('poll').length
  await w.clock.advance(10 * 60_000)
  assert.ok(w.bridge.of('poll').length - polls <= (10 * 60_000) / POLL_HOLD_MS + 2, 'no polls in a tight loop')
  await move(w, 's-2', 's-1', 'resume')
  await w.clock.advance(60_000)
  assert.deepEqual(w.host.submitted, ['hello'], 'run once, back in s-1')
  assert.deepEqual(w.bridge.resultOf('c-1'), { outcome: 'accepted' }, 'and reported')
  assert.deepEqual(w.bridge.violations, [])
}

test('a /clear while the start is out, answered `execute` after it: `sessionLeft`, and the new attempt waits in s-1', async () => {
  const w = await clearWhileStarting('answered late')
  assert.ok(
    w.bridge
      .of('done')
      .some((entry) => (entry.body as { result: { outcome: string } }).result.outcome === 'sessionLeft'),
    'the first attempt was answered `execute` and reported as not run',
  )
  await assertRanOnceBackInItsSession(w)
})

test('a /clear while the start never reached the bridge: a new attempt waits in s-1, and runs once there', async () => {
  const w = await clearWhileStarting('lost before')
  await assertRanOnceBackInItsSession(w)
})

test('a /clear while the bridge took the start and its answer was lost: a new attempt waits in s-1, runs once there', async () => {
  const w = await clearWhileStarting('answer lost')
  assert.equal(w.bridge.stateOf('c-1'), 'replaced', 'the first attempt does not stay confirmed for good')
  await assertRanOnceBackInItsSession(w)
})

async function move(w: World, from: string, to: string, reason: 'clear' | 'resume'): Promise<void> {
  await w.instance.sessionEnded(reason, from)
  w.instance.sessionBound({ id: to })
  await w.clock.advance(0)
}

test('a /resume away while the start is lost, voided after it, and a /resume back: the message runs once', async () => {
  const w = await world('lost before')
  w.bridge.enqueue('s-1', { kind: 'submit', id: 'c-1', text: 'hello' })
  await w.startOut
  await move(w, 's-1', 's-9', 'resume')
  await w.clock.advance(60_000)
  assert.deepEqual(w.host.submitted, [], 'not run in s-9')
  await move(w, 's-9', 's-1', 'resume')
  await w.clock.advance(60_000)
  assert.deepEqual(w.host.submitted, ['hello'], 'run once, back in s-1')
  assert.deepEqual(w.bridge.resultOf('c-1'), { outcome: 'accepted' })
  assert.deepEqual(w.bridge.violations, [])
  const polls = w.bridge.of('poll').length
  await w.clock.advance(10 * 60_000)
  assert.ok(w.bridge.of('poll').length - polls <= (10 * 60_000) / POLL_HOLD_MS + 2, 'no polls in a tight loop')
})

test('a start lost while another process takes the session, voided after it: the message runs once, wherever', async () => {
  const w = await world('lost before')
  w.bridge.enqueue('s-1', { kind: 'submit', id: 'c-1', text: 'hello' })
  await w.startOut
  const other = new FakeHost(w.clock)
  const identity = { ...IDENTITY, pid: IDENTITY.pid + 1, instanceId: 'i-other', loadedAt: w.clock.now }
  const b = new Instance(other, new BridgeClient(w.bridge.transport, 'tok'), identity, 's-1')
  b.start()
  await w.clock.advance(60_000)
  void w.instance.promptSubmitted({ kind: 'composer' })
  await w.clock.advance(60_000)
  assert.equal(w.bridge.instanceOf('s-1'), IDENTITY.instanceId, 'the first process took the session back')
  assert.deepEqual([...w.host.submitted, ...other.submitted], ['hello'], 'run once')
  assert.deepEqual(w.bridge.resultOf('c-1'), { outcome: 'accepted' })
})
