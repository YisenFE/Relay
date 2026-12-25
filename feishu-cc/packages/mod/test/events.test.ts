// What the instance reports: numbered events, the turn text and when it is held back, and the end of the session.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BridgeClient, type Transport } from '../src/client.ts'
import type { Measured } from '../src/host.ts'
import { Instance } from '../src/instance.ts'
import { MAX_WAITING } from '../src/protocol.ts'
import { TEXT_BATCH_MS } from '../src/outbox.ts'
import { FakeBridge, FakeClock, FakeHost, IDENTITY, referenceBridge, started, takenOver } from './fakes.ts'

test('turning the mod off reports the end of the session before the instance stops', async () => {
  const { clock, bridge, instance } = await started()
  await instance.sessionEnded('unload', 's-1')
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'session.end', reason: 'unload' }])
  bridge.send()
  await clock.advance(60_000)
  assert.equal(bridge.of('poll').length, 1, 'and polls no more')
})

/** The figures of a session with `tokens` in its context. */
function counted(tokens: number): Measured {
  return { model: 'm', context: { window: 200_000, tokens }, rateLimits: [], startedAt: 1 }
}

test('the figures go again after each registration, whose snapshot replaced those sent before; read while the process moves to another session, they are not told of that one', async () => {
  const { clock, host, bridge, instance } = await started((world) => {
    world.host.measuredNow = counted(1)
  })
  const told = () =>
    bridge
      .of('events')
      .flatMap(({ sessionId, body }) =>
        body.events.flatMap((e) => (e.kind === 'figures' ? [[sessionId, e.figures.context.tokens]] : [])),
      )
  assert.deepEqual(told(), [['s-1', 1]])
  bridge.send()
  await clock.advance(1000)
  bridge.answer({ kind: 'register' })
  await clock.advance(0)
  assert.deepEqual(told(), [
    ['s-1', 1],
    ['s-1', 1],
  ])
  host.measuredNow = counted(2)
  instance.measure()
  host.measuredNow = counted(3)
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  assert.deepEqual(told().slice(2), [['s-2', 3]])
})

test('a figure Claude Code gives in another form than declared is left out, and takes nothing sent beside it along', async () => {
  const { clock, host, bridge, instance } = await started()
  host.measuredNow = { ...counted(1), context: { window: 200_000, tokens: null as never } }
  instance.turnCompleted('t-1', undefined, 'answer')
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.deepEqual(
    bridge.events().map(({ kind }) => kind),
    ['turn.complete', 'activity'],
  )
  assert.ok(host.debugLines.some((line) => /figures left out: context.tokens: expected a number/.test(line)))
  host.measuredNow = counted(1)
  instance.measure()
  await clock.advance(0)
  assert.equal(bridge.events().at(-1)?.kind, 'figures', 'the next that reads goes')
})

test('a member standing by reports no figures', async () => {
  const { bridge, clock, instance } = await started((world) => {
    world.host.measuredNow = counted(1)
    world.bridge.registerAnswers.push({ kind: 'standby', usedAt: 1 })
  })
  instance.measure()
  await clock.advance(0)
  assert.deepEqual(bridge.events(), [])
})

test('a result the bridge is slow to take holds up no poll: an abort sent meanwhile is fetched and run', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  const stalled: (() => void)[] = []
  const transport: Transport = async (request) => {
    if (request.path.endsWith('/commands/c-1/done')) await new Promise<void>((resolve) => stalled.push(resolve))
    return bridge.transport(request)
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  instance.turnStarted('t-1', undefined, 'p-1')
  bridge.send({ kind: 'slash', id: 'c-1', name: 'cost', args: '' })
  await clock.advance(0)
  assert.deepEqual(host.commands, ['/cost'])
  assert.equal(stalled.length, 1, 'its done is out, unanswered')
  assert.equal(bridge.held.length, 1, 'and the next poll is out beside it')
  bridge.send({ kind: 'abort', id: 'c-2', turnId: 't-1' })
  await clock.advance(0)
  assert.deepEqual(host.aborted, ['t-1'], 'the abort ran while the done was still out')
  for (const release of stalled.splice(0)) release()
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('done').map((seen) => seen.commandId),
    ['c-2', 'c-1'],
  )
})

test('turn text is sent only while the session is taken over', async () => {
  const { clock, bridge, instance } = await started()
  for (let i = 0; i < 10; i += 1) {
    instance.textArrived('t-1', undefined, 'secret words ')
    await clock.advance(TEXT_BATCH_MS)
  }
  assert.deepEqual(bridge.events(), [])
  bridge.takeover = true
  bridge.send()
  await clock.advance(0)
  instance.textArrived('t-1', undefined, 'now followed')
  await clock.advance(TEXT_BATCH_MS)
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'text', turnId: 't-1', text: 'now followed' }])
})

test('only the main loop’s text is sent: a subagent’s never is, nor an empty piece', async () => {
  const { clock, bridge, instance } = await started(takenOver)
  instance.textArrived('t-1', 'a-1', 'a subagent says this')
  instance.textArrived('t-1', undefined, '')
  instance.textArrived('t-1', undefined, 'the main loop says this')
  await clock.advance(TEXT_BATCH_MS)
  assert.deepEqual(bridge.events(), [{ seq: 1, kind: 'text', turnId: 't-1', text: 'the main loop says this' }])
})

test('a /clear forgets the turn of the old conversation', async () => {
  const { clock, bridge, instance } = await started()
  instance.turnStarted('t-1', undefined, 'p-1')
  await instance.sessionEnded('clear', 's-1')
  instance.sessionBound({ id: 's-2' })
  await clock.advance(0)
  const moved = bridge.of('register').at(-1)?.body
  assert.deepEqual([moved?.sessionId, moved?.turn], ['s-2', undefined])
})

test('events whose answer was lost are sent again, and the bridge tells them by their numbers', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = referenceBridge(clock)
  let lose = 0
  const transport: Transport = async (request) => {
    const answer = await bridge.transport(request)
    if (request.path.endsWith('/events') && lose > 0) {
      lose -= 1
      throw new Error('timed out')
    }
    return answer
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  lose = 1
  instance.turnStarted('t-1', undefined, 'p-1')
  instance.textArrived('t-1', undefined, '你好')
  await clock.advance(TEXT_BATCH_MS)
  instance.textArrived('t-1', undefined, '世界')
  await clock.advance(TEXT_BATCH_MS)
  const requests = bridge.of('events').map((entry) => (entry.body as { seq: number }[]).map((event) => event.seq))
  assert.deepEqual(requests, [[1], [1, 2], [3]], 'turn.start went twice')
  assert.deepEqual(
    bridge.events.map((item) => item.event.kind),
    ['turn.start', 'text', 'text'],
  )
  assert.equal(bridge.gaps.size, 0)
})

test('past MAX_WAITING events waiting for the bridge, the oldest go, and the numbers show how many', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = referenceBridge(clock)
  let eventsAway = false
  const transport: Transport = (request) => {
    if (eventsAway && request.path.endsWith('/events')) return Promise.reject(new Error('timed out'))
    return bridge.transport(request)
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  eventsAway = true
  for (let i = 0; i < MAX_WAITING + 5; i += 1) instance.turnCompleted(`t-${String(i)}`, undefined, 'answer')
  await clock.advance(0)
  eventsAway = false
  instance.activityChanged({ status: 'idle' })
  await clock.advance(0)
  assert.equal(bridge.events.length, MAX_WAITING)
  assert.equal(bridge.events[0]?.event.seq, 7)
  assert.equal(bridge.gaps.get(IDENTITY.instanceId), 6)
})

test('an event that comes while a report is out goes in the next one', async () => {
  const clock = new FakeClock()
  const host = new FakeHost(clock)
  const bridge = new FakeBridge()
  const waiting: (() => void)[] = []
  let hold = true
  const transport: Transport = async (request) => {
    if (request.path.endsWith('/events') && hold) await new Promise<void>((resolve) => waiting.push(resolve))
    return bridge.transport(request)
  }
  const instance = new Instance(host, new BridgeClient(transport, 'tok'), IDENTITY, 's-1')
  instance.start()
  await clock.advance(0)
  instance.activityChanged({ status: 'busy' })
  await clock.advance(0)
  instance.activityChanged({ status: 'idle' })
  hold = false
  for (const release of waiting.splice(0)) release()
  await clock.advance(0)
  assert.deepEqual(
    bridge.of('events').map((seen) => seen.body.events.map((event) => event.seq)),
    [[1], [2]],
  )
})
