// The core seam for a message behind a move from Feishu (M6 ticket 20, spec §4.4 "M6 加的行": "排在换会话后面（屏障）";
// §9.7 step 1): a `/clear` or `/branch` the adapter classified as moving its session (`inbound.move = 'pending'`) holds
// back what comes after it in its session's queue. Not run yet, what is behind it waits for the move with no limit; run
// (`ran`, `accepted`), it waits 30 seconds from then for the move to land; unknown whether it ran (`failed` reported,
// its instance lost), 30 seconds from when it first became unknown. Each change of the barrier changes what is behind
// it in the same transaction, in `moveTo`: surely not run (withdrawn, `unsupported`, `dropped`), what is behind it is
// decided again at once; withdrawn with the whole batch (`withdrawAll`), what is behind it is withdrawn once, never
// handed out first. Landing itself (`sessions.moved`) is ticket 21's. Real SQLite in a temporary directory, the fake
// clock, the fake adapter through the kernel's tokens.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WAITS } from '../src/core/waits.ts'
import type { CoreEvent, Inbound, Result } from '../src/host/contract.ts'
import { AGENT, coreWorld, message, readySession, registration, type World } from './core-world.ts'
import { FakeClock } from './helpers.ts'

const MOVE_MS = WAITS.landing.limitMs
const INSTANCE = 'instance-1'

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** State, what `key` waits for and since when. */
function where(w: World, key: string): [string, string | null, number | null] {
  const { state, waitingFor, waitingSince } = row(w, key)
  return [state, waitingFor, waitingSince]
}

/** The inbound.state events the outlet got for `key`, as their states. */
function changes(w: World, key: string): string[] {
  return w.commits
    .flat()
    .flatMap((event: CoreEvent) => (event.hook === 'inbound.state' && event.key === key ? [event.state] : []))
}

/** The ids the holder of s1 may be given now. */
function listed(w: World): string[] {
  return w.via.delivery.listable('s1').map((item) => item.id)
}

/** Claims `text` in `topic` as `key`, created now, and returns where it went; then a second passes. */
async function claim(w: World, key: string, topic: string, text = `text of ${key}`): Promise<string> {
  const claimed = await w.via.inbound.claim(message(w, key, topic, { text }))
  assert.ok(claimed.outcome === 'first', JSON.stringify(claimed))
  w.clock.advance(1000)
  return claimed.state
}

/**
 * Session s1 ready, a `/clear` from Feishu claimed as om_1 (handed out: the barrier), and om_2 claimed after it, which
 * waits behind it for the move from its arrival. Returns the world, the topic and when om_2 arrived.
 */
async function behindBarrier(
  t: Parameters<typeof coreWorld>[0],
  clock = new FakeClock(),
): Promise<{ w: World; topic: string; at: number }> {
  const w = await coreWorld(t, { clock, classify: (request) => ({ movesSession: request.text.startsWith('/clear') }) })
  const topic = await readySession(w)
  assert.equal(await claim(w, 'om_1', topic, '/clear'), 'sent')
  const at = w.clock.now()
  assert.equal(await claim(w, 'om_2', topic), 'queued')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', at])
  return { w, topic, at }
}

/** As `behindBarrier`, with the barrier confirmed by INSTANCE: it runs. */
async function running(
  t: Parameters<typeof coreWorld>[0],
  clock?: FakeClock,
): Promise<{ w: World; topic: string; at: number }> {
  const world = await behindBarrier(t, clock)
  assert.deepEqual(world.w.via.delivery.confirm('om_1~1', INSTANCE, true), { decision: 'execute' })
  return world
}

// --- not run yet: no limit; surely not run: lifted at once ---------------------------------------------------------

test('a barrier not run yet holds back what comes after it with no limit, unlisted; withdrawn by the person, it lifts at once and what was behind it is decided again: sent', async (t) => {
  const { w, topic, at } = await behindBarrier(t)
  assert.equal(await claim(w, 'om_3', topic), 'queued')
  assert.deepEqual(listed(w), ['om_1~1'], 'behind the barrier: not listed')
  w.clock.advance(10 * MOVE_MS)
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', at], 'waiting for the move has no limit')
  assert.deepEqual(w.via.delivery.withdraw('om_1'), { outcome: 'withdrawn' })
  assert.equal(row(w, 'om_1').state, 'discarded')
  assert.deepEqual(
    [where(w, 'om_2'), where(w, 'om_3')],
    [
      ['sent', null, null],
      ['sent', null, null],
    ],
  )
  assert.deepEqual(listed(w), ['om_2~1', 'om_3~1'])
  assert.deepEqual(
    [changes(w, 'om_2'), changes(w, 'om_3')],
    [
      ['received', 'queued', 'sent'],
      ['received', 'queued', 'sent'],
    ],
  )
})

const SURELY_NOT_RUN: readonly [Result, string][] = [
  [{ outcome: 'unsupported', reason: 'this mod cannot run it' }, 'failed'],
  [{ outcome: 'dropped', reason: 'Claude Code refused it' }, 'dropped'],
]

for (const [result, state] of SURELY_NOT_RUN)
  test(`a barrier reported ${result.outcome} (${state}, surely not run) lifts at once: what was behind it is decided again and handed out`, async (t) => {
    const { w } = await running(t)
    w.via.delivery.report('om_1~1', result)
    assert.equal(row(w, 'om_1').state, state)
    assert.deepEqual(where(w, 'om_2'), ['sent', null, null])
    assert.deepEqual(listed(w), ['om_2~1'])
  })

test('a barrier reported dialog (delivered, it opened a dialog and moved nothing) is no landing and lifts at once: what was behind it is decided again and handed out', async (t) => {
  const { w } = await running(t)
  w.via.delivery.report('om_1~1', { outcome: 'dialog' })
  assert.equal(row(w, 'om_1').state, 'delivered')
  assert.deepEqual(where(w, 'om_2'), ['sent', null, null])
  assert.deepEqual(listed(w), ['om_2~1'])
})

test('two barriers, the adapter away: the first surely not run, the second is decided again, and what is behind it with it; that one, now waiting for the report, is not decided a second time', async (t) => {
  const w = await coreWorld(t, { classify: (request) => ({ movesSession: request.text.startsWith('/clear') }) })
  const topic = await readySession(w)
  assert.equal(await claim(w, 'om_1', topic, '/clear'), 'sent')
  assert.deepEqual(w.via.delivery.confirm('om_1~1', INSTANCE, true), { decision: 'execute' })
  assert.equal(await claim(w, 'om_2', topic, '/clear'), 'queued')
  assert.equal(await claim(w, 'om_3', topic), 'queued')
  assert.deepEqual([where(w, 'om_2')[1], where(w, 'om_3')[1]], ['move', 'move'])
  w.core.adapterChanged(AGENT, false)
  w.via.delivery.report('om_1~1', { outcome: 'dropped', reason: 'Claude Code refused it' })
  assert.deepEqual([where(w, 'om_2')[1], where(w, 'om_3')[1]], ['report', 'report'])
  assert.deepEqual(changes(w, 'om_3'), ['received', 'queued', 'queued'], 'decided once, as the second barrier moved')
})

test('a prompt written where it goes decides nothing again behind the barrier: arriving as the adapter is away, it waits for the report, and what waited for the move before waits on as it was', async (t) => {
  const { w, topic, at } = await behindBarrier(t)
  w.core.adapterChanged(AGENT, false)
  assert.equal(await claim(w, 'om_3', topic), 'queued')
  assert.equal(where(w, 'om_3')[1], 'report')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', at])
})

// --- run: 30 seconds to land ---------------------------------------------------------------------------------------

test('a barrier reported ran: what was behind it waits for it to land from that moment, with no event; what arrives later waits from the same moment; both fail 30 s on (landing); then what arrives goes on', async (t) => {
  const { w, topic } = await running(t)
  const ran = w.clock.now()
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  assert.deepEqual(where(w, 'om_2'), ['queued', 'landing', ran])
  assert.deepEqual(changes(w, 'om_2'), ['received', 'queued'], 'its state did not change: no inbound.state')
  w.clock.advance(10_000)
  assert.equal(await claim(w, 'om_3', topic), 'queued')
  assert.deepEqual(where(w, 'om_3'), ['queued', 'landing', ran], 'from when the barrier ran, not its arrival')
  w.clock.advance(ran + MOVE_MS - 1 - w.clock.now())
  assert.deepEqual([row(w, 'om_2').state, row(w, 'om_3').state], ['queued', 'queued'])
  w.clock.advance(1)
  for (const key of ['om_2', 'om_3']) {
    assert.deepEqual(where(w, key), ['failed', null, null])
    assert.deepEqual(row(w, key).reason, { code: 'timed-out', waitingFor: 'landing' })
  }
  assert.equal(await claim(w, 'om_4', topic), 'sent', '30 s after it ran, the barrier holds nothing back')
})

test('a barrier reconciled as accepted: what was behind it waits for it to land from that moment', async (t) => {
  const { w } = await running(t)
  const accepted = w.clock.now()
  w.via.delivery.reconcile(INSTANCE, [{ id: 'om_1~1', result: { outcome: 'accepted' } }])
  assert.equal(row(w, 'om_1').state, 'delivered')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'landing', accepted])
  w.clock.advance(MOVE_MS)
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'landing' })
})

// --- unknown whether it ran: 30 seconds, never landing -------------------------------------------------------------

test('a barrier reported failed (unknown whether it ran): what was behind it and what arrives later wait from that moment and fail 30 s on (move-unknown)', async (t) => {
  const { w, topic } = await running(t)
  const failed = w.clock.now()
  w.via.delivery.report('om_1~1', { outcome: 'failed', error: 'Claude Code threw' })
  assert.equal(row(w, 'om_1').state, 'unknown')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', failed])
  w.clock.advance(10_000)
  assert.equal(await claim(w, 'om_3', topic), 'queued')
  assert.deepEqual(where(w, 'om_3'), ['queued', 'move-unknown', failed])
  w.clock.advance(failed + MOVE_MS - w.clock.now())
  for (const key of ['om_2', 'om_3']) {
    assert.equal(row(w, key).state, 'failed')
    assert.deepEqual(row(w, key).reason, { code: 'timed-out', waitingFor: 'move-unknown' })
  }
})

test('a barrier whose instance was lost waits 30 s from then; a failed report arriving late keeps that moment, the 30 s not counted again', async (t) => {
  const { w } = await running(t)
  const lost = w.clock.now()
  w.via.delivery.lost(INSTANCE)
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', lost])
  w.clock.advance(10_000)
  w.via.delivery.report('om_1~1', { outcome: 'failed', error: 'Claude Code threw' })
  assert.deepEqual(
    [row(w, 'om_1').state, row(w, 'om_1').result],
    ['unknown', { outcome: 'failed', error: 'Claude Code threw' }],
  )
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', lost])
  w.clock.advance(MOVE_MS - 10_000)
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'move-unknown' })
})

test('two barriers unknown whether they ran, the nearer one then reported dropped: what was behind both waits on behind the earlier one, 30 s from when that one became unknown', async (t) => {
  const { w, topic } = await running(t)
  const first = w.clock.now()
  w.via.delivery.lost(INSTANCE)
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', first])
  const late = await w.via.inbound.claim(
    message(w, 'om_0', topic, { text: '/clear', createTime: row(w, 'om_1').createTime - 500 }),
  )
  assert.deepEqual([late.outcome, row(w, 'om_0').state], ['first', 'sent'], 'ahead of om_1 in queue order')
  assert.deepEqual(w.via.delivery.confirm('om_0~1', 'instance-2', true), { decision: 'execute' })
  w.clock.advance(10_000)
  const second = w.clock.now()
  w.via.delivery.lost('instance-2')
  assert.equal(row(w, 'om_0').state, 'unknown')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', first], 'behind om_1 still, the nearer barrier')
  w.clock.advance(5000)
  w.via.delivery.report('om_1~1', { outcome: 'dropped', reason: 'Claude Code refused it' })
  assert.equal(row(w, 'om_1').state, 'dropped')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', second], 'behind om_0 now, from its moment')
  w.clock.advance(first + MOVE_MS - w.clock.now())
  assert.equal(row(w, 'om_2').state, 'queued', 'om_1’s 30 s no longer count')
  w.clock.advance(second + MOVE_MS - w.clock.now())
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'move-unknown' })
})

/** Claims a `/clear` as `key`, created just before om_1 (an earlier barrier that arrived late), and checks it is handed out. */
async function earlierBarrier(w: World, topic: string, key: string): Promise<void> {
  const late = await w.via.inbound.claim(
    message(w, key, topic, { text: '/clear', createTime: row(w, 'om_1').createTime - 500 }),
  )
  assert.deepEqual([late.outcome, row(w, key).state], ['first', 'sent'], 'ahead of om_1 in queue order')
}

test('the nearer barrier unknown whether it ran, an earlier one arriving late and not run yet: at the nearer one’s 30 s what is behind both waits on behind the earlier one for the move; run, it waits for that one to land, and fails at its 30 s', async (t) => {
  const { w, topic } = await running(t)
  const lost = w.clock.now()
  w.via.delivery.lost(INSTANCE)
  await earlierBarrier(w, topic, 'om_0')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', lost], 'behind om_1, the nearer barrier')
  w.clock.advance(lost + MOVE_MS - w.clock.now())
  const expired = w.clock.now()
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', expired], 'om_0 still holds it: it waits for that one to run')
  assert.deepEqual(changes(w, 'om_2'), ['received', 'queued'], 'its state did not change: no inbound.state')
  w.clock.advance(10 * MOVE_MS)
  assert.equal(row(w, 'om_2').state, 'queued', 'behind a barrier not run yet, with no limit')
  assert.deepEqual(w.via.delivery.confirm('om_0~1', 'instance-2', true), { decision: 'execute' })
  const ran = w.clock.now()
  w.via.delivery.report('om_0~1', { outcome: 'ran' })
  assert.deepEqual(where(w, 'om_2'), ['queued', 'landing', ran])
  w.clock.advance(MOVE_MS)
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'landing' }, 'nothing else holds it')
})

test('two barriers unknown whether they ran, the earlier one later: at the nearer one’s 30 s what is behind both waits on behind the earlier one, from when that one became unknown, and fails at its 30 s', async (t) => {
  const { w, topic } = await running(t)
  const first = w.clock.now()
  w.via.delivery.lost(INSTANCE)
  await earlierBarrier(w, topic, 'om_0')
  assert.deepEqual(w.via.delivery.confirm('om_0~1', 'instance-2', true), { decision: 'execute' })
  w.clock.advance(10_000)
  const second = w.clock.now()
  w.via.delivery.lost('instance-2')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', first], 'behind om_1, the nearer barrier')
  w.clock.advance(first + MOVE_MS - w.clock.now())
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', second], 'behind om_0 now, from its moment')
  w.clock.advance(second + MOVE_MS - w.clock.now())
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'move-unknown' })
})

test('the nearer barrier reported ran, an earlier one arriving late and not run yet: at the nearer one’s 30 s what is behind both waits on behind the earlier one; that one surely not run, it is handed out', async (t) => {
  const { w, topic } = await running(t)
  const ran = w.clock.now()
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  await earlierBarrier(w, topic, 'om_0')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'landing', ran], 'behind om_1, the nearer barrier')
  w.clock.advance(ran + MOVE_MS - w.clock.now())
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', w.clock.now()], 'om_0 still holds it')
  assert.deepEqual(w.via.delivery.withdraw('om_0'), { outcome: 'withdrawn' })
  assert.equal(row(w, 'om_2').state, 'sent')
})

test('a barrier whose instance was lost, then reported ran late: what was behind it waits for it to land, 30 s from the late report', async (t) => {
  const { w } = await running(t)
  w.via.delivery.lost(INSTANCE)
  w.clock.advance(10_000)
  const ran = w.clock.now()
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  assert.equal(row(w, 'om_1').state, 'delivered')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'landing', ran])
  w.clock.advance(MOVE_MS - 1)
  assert.equal(row(w, 'om_2').state, 'queued')
  w.clock.advance(1)
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'landing' })
})

test('a barrier queued again as a new attempt (its instance registered again without it): what was behind it waits for the move again, its 30 s stopped', async (t) => {
  const { w } = await running(t)
  w.via.delivery.lost(INSTANCE)
  assert.equal(where(w, 'om_2')[1], 'move-unknown')
  w.clock.advance(10_000)
  w.via.delivery.reconcile(INSTANCE, [])
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').attempt], ['sent', 2])
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', w.clock.now()])
  w.clock.advance(10 * MOVE_MS)
  assert.deepEqual(where(w, 'om_2')[0], 'queued', 'no limit again')
  assert.deepEqual(listed(w), ['om_1~2'])
})

test('the nearer barrier reported ran, an earlier one not run yet, the adapter then away: at the nearer one’s 30 s what is behind both fails (landing), since a row read before the barriers decides it', async (t) => {
  const { w, topic } = await running(t)
  const ran = w.clock.now()
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  await earlierBarrier(w, topic, 'om_0')
  w.clock.advance(1000)
  w.core.adapterChanged(AGENT, false)
  assert.deepEqual(where(w, 'om_0'), ['sent', 'report', w.clock.now()], 'om_0, handed out, waits for the report')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'landing', ran], 'what is behind it decided nothing again')
  w.clock.advance(ran + MOVE_MS - w.clock.now())
  assert.deepEqual(where(w, 'om_2'), ['failed', null, null])
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'landing' })
  assert.equal(row(w, 'om_0').state, 'sent', 'om_0, not run yet, would still hold it')
})

/**
 * A fake clock whose timers fire 1 ms before their time, as the real one's do now and then: `setTimeout` measured
 * against `Date.now()` fired 1 ms early 8 times in 2000 on the Node this was written on, and a wall clock stepped back
 * makes it more.
 */
class EarlyClock extends FakeClock {
  override setTimeout(fn: () => void, ms: number): () => void {
    return super.setTimeout(fn, Math.max(0, ms - 1))
  }
}

const SETTLED_BY: readonly [string, (w: World) => void, string][] = [
  [
    'reported ran',
    (w) => {
      w.via.delivery.report('om_1~1', { outcome: 'ran' })
    },
    'landing',
  ],
  [
    'whose instance was lost',
    (w) => {
      w.via.delivery.lost(INSTANCE)
    },
    'move-unknown',
  ],
]

for (const [how, settle, wait] of SETTLED_BY)
  test(`a barrier ${how}, its timer firing 1 ms early: what was behind it fails at its 30 s all the same (${wait}), never left queued with no limit`, async (t) => {
    const { w } = await running(t, new EarlyClock())
    settle(w)
    assert.equal(where(w, 'om_2')[1], wait)
    w.clock.advance(MOVE_MS - 1)
    assert.deepEqual(where(w, 'om_2'), ['failed', null, null])
    assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: wait })
  })

test('two barriers unknown whether they ran, the earlier one later, timers firing 1 ms early: at the nearer one’s 30 s what is behind both waits on behind the earlier one, and fails at that one’s 30 s', async (t) => {
  const { w, topic } = await running(t, new EarlyClock())
  const first = w.clock.now()
  w.via.delivery.lost(INSTANCE)
  await earlierBarrier(w, topic, 'om_0')
  assert.deepEqual(w.via.delivery.confirm('om_0~1', 'instance-2', true), { decision: 'execute' })
  w.clock.advance(10_000)
  const second = w.clock.now()
  w.via.delivery.lost('instance-2')
  w.clock.advance(first + MOVE_MS - 1 - w.clock.now())
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move-unknown', second], 'behind om_0 now, from its moment')
  w.clock.advance(second + MOVE_MS - 1 - w.clock.now())
  assert.deepEqual(where(w, 'om_2'), ['failed', null, null])
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'move-unknown' })
})

/**
 * A fake clock whose timers fire 5 ms after their time, as the real one's do after a sleep: libuv's monotonic timers
 * stop while the machine sleeps and `Date.now()` runs on, so once the lid opens a timer can be up to its whole delay
 * late by the clock; a wall clock stepped forward makes it late too.
 */
class LateClock extends FakeClock {
  override setTimeout(fn: () => void, ms: number): () => void {
    return super.setTimeout(fn, ms + 5)
  }
}

for (const [how, settle, wait] of SETTLED_BY)
  test(`a barrier ${how}, its timer 5 ms late, a slash command classified at its 30 s: what was behind it is not sent into the session, and fails when the timer fires (${wait})`, async (t) => {
    const { w, topic } = await running(t, new LateClock())
    const settled = w.clock.now()
    settle(w)
    w.clock.advance(MOVE_MS)
    assert.deepEqual(where(w, 'om_2'), ['queued', wait, settled], 'its timer not fired yet')
    const claimed = await w.via.inbound.claim(message(w, 'om_9', topic, { text: '/cost' }))
    assert.deepEqual(
      claimed,
      { outcome: 'first', state: 'sent' },
      'arriving at the 30 s, the barrier holds it back no more',
    )
    assert.deepEqual(
      where(w, 'om_2'),
      ['queued', wait, settled],
      'its wait is due: left to its timer, not decided again',
    )
    w.clock.advance(5)
    assert.deepEqual(where(w, 'om_2'), ['failed', null, null])
    assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: wait })
    assert.deepEqual(changes(w, 'om_2'), ['received', 'queued', 'failed'], 'never sent')
  })

test('a message queued again behind an earlier barrier queued again, that barrier withdrawn while the session waits for the person: decided as queued again, it is handed out, not turned away', async (t) => {
  const { w, topic } = await running(t)
  w.via.delivery.report('om_1~1', { outcome: 'dropped', reason: 'Claude Code refused it' })
  assert.equal(row(w, 'om_2').state, 'sent')
  assert.deepEqual(w.via.delivery.confirm('om_2~1', INSTANCE, true), { decision: 'execute' })
  await earlierBarrier(w, topic, 'om_0')
  w.via.delivery.report('om_2~1', { outcome: 'sessionLeft' })
  assert.deepEqual(w.via.delivery.confirm('om_0~1', INSTANCE, true), { decision: 'execute' })
  w.via.delivery.report('om_0~1', { outcome: 'sessionLeft' })
  assert.deepEqual([row(w, 'om_0').state, row(w, 'om_0').attempt], ['sent', 2])
  assert.deepEqual(where(w, 'om_2').slice(0, 2), ['queued', 'move'], 'queued again, behind om_0 not run yet')
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'permission', promptId: null })
  assert.deepEqual(w.via.delivery.withdraw('om_0'), { outcome: 'withdrawn' })
  assert.deepEqual([where(w, 'om_2'), row(w, 'om_2').attempt], [['sent', null, null], 2])
})

// --- a barrier to run yet, ahead of what was handed out ---------------------------------------------------------------

test('a /clear turned away, sent again ahead of a message handed out since: that message waits behind it again, and goes to the new session as it lands', async (t) => {
  const w = await coreWorld(t, { classify: (request) => ({ movesSession: request.text.startsWith('/clear') }) })
  const topic = await readySession(w)
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'permission', promptId: 'p1' })
  assert.equal(await claim(w, 'om_1', topic, '/clear'), 'rejected')
  w.via.sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: 'p1' })
  assert.equal(await claim(w, 'om_2', topic), 'sent')
  assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'done', state: 'sent' })
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', w.clock.now()])
  assert.deepEqual(listed(w), ['om_1~2'])
  assert.deepEqual(w.via.delivery.confirm('om_1~2', INSTANCE, true), { decision: 'execute' })
  w.via.delivery.report('om_1~2', { outcome: 'ran' })
  w.via.transaction.transaction(() => {
    w.via.sessions.upsert(registration('s2'))
    w.via.sessions.setLiveness('s2', 'attached')
    w.via.sessions.moved({ from: 's1', to: 's2', instances: [INSTANCE] })
  })
  assert.deepEqual([row(w, 'om_2').state, row(w, 'om_2').sessionId, row(w, 'om_2').attempt], ['sent', 's2', 1])
  assert.deepEqual(changes(w, 'om_2'), ['received', 'sent', 'queued', 'sent'])
})

test('a barrier unknown past its 30 s, then queued again ahead of a message handed out since: that one waits behind it; one confirmed already is left alone', async (t) => {
  const { w, topic } = await running(t)
  w.via.delivery.lost(INSTANCE)
  w.clock.advance(MOVE_MS)
  assert.equal(await claim(w, 'om_3', topic), 'sent')
  assert.equal(await claim(w, 'om_4', topic), 'sent')
  assert.deepEqual(w.via.delivery.confirm('om_3~1', 'instance-2', true), { decision: 'execute' })
  w.via.delivery.reconcile(INSTANCE, [])
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').attempt], ['sent', 2])
  assert.equal(row(w, 'om_3').state, 'submitting')
  assert.deepEqual(where(w, 'om_4'), ['queued', 'move', w.clock.now()])
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'permission', promptId: null })
  assert.deepEqual(w.via.delivery.withdraw('om_1'), { outcome: 'withdrawn' })
  assert.equal(row(w, 'om_4').state, 'sent', 'handed out before: the session waiting does not turn it away')
})

// --- withdrawn with its batch; a restart -----------------------------------------------------------------------------

test('a barrier withdrawn with what is behind it (the takeover turned off): each message behind it gets one inbound.state, rejected, never sent first', async (t) => {
  const { w, topic } = await behindBarrier(t)
  await claim(w, 'om_3', topic)
  w.commits.length = 0
  w.via.takeover.set('s1', false, 'test')
  assert.deepEqual(
    ['om_1', 'om_2', 'om_3'].map((key) => changes(w, key)),
    [['rejected'], ['rejected'], ['rejected']],
  )
  assert.deepEqual(row(w, 'om_3').reason, { code: 'not-taken-over' })
})

/** The other ways a session's unconfirmed messages are withdrawn (spec §4.3 "撤回"), each with what it gives them. */
const WITHDRAWN_BY: readonly [string, (w: World) => unknown, string, unknown][] = [
  [
    'the turn interrupted from Feishu (delivery.cancel)',
    async (w) => {
      w.via.sessions.setHolding('s1', 'answering')
      w.via.sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: 'p1' })
      assert.deepEqual(await w.via.delivery.cancel('s1', 'p1'), { outcome: 'sent' })
    },
    'rejected',
    { code: 'interrupted' },
  ],
  ['the session forgotten', (w) => w.via.sessions.forget('s1'), 'failed', { code: 'forgotten' }],
  ['the topic unbound', (w) => w.via.bindings.unbind('s1'), 'rejected', { code: 'unbound' }],
  ['the session blocked', (w) => w.via.sessions.setLiveness('s1', 'blocked'), 'rejected', { code: 'blocked' }],
]

for (const [by, withdraw, state, reason] of WITHDRAWN_BY)
  test(`a barrier withdrawn with what is behind it (${by}): each message behind it gets one inbound.state, ${state}, never sent first`, async (t) => {
    const { w, topic } = await behindBarrier(t)
    await claim(w, 'om_3', topic)
    w.commits.length = 0
    await withdraw(w)
    assert.deepEqual(
      ['om_1', 'om_2', 'om_3'].map((key) => changes(w, key)),
      [[state], [state], [state]],
    )
    assert.deepEqual([row(w, 'om_2').reason, row(w, 'om_3').reason], [reason, reason])
  })

test('a restart while what is behind a barrier waits for it to run: it waits on with no limit, and goes on once the barrier is surely not run', async (t) => {
  const { w, at } = await running(t)
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual(where(again, 'om_2'), ['queued', 'move', at])
  again.clock.advance(10 * MOVE_MS)
  assert.deepEqual(where(again, 'om_2'), ['queued', 'move', at], 'no limit across the restart either')
  again.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(where(again, 'om_2'), ['queued', 'move', at], 'the session reported: still behind the barrier')
  again.via.delivery.report('om_1~1', { outcome: 'dropped', reason: 'Claude Code refused it' })
  assert.deepEqual(where(again, 'om_2'), ['sent', null, null])
})

test('a restart while what is behind a barrier waits for it to land: the wait goes on from the stored moment', async (t) => {
  const { w } = await running(t)
  const ran = w.clock.now()
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  w.clock.advance(10_000)
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual(where(again, 'om_2'), ['queued', 'landing', ran])
  again.clock.advance(MOVE_MS - 10_001)
  assert.equal(row(again, 'om_2').state, 'queued')
  again.clock.advance(1)
  assert.deepEqual(row(again, 'om_2').reason, { code: 'timed-out', waitingFor: 'landing' })
})
