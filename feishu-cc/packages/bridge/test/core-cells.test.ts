// The core seam for the cells of spec §4.4's table that an instance's actions and the two buttons reach (ticket 34): a
// start asked by the wrong asker, asked again, or for an old attempt; each result reported, on time or late; an
// instance lost, and registering again; "重新发送" and "不发了"; and withdrawing. The fake adapter calls `confirm`,
// `report`, `lost`, `reconcile` and `withdraw` through the delivery token. Where a cell queues a message again, the
// test asserts only what ticket 34 owns: a new attempt (number up by one, `confirmed_by` and `result` cleared), its
// place in the queue kept, and the decision entry called; where the decision sends it is ticket 35's.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Decision, decide } from '../src/core/decide.ts'
import { type CoreEvent, host, type Inbound, type InboundState, type Result } from '../src/host/contract.ts'
import { coreWorld, message, readySession, settle, type World, type WorldOptions } from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

/** A world whose decision entry records each decision it makes. */
interface CellWorld extends World {
  readonly decided: Decision[]
}

async function world(t: Hooks, options: WorldOptions = {}): Promise<CellWorld> {
  const decided: Decision[] = []
  const w = await coreWorld(t, {
    ...options,
    decide: (facts, moment) => {
      const decision = decide(facts, moment)
      decided.push(decision)
      return decision
    },
  })
  return Object.assign(w, { decided })
}

/** Session s1 ready, and om_a, om_b, om_c claimed in its topic in that order: each `sent`. */
async function three(t: Hooks, options: WorldOptions = {}): Promise<CellWorld> {
  const w = await world(t, options)
  const topic = await readySession(w)
  const start = w.clock.now()
  for (const [i, key] of ['om_a', 'om_b', 'om_c'].entries())
    assert.deepEqual(await w.via.inbound.claim(message(w, key, topic, { createTime: start + i })), {
      outcome: 'first',
      state: 'sent',
    })
  return w
}

/** `three`, with om_b confirmed by instance-1: `submitting`. */
async function confirmed(t: Hooks, options: WorldOptions = {}): Promise<CellWorld> {
  const w = await three(t, options)
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'execute' })
  return w
}

/** `confirmed`, then instance-1 lost: om_b is `unknown`, with no result. */
async function lostOne(t: Hooks): Promise<CellWorld> {
  const w = await confirmed(t)
  w.via.delivery.lost('instance-1')
  assert.equal(row(w, 'om_b').state, 'unknown')
  return w
}

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** The last inbound.state event the outlet got. */
function lastState(w: World): Extract<CoreEvent, { hook: 'inbound.state' }> | undefined {
  return w.commits
    .flat()
    .filter((event) => event.hook === 'inbound.state')
    .at(-1)
}

/** Asserts that om_b moved to `state` and the outlet got it, with the attempt it stands as. */
function movedTo(w: World, state: InboundState, attempt = 1): void {
  assert.equal(row(w, 'om_b').state, state)
  assert.deepEqual(
    [lastState(w)?.key, lastState(w)?.state, lastState(w)?.attempt],
    ['om_b', state, attempt],
    'the outlet got the change',
  )
}

/**
 * Asserts that om_b was queued again where it stood, as attempt `attempt`: nobody confirmed it, nothing reported, still
 * between om_a and om_c, the decision entry called once since `decidedBefore`, and it stands where that decided, which
 * the outlet got.
 */
function requeued(w: CellWorld, decidedBefore: number, attempt = 2): void {
  const now = row(w, 'om_b')
  assert.deepEqual([now.attempt, now.confirmedBy, now.result], [attempt, null, null], 'a new attempt')
  assert.equal(w.decided.length, decidedBefore + 1, 'the decision entry was called')
  assert.equal(now.state, w.decided.at(-1)?.state, 'it stands where the decision entry sent it')
  assert.deepEqual(
    w.via.delivery.queue('s1').map((queued) => queued.key),
    ['om_a', 'om_b', 'om_c'],
    'its place in the queue kept: between om_a and om_c',
  )
  assert.deepEqual([lastState(w)?.key, lastState(w)?.attempt, lastState(w)?.state], ['om_b', attempt, now.state])
}

/** The requests the fake adapter got that say the commands a session may list changed (a resume is not one). */
function told(w: World): number {
  return w.asked.filter((request) => request.op === 'listableChanged').length
}

// --- queued ------------------------------------------------------------------------------------------------------

test('queued: 不发了 (withdrawing it): discarded', async (t) => {
  const w = await world(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_b', topic))
  assert.equal(row(w, 'om_b').state, 'queued')
  assert.deepEqual(w.via.delivery.discard('om_b', 1), { outcome: 'done', state: 'discarded' })
  movedTo(w, 'discarded')
  assert.deepEqual(w.via.delivery.queue('s1'), [])
})

// --- sent --------------------------------------------------------------------------------------------------------

test('sent: the wrong asker asks to start it: void, queued again where it stood, again names the new attempt', async (t) => {
  const w = await three(t)
  const decided = w.decided.length
  const toldBefore = told(w)
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', false), { decision: 'void', again: 'om_b~2' })
  requeued(w, decided)
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_a~1', 'om_b~2', 'om_c~1'],
  )
  await settle()
  assert.equal(told(w), toldBefore + 1, 'the adapter is told, once the change committed')
})

test('sent: a start asked again for an attempt already voided: void again, again names the attempt it stands as now, no new attempt', async (t) => {
  const w = await three(t)
  w.via.delivery.confirm('om_b~1', 'instance-1', false)
  const commits = w.commits.length
  for (const right of [false, true])
    assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', right), { decision: 'void', again: 'om_b~2' })
  assert.deepEqual([row(w, 'om_b').attempt, row(w, 'om_b').state], [2, 'sent'])
  assert.equal(w.commits.length, commits, 'nothing changed')
})

test('sent: 不发了 (withdrawing it): discarded, listed no more', async (t) => {
  const w = await three(t)
  assert.deepEqual(w.via.delivery.discard('om_b', 1), { outcome: 'done', state: 'discarded' })
  movedTo(w, 'discarded')
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_a~1', 'om_c~1'],
  )
})

// --- submitting --------------------------------------------------------------------------------------------------

const SETTLED: readonly [Result, InboundState][] = [
  [{ outcome: 'dropped', reason: 'Esc was just pressed' }, 'dropped'],
  [{ outcome: 'unsupported', reason: 'this mod cannot run bash commands' }, 'failed'],
  [{ outcome: 'failed', error: 'submit threw: session is closing' }, 'unknown'],
]

for (const [result, state] of SETTLED) {
  test(`submitting: reported ${result.outcome}: ${state}, the result (and its text) recorded`, async (t) => {
    const w = await confirmed(t)
    w.via.delivery.report('om_b~1', result)
    movedTo(w, state)
    assert.deepEqual(row(w, 'om_b').result, result)
    assert.equal(row(w, 'om_b').confirmedBy, 'instance-1')
  })
}

test('submitting: reported sessionLeft: queued again where it stood', async (t) => {
  const w = await confirmed(t)
  const decided = w.decided.length
  w.via.delivery.report('om_b~1', { outcome: 'sessionLeft' })
  requeued(w, decided)
})

for (const right of [true, false]) {
  test(`submitting: the instance that confirmed it asks to start it again (right asker ${String(right)}): void, queued again where it stood, again names the new attempt`, async (t) => {
    const w = await confirmed(t)
    const decided = w.decided.length
    assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', right), { decision: 'void', again: 'om_b~2' })
    requeued(w, decided)
  })
}

test('submitting: the instance that confirmed it is lost: unknown', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.lost('instance-2')
  assert.equal(row(w, 'om_b').state, 'submitting', 'another instance lost changes nothing')
  w.via.delivery.lost('instance-1')
  movedTo(w, 'unknown')
  assert.deepEqual([row(w, 'om_b').confirmedBy, row(w, 'om_b').result], ['instance-1', null])
})

test('lost reaches what the instance confirmed on every session: its ids are the adapter’s, not tied to one session', async (t) => {
  const w = await confirmed(t)
  const topic = await readySession(w, 's2')
  await w.via.inbound.claim(message(w, 'om_s2', topic))
  w.via.delivery.confirm('om_s2~1', 'instance-1', true)
  w.via.delivery.lost('instance-1')
  assert.deepEqual(
    ['om_b', 'om_s2'].map((key) => row(w, key).state),
    ['unknown', 'unknown'],
  )
})

test('submitting: that instance registers again without it: queued again where it stood; one it lists still running stays', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.confirm('om_a~1', 'instance-1', true)
  const decided = w.decided.length
  w.via.delivery.reconcile('instance-2', [])
  assert.equal(row(w, 'om_b').state, 'submitting', 'another instance’s registration changes nothing')
  w.via.delivery.reconcile('instance-1', [{ id: 'om_a~1' }])
  requeued(w, decided)
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_a').attempt], ['submitting', 1])
})

test('submitting: that instance registers again with its result: taken as reported; a done for it after only acknowledged', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.reconcile('instance-1', [{ id: 'om_b~1', result: { outcome: 'ran', text: 'compacted' } }])
  movedTo(w, 'delivered')
  assert.deepEqual(row(w, 'om_b').result, { outcome: 'ran', text: 'compacted' })
  const commits = w.commits.length
  w.via.delivery.report('om_b~1', { outcome: 'accepted' })
  assert.deepEqual(row(w, 'om_b').result, { outcome: 'ran', text: 'compacted' })
  assert.equal(w.commits.length, commits)
})

// --- dropped, failed ---------------------------------------------------------------------------------------------

for (const [result, state] of SETTLED.slice(0, 2)) {
  test(`${state}: 重新发送: a new attempt, routed again`, async (t) => {
    const w = await confirmed(t)
    w.via.delivery.report('om_b~1', result)
    assert.deepEqual(await w.via.delivery.resend('om_b', 1), { outcome: 'done', state: 'sent' })
    resent(w)
  })
}

/** Asserts that om_b was routed again as attempt 2: received, then sent, listed between om_a and om_c. */
function resent(w: World): void {
  const now = row(w, 'om_b')
  assert.deepEqual([now.state, now.attempt, now.confirmedBy, now.result, now.reason], ['sent', 2, null, null, null])
  const last = w.commits
    .slice(-2)
    .map((events) =>
      events.map((event) => (event.hook === 'inbound.state' ? [event.state, event.attempt] : event.hook)),
    )
  assert.deepEqual(last, [[['received', 2]], [['sent', 2]]])
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_a~1', 'om_b~2', 'om_c~1'],
  )
}

// --- unknown -----------------------------------------------------------------------------------------------------

const LATE: readonly [Result, InboundState][] = [
  [{ outcome: 'accepted' }, 'delivered'],
  [{ outcome: 'ran', text: 'done' }, 'delivered'],
  [{ outcome: 'dialog' }, 'delivered'],
  [{ outcome: 'dropped', reason: 'Esc was just pressed' }, 'dropped'],
  [{ outcome: 'unsupported', reason: 'this mod cannot run it' }, 'failed'],
]

for (const [result, state] of LATE) {
  test(`unknown, not reported: its result ${result.outcome} comes late: ${state}`, async (t) => {
    const w = await lostOne(t)
    w.via.delivery.report('om_b~1', result)
    movedTo(w, state)
    assert.deepEqual(row(w, 'om_b').result, result)
  })
}

test('unknown, not reported: sessionLeft comes late: queued again where it stood', async (t) => {
  const w = await lostOne(t)
  const decided = w.decided.length
  w.via.delivery.report('om_b~1', { outcome: 'sessionLeft' })
  requeued(w, decided)
})

test('unknown, not reported: failed comes late: recorded, still unknown, and final', async (t) => {
  const w = await lostOne(t)
  const failed: Result = { outcome: 'failed', error: 'submit threw' }
  const before = w.commits.length
  w.via.delivery.report('om_b~1', failed)
  assert.equal(w.commits.length, before + 1, 'recording it is a commit of its own, with its event')
  movedTo(w, 'unknown')
  assert.deepEqual(row(w, 'om_b').result, failed)
  const commits = w.commits.length
  w.via.delivery.report('om_b~1', { outcome: 'accepted' })
  w.via.delivery.reconcile('instance-1', [])
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void' })
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt, row(w, 'om_b').result], ['unknown', 1, failed])
  assert.equal(w.commits.length, commits)
})

test('unknown, not reported: the instance that confirmed it registers again without it: queued again where it stood', async (t) => {
  const w = await lostOne(t)
  const decided = w.decided.length
  w.via.delivery.reconcile('instance-1', [])
  requeued(w, decided)
})

for (const right of [true, false]) {
  test(`unknown, not reported: the instance that confirmed it asks to start it again (right asker ${String(right)}): void, queued again, again names the new attempt`, async (t) => {
    const w = await lostOne(t)
    assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-2', true), { decision: 'void' }, 'another instance')
    assert.equal(row(w, 'om_b').state, 'unknown')
    const decided = w.decided.length
    assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', right), { decision: 'void', again: 'om_b~2' })
    requeued(w, decided)
  })
}

test('unknown, reported failed: neither reconciling nor a start asked again by its instance touches it; again is empty', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.report('om_b~1', { outcome: 'failed', error: 'submit threw' })
  const commits = w.commits.length
  w.via.delivery.reconcile('instance-1', [])
  for (const right of [true, false])
    assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', right), { decision: 'void' })
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt], ['unknown', 1])
  assert.equal(w.commits.length, commits)
})

test('unknown: 重新发送: a new attempt, routed again', async (t) => {
  const w = await lostOne(t)
  assert.deepEqual(await w.via.delivery.resend('om_b', 1), { outcome: 'done', state: 'sent' })
  resent(w)
})

test('unknown: 不发了: discarded', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.report('om_b~1', { outcome: 'failed', error: 'submit threw' })
  assert.deepEqual(w.via.delivery.discard('om_b', 1), { outcome: 'done', state: 'discarded' })
  movedTo(w, 'discarded')
})

// --- rejected ----------------------------------------------------------------------------------------------------

test('rejected for another reason than no takeover: 重新发送: a new attempt, routed again, rewritten once from the text as it came', async (t) => {
  let vetoing = true
  const interceptor = host.plugin({
    name: 'interceptor',
    version: '1.0.0',
    'inbound.rewrite': (draft) => ({ text: `${draft.text} (rewritten)` }),
    'inbound.veto': () => (vetoing ? 'not now' : undefined),
  })
  const w = await world(t, { plugins: [interceptor] })
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_b', topic, { text: 'hello' }))
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').reason], ['rejected', { code: 'vetoed', text: 'not now' }])
  vetoing = false
  assert.deepEqual(await w.via.delivery.resend('om_b', 1), { outcome: 'done', state: 'sent' })
  const now = row(w, 'om_b')
  assert.deepEqual([now.attempt, now.reason, now.sendText], [2, null, 'hello (rewritten)'])
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => [listed.id, listed.text]),
    [['om_b~2', 'hello (rewritten)']],
  )
  assert.deepEqual([lastState(w)?.state, lastState(w)?.attempt], ['sent', 2])
})

test('rejected for want of a takeover: 重新发送 is not for it: the state changed, nothing changes', async (t) => {
  const w = await world(t)
  const topic = await readySession(w)
  w.via.takeover.set('s1', false, 'test')
  await w.via.inbound.claim(message(w, 'om_b', topic))
  assert.equal(row(w, 'om_b').state, 'rejected')
  const commits = w.commits.length
  assert.deepEqual(await w.via.delivery.resend('om_b', 1), { outcome: 'changed' })
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt], ['rejected', 1])
  assert.equal(w.commits.length, commits)
})

// --- any ---------------------------------------------------------------------------------------------------------

test('any state: a done for an attempt never confirmed is ignored and logged', async (t) => {
  const w = await three(t)
  const commits = w.commits.length
  w.via.delivery.report('om_b~1', { outcome: 'accepted' })
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').result], ['sent', null])
  assert.equal(w.commits.length, commits)
  assert.deepEqual(w.logs.at(-1), {
    level: 'info',
    event: 'delivery.report-ignored',
    extra: { detail: { commandId: 'om_b~1', state: 'sent' } },
  })
})

// --- what holds across the cells ---------------------------------------------------------------------------------

test('again is empty when the message was not queued again: withdrawn, confirmed by another instance, reported failed', async (t) => {
  const w = await confirmed(t)
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-2', true), { decision: 'void' }, 'confirmed by another')
  w.via.delivery.withdraw('om_a')
  assert.deepEqual(w.via.delivery.confirm('om_a~1', 'instance-1', false), { decision: 'void' }, 'withdrawn')
  w.via.delivery.report('om_b~1', { outcome: 'failed', error: 'threw' })
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void' }, 'reported failed')
})

test('withdraw finds the latest attempt from any attempt’s id: discarded, listed no more; a start for it is void and not queued again', async (t) => {
  const w = await three(t)
  w.via.delivery.confirm('om_b~1', 'instance-1', false)
  w.via.delivery.confirm('om_b~2', 'instance-1', false)
  assert.equal(row(w, 'om_b').attempt, 3)
  assert.deepEqual(w.via.delivery.withdraw('om_b~1'), { outcome: 'withdrawn' })
  movedTo(w, 'discarded', 3)
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_a~1', 'om_c~1'],
  )
  const decided = w.decided.length
  for (const id of ['om_b~3', 'om_b~2'])
    assert.deepEqual(w.via.delivery.confirm(id, 'instance-1', false), { decision: 'void' }, id)
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt, w.decided.length], ['discarded', 3, decided])
  assert.deepEqual(w.via.delivery.withdraw('om_c~1'), { outcome: 'withdrawn' }, 'the current attempt’s id')
  assert.deepEqual(w.via.delivery.withdraw('om_a'), { outcome: 'withdrawn' }, 'the message’s key')
})

test('withdraw leaves a command that may have run (submitting, delivered, unknown) as it is and says it was sent already', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.confirm('om_a~1', 'instance-1', true)
  w.via.delivery.report('om_a~1', { outcome: 'accepted' })
  const commits = w.commits.length
  assert.deepEqual(w.via.delivery.withdraw('om_b~1'), { outcome: 'already-sent' }, 'submitting')
  assert.deepEqual(w.via.delivery.withdraw('om_a'), { outcome: 'already-sent' }, 'delivered')
  assert.equal(w.commits.length, commits)
  w.via.delivery.lost('instance-1')
  assert.deepEqual(w.via.delivery.withdraw('om_b'), { outcome: 'already-sent' }, 'unknown')
  assert.deepEqual(
    ['om_a', 'om_b'].map((key) => [row(w, key).state, row(w, key).attempt]),
    [
      ['delivered', 1],
      ['unknown', 1],
    ],
  )
  assert.equal(w.commits.length, commits + 1, 'only lost committed')
})

test('withdraw on a message that waits for nothing (did not run: dropped, failed, rejected, discarded), or on none, is not waiting', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.report('om_b~1', { outcome: 'dropped', reason: 'Esc' })
  w.via.delivery.confirm('om_a~1', 'instance-1', true)
  w.via.delivery.report('om_a~1', { outcome: 'unsupported', reason: 'cannot' })
  w.via.delivery.discard('om_c', 1)
  w.via.takeover.set('s1', false, 'test')
  await w.via.inbound.claim(message(w, 'om_r', 'omt_s1'))
  assert.deepEqual(
    ['om_a', 'om_b', 'om_c', 'om_r'].map((key) => row(w, key).state),
    ['failed', 'dropped', 'discarded', 'rejected'],
  )
  const commits = w.commits.length
  for (const id of ['om_a~1', 'om_b', 'om_c', 'om_r', 'om_x', 'om_x~1', 'not an id'])
    assert.deepEqual(w.via.delivery.withdraw(id), { outcome: 'not-waiting' }, id)
  assert.equal(w.commits.length, commits)
})

test('withdraw takes back a message that waits for a pick, its selector kept as the card its notice goes on, and one still on its way in, whose route then writes nothing', async (t) => {
  const gate = Promise.withResolvers<{ readonly text: string }>()
  const rewriter = host.plugin({ name: 'rewriter', version: '1.0.0', 'inbound.rewrite': () => gate.promise })
  const w = await coreWorld(t, { plugins: [rewriter] })
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_main', null))
  w.via.inbound.setNotice({ key: 'om_main', state: 'awaiting_pick', attempt: 1 }, 'om_selector')
  assert.deepEqual(w.via.delivery.withdraw('om_main'), { outcome: 'withdrawn' })
  assert.deepEqual([row(w, 'om_main').state, row(w, 'om_main').originCard], ['discarded', 'om_selector'])
  const claimed = w.via.inbound.claim(message(w, 'om_in', topic))
  await settle()
  assert.deepEqual(w.via.delivery.withdraw('om_in'), { outcome: 'withdrawn' })
  gate.resolve({ text: 'rewritten' })
  assert.deepEqual(await claimed, { outcome: 'first', state: 'discarded' })
  assert.deepEqual(w.via.delivery.listable('s1'), [])
})

test('lost and reconcile look at the current attempt only: what an instance confirmed of an earlier one does not count', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.confirm('om_b~1', 'instance-1', false)
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt, row(w, 'om_b').confirmedBy], ['sent', 2, null])
  const commits = w.commits.length
  w.via.delivery.lost('instance-1')
  w.via.delivery.reconcile('instance-1', [])
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt], ['sent', 2])
  assert.equal(w.commits.length, commits)
  w.via.delivery.confirm('om_b~2', 'instance-2', true)
  w.via.delivery.lost('instance-1')
  assert.equal(row(w, 'om_b').state, 'submitting')
  w.via.delivery.lost('instance-2')
  assert.equal(row(w, 'om_b').state, 'unknown')
})

test('重新发送 and 不发了 on a message in another state, or as another attempt: the state changed, nothing changes', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.report('om_b~1', { outcome: 'dropped', reason: 'Esc' })
  w.via.delivery.confirm('om_a~1', 'instance-1', true)
  w.via.delivery.report('om_a~1', { outcome: 'accepted' })
  const commits = w.commits.length
  for (const [key, attempt] of [
    ['om_b', 2],
    ['om_b', 0],
    ['om_c', 1],
    ['om_a', 1],
    ['om_x', 1],
  ] as const)
    assert.deepEqual(
      await w.via.delivery.resend(key, attempt),
      { outcome: 'changed' },
      `resend ${key} ${String(attempt)}`,
    )
  for (const [key, attempt] of [
    ['om_c', 2],
    ['om_b', 1],
    ['om_a', 1],
    ['om_x', 1],
  ] as const)
    assert.deepEqual(w.via.delivery.discard(key, attempt), { outcome: 'changed' }, `discard ${key} ${String(attempt)}`)
  assert.deepEqual(
    ['om_a', 'om_b', 'om_c'].map((key) => [row(w, key).state, row(w, key).attempt]),
    [
      ['delivered', 1],
      ['dropped', 1],
      ['sent', 1],
    ],
  )
  assert.equal(w.commits.length, commits)
  assert.deepEqual(await w.via.delivery.resend('om_b', 1), { outcome: 'done', state: 'sent' })
  assert.deepEqual(await w.via.delivery.resend('om_b', 1), { outcome: 'changed' }, 'a second press of the same button')
})

test('a message queued again inside the adapter’s transaction tells the adapter only once that commits, and never when it rolls back', async (t) => {
  const w = await three(t)
  await settle()
  const before = told(w)
  w.via.transaction.transaction(() => {
    w.via.delivery.confirm('om_b~1', 'instance-1', false)
    w.via.delivery.confirm('om_c~1', 'instance-1', false)
  })
  await settle()
  assert.equal(told(w), before + 2)
  assert.throws(() =>
    w.via.transaction.transaction(() => {
      w.via.delivery.confirm('om_a~1', 'instance-1', false)
      throw new Error('the adapter fails before it answers')
    }),
  )
  w.via.delivery.discard('om_c', 2)
  await settle()
  assert.equal(told(w), before + 2, 'not by the commit after the rollback either')
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_a').attempt], ['sent', 1])
})

test('a message queued again as queued (the session detached) does not tell the adapter; a void for it still names it in again', async (t) => {
  const w = await confirmed(t)
  await settle()
  const before = told(w)
  w.via.sessions.setLiveness('s1', 'detached')
  w.via.delivery.reconcile('instance-1', [])
  assert.deepEqual(w.via.delivery.confirm('om_c~1', 'instance-1', false), { decision: 'void', again: 'om_c~2' })
  await settle()
  assert.deepEqual(
    ['om_b', 'om_c'].map((key) => [row(w, key).state, row(w, key).attempt]),
    [
      ['queued', 2],
      ['queued', 2],
    ],
  )
  assert.equal(told(w), before)
})

// --- across a crash ----------------------------------------------------------------------------------------------

test('crash after a start voided and queued the message again: the new core has the new attempt where it stood, and executes it once', async (t) => {
  const w = await three(t)
  w.via.delivery.confirm('om_b~1', 'instance-1', false)
  const after = await w.reopen()
  assert.deepEqual(
    [row(after, 'om_b').state, row(after, 'om_b').attempt, row(after, 'om_b').confirmedBy],
    ['sent', 2, null],
  )
  assert.deepEqual(
    after.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_a~1', 'om_b~2', 'om_c~1'],
  )
  assert.deepEqual(after.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void', again: 'om_b~2' })
  assert.deepEqual(after.via.delivery.confirm('om_b~2', 'instance-1', true), { decision: 'execute' })
  assert.deepEqual(after.via.delivery.confirm('om_b~2', 'instance-2', true), { decision: 'void' })
})

test('crash after confirm committed, before the answer reached the mod: the same instance, still the right asker, asks again: void, queued again; the new attempt executes once', async (t) => {
  const w = await confirmed(t)
  const after = await w.reopen()
  after.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(after.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void', again: 'om_b~2' })
  assert.deepEqual(
    [row(after, 'om_b').state, row(after, 'om_b').attempt, row(after, 'om_b').confirmedBy],
    ['sent', 2, null],
  )
  assert.deepEqual(after.via.delivery.confirm('om_b~2', 'instance-1', true), { decision: 'execute' })
  assert.deepEqual(after.via.delivery.confirm('om_b~2', 'instance-2', true), { decision: 'void' })
  assert.deepEqual(
    after.via.delivery.confirm('om_b~1', 'instance-1', true),
    { decision: 'void' },
    'the old attempt: confirmed now',
  )
})

test('crash after an instance was lost: the new core has it unknown, confirmed by that instance; nobody gets it to execute', async (t) => {
  const w = await lostOne(t)
  const after = await w.reopen()
  after.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(
    [row(after, 'om_b').state, row(after, 'om_b').confirmedBy, row(after, 'om_b').result],
    ['unknown', 'instance-1', null],
  )
  assert.deepEqual(after.via.delivery.confirm('om_b~1', 'instance-2', true), { decision: 'void' })
  assert.deepEqual(
    after.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_a~1', 'om_c~1'],
  )
  after.via.delivery.reconcile('instance-1', [])
  assert.deepEqual([row(after, 'om_b').state, row(after, 'om_b').attempt], ['sent', 2], 'its instance reconciles after')
})

test('crash after reconciling queued the message again: the new core has the new attempt; the old attempt’s done changes nothing', async (t) => {
  const w = await confirmed(t)
  w.via.delivery.reconcile('instance-1', [])
  const after = await w.reopen()
  assert.deepEqual(
    [row(after, 'om_b').state, row(after, 'om_b').attempt, row(after, 'om_b').confirmedBy],
    ['sent', 2, null],
  )
  after.via.delivery.report('om_b~1', { outcome: 'accepted' })
  assert.deepEqual([row(after, 'om_b').state, row(after, 'om_b').result], ['sent', null])
  assert.deepEqual(after.via.delivery.confirm('om_b~2', 'instance-1', true), { decision: 'execute' })
})
