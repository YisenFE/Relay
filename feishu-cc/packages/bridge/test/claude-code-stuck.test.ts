// The `claude-code` plugin's stuck commands (M6 ticket 27; brief seam 1; protocol rule 15; spec §4.4 "M6 加的行"
// "终端还没执行完上一条", §7.2 "先确认、后执行" item 10): the bridge started through its one entry on the plugin's fixture
// (test/claude-code-world.ts) and the `heard` fixture beside it (test/fixtures/session-heard.ts); messages queued from
// Feishu through the core's entry, the mod's starts, polls and registrations sent over the socket, the fake clock moved;
// what the core raised as `inbound.stuck` read from `heard`.

import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { donePath, eventsPath, POLL_HOLD_MS, type PollRequest, pollPath, startPath } from '@feishu-cc/mod/protocol'
import { SLASH_STUCK_MS, SUBMIT_STUCK_MS } from '../src/plugins/claude-code/stuck.ts'
import { registrationOf, ROOT, type World, world } from './claude-code-world.ts'
import { sessionHeard } from './fixtures/session-heard.ts'
import { until } from './helpers.ts'

/** The plugin root of the `heard` fixture. */
const HEARD = fileURLToPath(new URL('fixtures/claude-code-heard-plugins/', import.meta.url))

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

const MINUTE = 60_000

/** A bridge on the `claude-code` fixture with `heard` beside it, started, `i-1` holding `s-1`, taken over and bound. */
async function started(t: TestContext): Promise<World> {
  sessionHeard.reset()
  const w = world(t, {}, [ROOT, HEARD])
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  w.via().takeover.set('s-1', true, 'test')
  w.bind('s-1')
  return w
}

/** Claims the message `key` with `text` in `s-1`'s topic and has `i-1` start it: its first attempt's id, executed. */
async function executed(w: World, key: string, text = key): Promise<string> {
  const claimed = await w.via().inbound.claim({ ...w.message(key, 'omt_s-1'), text })
  assert.deepEqual(claimed, { outcome: 'first', state: 'sent' })
  assert.deepEqual(await w.call(startPath('s-1', `${key}~1`), { instanceId: 'i-1' }), { decision: 'execute' })
  return `${key}~1`
}

/** A poll of `i-1` on `s-1` as the holder, saying it runs `running`, once it is held: its answer, to come. */
async function polled(w: World, running: readonly string[]): Promise<{ readonly answer: Promise<unknown> }> {
  const before = w.clock.pending(POLL_HOLD_MS)
  const request: PollRequest = { instanceId: 'i-1', role: 'holder', takeover: true, held: [], running: [...running] }
  const answer = w.call(pollPath('s-1'), request)
  await until(() => w.clock.pending(POLL_HOLD_MS) === before + 1)
  return { answer }
}

/** What the core raised as stuck, in order, once what the bridge queued has run: the session, the message, the attempt, and how long it ran. */
async function stuck(w: World): Promise<unknown[]> {
  await w.idle()
  return sessionHeard.stuck.map(({ sessionId, stuck: { key, attempt, elapsedMs } }) => [
    sessionId,
    key,
    attempt,
    elapsedMs,
  ])
}

test('stuck: a submit the polls still say runs a minute after its execute is told once, not before', async (t) => {
  const w = await started(t)
  const id = await executed(w, 'om_1')
  const held = await polled(w, [id])
  w.clock.advance(MINUTE - 1)
  assert.deepEqual(await stuck(w), [], 'not yet')
  w.clock.advance(1)
  assert.deepEqual(await stuck(w), [['s-1', 'om_1', 1, MINUTE]])
  assert.equal(w.clock.pending(SLASH_STUCK_MS), 0, 'told: no longer timed')
  await held.answer
  const again = await polled(w, [id])
  assert.equal(w.clock.pending(SLASH_STUCK_MS), 1, 'listed running again: timed again from now')
  w.clock.advance(5 * MINUTE)
  await again.answer
  assert.deepEqual(await stuck(w), [['s-1', 'om_1', 1, MINUTE]], 'once')
})

test('stuck: a submit that waits for the turn running is not told, however long; it is timed from the first poll after that ends', async (t) => {
  const w = await started(t)
  const events = eventsPath('s-1')
  await w.call(events, {
    instanceId: 'i-1',
    events: [{ kind: 'turn.start', seq: 1, turnId: 't-1', promptId: 'p-1' }],
  })
  const id = await executed(w, 'om_1')
  const held = await polled(w, [id])
  w.clock.advance(30 * MINUTE)
  await held.answer
  const during = await polled(w, [id])
  assert.deepEqual(await stuck(w), [])
  await w.call(events, {
    instanceId: 'i-1',
    events: [{ kind: 'turn.complete', seq: 2, turnId: 't-1', reason: 'answer' }],
  })
  w.clock.advance(POLL_HOLD_MS)
  await during.answer
  const after = await polled(w, [id])
  w.clock.advance(MINUTE)
  await after.answer
  assert.deepEqual(await stuck(w), [['s-1', 'om_1', 1, MINUTE]])
})

test('stuck: a slash command is told at five minutes, not at one', async (t) => {
  const w = await started(t)
  const id = await executed(w, 'om_1', '/compact')
  const held = await polled(w, [id])
  w.clock.advance(MINUTE)
  await held.answer
  assert.deepEqual(await stuck(w), [], 'a minute')
  w.clock.advance(4 * MINUTE - 1)
  assert.deepEqual(await stuck(w), [], 'not yet')
  w.clock.advance(1)
  assert.deepEqual(await stuck(w), [['s-1', 'om_1', 1, 5 * MINUTE]])
})

test('stuck: judged by the polls’ running, counted from the execute: a command no poll says runs is not told; once one does, it is, with the time since its execute', async (t) => {
  const w = await started(t)
  const id = await executed(w, 'om_1')
  const held = await polled(w, [])
  w.clock.advance(MINUTE + 1000)
  await held.answer
  assert.deepEqual(await stuck(w), [], 'its execute’s answer may have been lost: not running')
  const late = await polled(w, [id])
  assert.deepEqual(await stuck(w), [['s-1', 'om_1', 1, MINUTE + 1000]])
  w.clock.advance(POLL_HOLD_MS)
  await late.answer
})

test('stuck: a command that returned is not told, though a poll sent before it returned still says it runs; nor is an id the core does not hold running, which a poll may list', async (t) => {
  const w = await started(t)
  const id = await executed(w, 'om_1')
  const held = await polled(w, [id])
  await w.call(donePath('s-1', id), { instanceId: 'i-1', result: { outcome: 'accepted' } })
  w.clock.advance(MINUTE)
  await held.answer
  const late = await polled(w, [id, 'abort:a-1'])
  w.clock.advance(5 * MINUTE)
  await late.answer
  assert.deepEqual(await stuck(w), [])
})

test('stuck: after a restart, counted again from the first poll that says it runs', async (t) => {
  const w = await started(t)
  const id = await executed(w, 'om_1')
  const before = await polled(w, [id])
  w.clock.advance(MINUTE / 2)
  await w.restart()
  await before.answer
  assert.deepEqual(
    [w.clock.pending(SUBMIT_STUCK_MS), w.clock.pending(SLASH_STUCK_MS)],
    [0, 0],
    'the old generation stopped its timers',
  )
  await w.register(registrationOf('i-1', 101, T, { unfinished: [{ phase: 'running', id }] }))
  const held = await polled(w, [id])
  w.clock.advance(MINUTE - 1)
  assert.deepEqual(await stuck(w), [], 'the execute’s time was lost: not from it')
  w.clock.advance(1)
  assert.deepEqual(await stuck(w), [['s-1', 'om_1', 1, MINUTE]])
  await held.answer
})

test('stuck: a command no poll said runs by its last limit is forgotten then; a poll that lists it later times it from that poll', async (t) => {
  const w = await started(t)
  const id = await executed(w, 'om_1')
  const held = await polled(w, [])
  w.clock.advance(SLASH_STUCK_MS)
  await held.answer
  assert.equal(w.clock.pending(SLASH_STUCK_MS), 0, 'no timer of it left')
  const late = await polled(w, [id])
  assert.deepEqual(await stuck(w), [], 'timed from this poll, not from its execute')
  w.clock.advance(MINUTE)
  await late.answer
  assert.deepEqual(await stuck(w), [['s-1', 'om_1', 1, MINUTE]])
})

test('stuck: a command whose instance never polled is not told, and is forgotten by its last limit', async (t) => {
  const w = await started(t)
  await executed(w, 'om_1')
  w.clock.advance(MINUTE)
  assert.deepEqual(await stuck(w), [], 'no poll said it runs')
  w.clock.advance(4 * MINUTE)
  assert.deepEqual(await stuck(w), [])
  assert.deepEqual([w.clock.pending(SUBMIT_STUCK_MS), w.clock.pending(SLASH_STUCK_MS)], [0, 0], 'no timer of it left')
})
