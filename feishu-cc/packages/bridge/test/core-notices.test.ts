// The core seam for notices (ticket 38, spec §4.4 "在哪里提示"): a plugin records the notice it posted for a message's
// state (`inbound.setNotice`), and every message in a state the person is told about whose notice is not recorded has
// its state broadcast again, marked as a replay (`inbound.replayNotices`): on request, and once at the start, before the
// start moves anything. Replays are asserted on the core's event outlet.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Refused } from '../src/core/parts.ts'
import type { CoreEvent } from '../src/host/contract.ts'
import { CONNECTED_AT, coreWorld, message, readySession, thrownCause, type World } from './core-world.ts'

/** The replayed inbound.state events of the commits since `from`. */
function replays(w: World, from = 0): CoreEvent[] {
  return w.commits
    .slice(from)
    .flat()
    .filter((event) => event.hook === 'inbound.state' && event.replay)
}

/** The keys of the inbound.state events of the commits since `from`, replayed or not: [key, state, replay]. */
function broadcast(w: World, from: number): [string, string, boolean][] {
  return w.commits
    .slice(from)
    .flat()
    .flatMap((event) => (event.hook === 'inbound.state' ? [[event.key, event.state, event.replay]] : []))
}

/** One row in each state, keyed by its state and created in the order of INBOUND_STATES; the told ones on s1. */
function rowInEachState(w: World): void {
  const states = [
    'received',
    'awaiting_pick',
    'queued',
    'sent',
    'submitting',
    'delivered',
    'dropped',
    'failed',
    'unknown',
    'rejected',
    'discarded',
    'handled',
  ]
  const insert = w.db.prepare(
    `INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text, reason)
     VALUES (?, 'prompt', ?, 'live', ?, 2, ?, 'hi', ?)`,
  )
  for (const [i, state] of states.entries()) {
    const session = state === 'awaiting_pick' ? null : 's1'
    const reason = state === 'rejected' ? JSON.stringify({ code: 'blocked' }) : null
    insert.run(`om_${state}`, session, state, w.clock.now() + i, reason)
  }
}

test('each row in one of the six told states with no notice is replayed once, marked, in queue order; the others not', async (t) => {
  const w = await coreWorld(t)
  rowInEachState(w)
  assert.equal(w.via.inbound.replayNotices(), 6)
  assert.deepEqual(replays(w), [
    {
      hook: 'inbound.state',
      key: 'om_awaiting_pick',
      sessionId: null,
      state: 'awaiting_pick',
      attempt: 2,
      reason: null,
      replay: true,
    },
    {
      hook: 'inbound.state',
      key: 'om_dropped',
      sessionId: 's1',
      state: 'dropped',
      attempt: 2,
      reason: null,
      replay: true,
    },
    {
      hook: 'inbound.state',
      key: 'om_failed',
      sessionId: 's1',
      state: 'failed',
      attempt: 2,
      reason: null,
      replay: true,
    },
    {
      hook: 'inbound.state',
      key: 'om_unknown',
      sessionId: 's1',
      state: 'unknown',
      attempt: 2,
      reason: null,
      replay: true,
    },
    {
      hook: 'inbound.state',
      key: 'om_rejected',
      sessionId: 's1',
      state: 'rejected',
      attempt: 2,
      reason: { code: 'blocked' },
      replay: true,
    },
    {
      hook: 'inbound.state',
      key: 'om_discarded',
      sessionId: 's1',
      state: 'discarded',
      attempt: 2,
      reason: null,
      replay: true,
    },
  ])
  assert.equal(w.commits.length, 1)
})

test('after setNotice a row is not replayed again, while the others still are', async (t) => {
  const w = await coreWorld(t)
  rowInEachState(w)
  for (const state of ['awaiting_pick', 'dropped', 'failed', 'unknown', 'rejected'] as const)
    assert.equal(w.via.inbound.setNotice({ key: `om_${state}`, state, attempt: 2 }, `om_notice_${state}`), true)
  assert.equal(w.via.inbound.get('om_failed')?.noticeCard, 'om_notice_failed')
  const from = w.commits.length
  assert.equal(w.via.inbound.replayNotices(), 1)
  assert.deepEqual(broadcast(w, from), [['om_discarded', 'discarded', true]])
  w.via.inbound.setNotice({ key: 'om_discarded', state: 'discarded', attempt: 2 }, 'om_notice_discarded')
  assert.equal(w.via.inbound.replayNotices(), 0)
  assert.equal(w.commits.length, from + 1)
})

test('a notice is of the state it was recorded in: once the message moves on, its new state is replayed until noticed', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.takeover.set('s1', false, 'test')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.via.inbound.setNotice({ key: 'om_1', state: 'rejected', attempt: 1 }, 'om_notice')
  assert.equal(w.via.inbound.replayNotices(), 0)
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'plan', promptId: null })
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_1', 1), { outcome: 'done', state: 'rejected' })
  const row = w.via.inbound.get('om_1')
  assert.deepEqual([row?.reason, row?.noticeCard], [{ code: 'waiting', waitingFor: 'plan' }, null])
  const from = w.commits.length
  assert.equal(w.via.inbound.replayNotices(), 1)
  assert.deepEqual(broadcast(w, from), [['om_1', 'rejected', true]])
})

test('a notice that comes once its message moved on is not recorded: the new state is still replayed until noticed', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.takeover.set('s1', false, 'test')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'plan', promptId: null })
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_1', 1), { outcome: 'done', state: 'rejected' })
  // The notice of the first rejection comes now, late: the same state, an earlier attempt.
  assert.equal(w.via.inbound.setNotice({ key: 'om_1', state: 'rejected', attempt: 1 }, 'om_late'), false)
  // And one of a state the message never stood in at this attempt.
  assert.equal(w.via.inbound.setNotice({ key: 'om_1', state: 'failed', attempt: 2 }, 'om_wrong'), false)
  assert.equal(w.via.inbound.get('om_1')?.noticeCard, null)
  const from = w.commits.length
  assert.equal(w.via.inbound.replayNotices(), 1)
  assert.deepEqual(broadcast(w, from), [['om_1', 'rejected', true]])
  assert.equal(w.via.inbound.setNotice({ key: 'om_1', state: 'rejected', attempt: 2 }, 'om_notice'), true)
  assert.equal(w.via.inbound.get('om_1')?.noticeCard, 'om_notice')
  assert.equal(w.via.inbound.replayNotices(), 0)
})

test('setNotice of a message that is not there throws Refused, writing nothing', async (t) => {
  const w = await coreWorld(t)
  const cause = thrownCause(() => {
    w.via.inbound.setNotice({ key: 'om_none', state: 'failed', attempt: 1 }, 'om_card')
  })
  assert.ok(cause instanceof Refused)
  assert.match(cause.message, /om_none/)
})

test('in a plugin transaction, the replay goes out when it commits, and not when it rolls back; so does setNotice', async (t) => {
  const w = await coreWorld(t)
  rowInEachState(w)
  assert.throws(() =>
    w.via.transaction.transaction(() => {
      w.via.inbound.setNotice({ key: 'om_failed', state: 'failed', attempt: 2 }, 'om_card')
      w.via.inbound.replayNotices()
      throw new Error('rolled back')
    }),
  )
  assert.deepEqual([w.commits.length, w.via.inbound.get('om_failed')?.noticeCard], [0, null])
  w.via.transaction.transaction(() => {
    assert.equal(w.via.inbound.replayNotices(), 6)
    assert.equal(w.commits.length, 0)
  })
  assert.equal(replays(w).length, 6)
})

test('at the start, each told row with no notice is replayed once, before the start moves anything; what it moves is broadcast once', async (t) => {
  const w = await coreWorld(t)
  rowInEachState(w)
  w.via.inbound.setNotice({ key: 'om_dropped', state: 'dropped', attempt: 2 }, 'om_notice')
  await w.via.inbound.claim(message(w, 'om_hi', null))
  w.db.prepare(`UPDATE inbound SET waiting_since = ? WHERE key = 'om_hi'`).run(w.clock.now() - 86_400_000)
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, thread_id, path, state, attempt, create_time, text)
       VALUES ('om_offline', 'prompt', NULL, 'catchup', 'received', 1, ?, 'hi')`,
    )
    .run(CONNECTED_AT - 1)
  w.db.prepare(`DELETE FROM inbound WHERE key = 'om_received'`).run()
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual(broadcast(again, 0), [
    ['om_hi', 'awaiting_pick', true],
    ['om_awaiting_pick', 'awaiting_pick', true],
    ['om_failed', 'failed', true],
    ['om_unknown', 'unknown', true],
    ['om_rejected', 'rejected', true],
    ['om_discarded', 'discarded', true],
    ['om_hi', 'discarded', false],
    ['om_offline', 'discarded', false],
  ])
})

test('at the start, a told row that cannot be read is logged by its key as stored, an empty one too, and left out of the replay; the others are replayed', async (t) => {
  const w = await coreWorld(t)
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text, reason)
       VALUES ('om_bad', 'prompt', 'live', 'rejected', 1, 1, 'hi', '{"code":"nope"}'),
              ('om_good', 'prompt', 'live', 'failed', 1, 2, 'hi', NULL),
              ('', 'prompt', 'live', 'rejected', 1, 3, 'hi', 'not json')`,
    )
    .run()
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual(broadcast(again, 0), [['om_good', 'failed', true]])
  assert.deepEqual(
    again.logs.filter((line) => line.event === 'inbound.replay-unreadable').map((line) => line.extra?.detail),
    [{ key: 'om_bad' }, { key: '' }],
  )
})
