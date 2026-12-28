// A message the bridge takes back before anyone confirmed it (the person cancelled it, the turn was interrupted, or it
// waited past its limit), through the mod and the reference bridge: it never runs, and it is not queued again, whether
// the mod still held it or its start was on the wire (protocol rules 5 and 8).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReferenceBridge } from '../e2e/bridge.ts'
import { BridgeClient, type HttpAnswer, type HttpRequest, type Transport } from '../src/client.ts'
import { Instance } from '../src/instance.ts'
import { POLL_HOLD_MS } from '../src/protocol.ts'
import { FakeClock, FakeHost, IDENTITY, referenceBridge } from './fakes.ts'

interface World {
  readonly clock: FakeClock
  readonly host: FakeHost
  readonly bridge: ReferenceBridge
  readonly instance: Instance
}

/** A transport to `bridge` that keeps every start from it until `release`, and says when one is out. */
function heldStarts(bridge: ReferenceBridge): { transport: Transport; out: Promise<void>; release: () => void } {
  let seen: () => void = () => undefined
  let release: () => void = () => undefined
  const out = new Promise<void>((resolve) => {
    seen = resolve
  })
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const transport = async (request: HttpRequest): Promise<HttpAnswer> => {
    if (request.path.endsWith('/start')) {
      seen()
      await released
    }
    return bridge.transport(request)
  }
  return { transport, out, release }
}

async function world(transport?: (bridge: ReferenceBridge) => Transport): Promise<World> {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = referenceBridge(clock)
  const instance = new Instance(host, new BridgeClient(transport?.(bridge) ?? bridge.transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  return { clock, host, bridge, instance }
}

const starts = (bridge: ReferenceBridge, commandId: string): string[] =>
  bridge
    .of('start')
    .map((entry) => entry.body as { commandId: string; decision: string })
    .filter((body) => body.commandId === commandId)
    .map((body) => body.decision)

/** Never run, nor queued again: the attempt the bridge took back is the last there is, and nothing else spins. */
function assertGone(w: World, commandId: string): void {
  assert.deepEqual(w.host.submitted, [], 'never run')
  assert.equal(w.bridge.latestOf(commandId), commandId, 'not queued again')
  assert.equal(w.bridge.stateOf(commandId), 'withdrawn')
  assert.deepEqual(w.bridge.violations, [])
}

test('a message the mod holds while the session waits on the person, withdrawn: forgotten, never asked about nor run', async () => {
  const w = await world()
  w.host.activityNow = { status: 'waiting', waitingFor: 'permission prompt' }
  w.instance.activityChanged(w.host.activityNow)
  w.bridge.enqueue('s-1', { kind: 'submit', id: 'c-1', text: 'cancelled' })
  await w.clock.advance(0)
  assert.ok(
    w.bridge.of('poll').some((entry) => (entry.body as { held: string[] }).held.includes('c-1')),
    'held',
  )
  assert.equal(w.bridge.withdraw('c-1'), true)
  await w.clock.advance(POLL_HOLD_MS + 1)
  const last = w.bridge.of('poll').at(-1)?.body as { held: string[] } | undefined
  assert.deepEqual(last?.held, [], 'no longer listed: forgotten')
  w.host.activityNow = { status: 'idle' }
  w.instance.activityChanged(w.host.activityNow)
  await w.clock.advance(60_000)
  assert.deepEqual(starts(w.bridge, 'c-1'), [], 'never asked about')
  assertGone(w, 'c-1')
})

test('a message withdrawn while the start for it is on the wire: answered void, never run, not queued again', async () => {
  let held: ReturnType<typeof heldStarts> | undefined
  const w = await world((bridge) => {
    held = heldStarts(bridge)
    return held.transport
  })
  w.bridge.enqueue('s-1', { kind: 'submit', id: 'c-1', text: 'cancelled' })
  await held?.out
  assert.equal(w.bridge.withdraw('c-1'), true)
  held?.release()
  await w.clock.advance(60_000)
  assert.deepEqual(starts(w.bridge, 'c-1'), ['void'])
  assertGone(w, 'c-1')
})

test('a confirmed command is not withdrawn: it may be running', async () => {
  const w = await world()
  w.bridge.enqueue('s-1', { kind: 'submit', id: 'c-1', text: 'sent' })
  await w.clock.advance(0)
  assert.deepEqual(starts(w.bridge, 'c-1'), ['execute'])
  assert.equal(w.bridge.withdraw('c-1'), false)
  assert.equal(w.bridge.withdraw('c-unknown'), false)
  await w.clock.advance(60_000)
  assert.deepEqual(w.host.submitted, ['sent'])
  assert.deepEqual(w.bridge.resultOf('c-1'), { outcome: 'accepted' })
})
