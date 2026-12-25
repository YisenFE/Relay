// Two messages for one session, through the mod and the reference bridge, enter it in the order the bridge listed
// them, also when the first one's start got no answer and asked again is answered `void` with the attempt it was
// queued again as (protocol rule 5).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ReferenceBridge } from '../e2e/bridge.ts'
import { BridgeClient, type HttpAnswer, type HttpRequest, type Transport } from '../src/client.ts'
import { Instance } from '../src/instance.ts'
import { FakeClock, FakeHost, IDENTITY, referenceBridge } from './fakes.ts'

interface World {
  readonly clock: FakeClock
  readonly host: FakeHost
  readonly bridge: ReferenceBridge
  readonly instance: Instance
}

/** A transport to `bridge` that loses the answers of the first `count` starts of `commandId`; the bridge took them. */
function losingStarts(bridge: ReferenceBridge, commandId: string, count: number): Transport {
  let lost = 0
  return async (request: HttpRequest): Promise<HttpAnswer> => {
    const answer = await bridge.transport(request)
    if (lost < count && request.path.endsWith(`/commands/${commandId}/start`)) {
      lost += 1
      throw new Error('socket hang up')
    }
    return answer
  }
}

async function world(transport: (bridge: ReferenceBridge) => Transport): Promise<World> {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = referenceBridge(clock)
  const instance = new Instance(host, new BridgeClient(transport(bridge), 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  return { clock, host, bridge, instance }
}

const SUBMIT = (id: string, text: string) => ({ kind: 'submit', id, text }) as const

const starts = (bridge: ReferenceBridge): string[] =>
  bridge.of('start').map((entry) => {
    const body = entry.body as { commandId: string; decision: string; again?: string }
    return `${body.commandId}:${body.decision}${body.again === undefined ? '' : `>${body.again}`}`
  })

test('the first start’s answer lost while both are held, busy: the new attempt runs before the second', async () => {
  const w = await world((bridge) => losingStarts(bridge, 'c-1', 1))
  w.host.activityNow = { status: 'busy' }
  w.instance.activityChanged(w.host.activityNow)
  w.bridge.enqueue('s-1', SUBMIT('c-1', 'one'))
  w.bridge.enqueue('s-1', SUBMIT('c-2', 'two'))
  await w.clock.advance(1000)
  w.host.activityNow = { status: 'idle' }
  w.instance.activityChanged(w.host.activityNow)
  await w.clock.advance(10_000)
  assert.deepEqual(starts(w.bridge), ['c-1:execute', 'c-1:void>c-1~2', 'c-1~2:execute', 'c-2:execute'])
  assert.deepEqual(w.host.submitted, ['one', 'two'])
  assert.deepEqual(w.bridge.violations, [])
})

test('a second message that comes while the first one’s lost answer is waited out runs after the new attempt', async () => {
  const w = await world((bridge) => losingStarts(bridge, 'c-1', 1))
  w.bridge.enqueue('s-1', SUBMIT('c-1', 'one'))
  await w.clock.advance(100)
  w.bridge.enqueue('s-1', SUBMIT('c-2', 'two'))
  await w.clock.advance(10_000)
  assert.deepEqual(w.host.submitted, ['one', 'two'])
  assert.deepEqual(w.bridge.violations, [])
})

test('the `void` answer lost too: asked a third time, the bridge names the same new attempt, and the order holds', async () => {
  const w = await world((bridge) => losingStarts(bridge, 'c-1', 2))
  w.bridge.enqueue('s-1', SUBMIT('c-1', 'one'))
  await w.clock.advance(100)
  w.bridge.enqueue('s-1', SUBMIT('c-2', 'two'))
  await w.clock.advance(10_000)
  assert.deepEqual(starts(w.bridge).slice(0, 3), ['c-1:execute', 'c-1:void>c-1~2', 'c-1:void>c-1~2'])
  assert.deepEqual(w.host.submitted, ['one', 'two'])
  assert.deepEqual(w.bridge.violations, [])
})

test('a `void` that names no new attempt (the message was withdrawn while its start was out) lets the second go at once', async () => {
  let release: () => void = () => undefined
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  const w = await world((bridge) => async (request) => {
    if (request.path.endsWith('/commands/c-1/start')) await released
    return bridge.transport(request)
  })
  w.bridge.enqueue('s-1', SUBMIT('c-1', 'one'))
  w.bridge.enqueue('s-1', SUBMIT('c-2', 'two'))
  await w.clock.advance(100)
  assert.equal(w.bridge.withdraw('c-1'), true)
  release()
  await w.clock.advance(0)
  assert.deepEqual(starts(w.bridge), ['c-1:void', 'c-2:execute'])
  assert.deepEqual(w.host.submitted, ['two'])
})

test('the new attempt withdrawn as soon as it is queued: asked about, it is `void`, and the second runs after it', async () => {
  let asked = 0
  const w = await world((bridge) => async (request) => {
    const answer = await bridge.transport(request)
    if (!request.path.endsWith('/commands/c-1/start')) return answer
    asked += 1
    if (asked === 1) throw new Error('socket hang up')
    bridge.withdraw('c-1~2')
    return answer
  })
  w.bridge.enqueue('s-1', SUBMIT('c-1', 'one'))
  w.bridge.enqueue('s-1', SUBMIT('c-2', 'two'))
  const from = w.clock.now
  let entered: number | undefined
  for (let ms = 0; ms < 40_000 && entered === undefined; ms += 100) {
    await w.clock.advance(100)
    if (w.host.submitted.includes('two')) entered = w.clock.now - from
  }
  assert.deepEqual(starts(w.bridge), ['c-1:execute', 'c-1:void>c-1~2', 'c-1~2:void', 'c-2:execute'])
  assert.deepEqual(w.host.submitted, ['two'])
  assert.ok(entered !== undefined && entered <= 2000, 'no poll hold waited out')
})
