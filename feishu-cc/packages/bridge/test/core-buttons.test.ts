// The core seam for the buttons (ticket 38, spec §4.4 "按钮先校验状态", the state table's `awaiting_pick` and `rejected`
// cells): the selector's pick and "接管并发送", each a state change of its own, and the check every button makes first,
// across buttons: a second pick, "不发了" after "重新发送", and a press with an old attempt change nothing and answer
// that the state changed. "重新发送" and "不发了" themselves are ticket 34's (test/core-cells.test.ts). Each call goes
// through the kernel tokens, and each change of state is asserted on the core's event outlet.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Claimed, type CoreEvent, host } from '../src/host/contract.ts'
import { coreWorld, message, readySession, registration, settle, type World } from './core-world.ts'

/** The events of the commits since `from`, the inbound.state ones as [key, state, sessionId, attempt]. */
function since(w: World, from: number): unknown[] {
  return w.commits
    .slice(from)
    .flat()
    .map((event: CoreEvent) =>
      event.hook === 'inbound.state' ? [event.key, event.state, event.sessionId, event.attempt] : event.hook,
    )
}

/** A message of the main chat, claimed live: it waits for a pick. */
async function awaitingPick(w: World, key = 'om_hi'): Promise<void> {
  assert.equal(stateAfter(await w.via.inbound.claim(message(w, key, null, { text: 'hello' }))), 'awaiting_pick')
}

/** A message in the topic of `sessionId`, taken over and bound but never reported, that failed after 30 seconds. */
async function failed(w: World, key = 'om_1', sessionId = 's1'): Promise<string> {
  w.via.sessions.upsert(registration(sessionId))
  w.via.takeover.set(sessionId, true, 'test')
  const topic = (await w.via.bindings.ensure(sessionId)).threadId
  assert.equal(stateAfter(await w.via.inbound.claim(message(w, key, topic))), 'queued')
  w.clock.advance(30_000)
  assert.equal(w.via.inbound.get(key)?.state, 'failed')
  return topic
}

/** A message in the topic of s1, rejected because s1 was not taken over. */
async function notTakenOver(w: World, key = 'om_1'): Promise<void> {
  const topic = await readySession(w)
  w.via.takeover.set('s1', false, 'test')
  assert.equal(stateAfter(await w.via.inbound.claim(message(w, key, topic))), 'rejected')
}

/** Where a claim left its message; its outcome for one that has no state: `refused`, the allowlist turned it away. */
function stateAfter(claimed: Claimed): string {
  return 'state' in claimed ? claimed.state : claimed.outcome
}

test('awaiting_pick, a session picked: the path becomes pick, routed as a topic message into it, sent and listed', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  await awaitingPick(w)
  w.via.inbound.setNotice({ key: 'om_hi', state: 'awaiting_pick', attempt: 1 }, 'om_selector')
  const from = w.commits.length
  assert.deepEqual(await w.via.delivery.pick('om_hi', 's1'), { outcome: 'done', state: 'sent' })
  const row = w.via.inbound.get('om_hi')
  assert.deepEqual(
    [row?.path, row?.sessionId, row?.attempt, row?.waitingFor, row?.noticeCard, row?.originCard],
    ['pick', 's1', 1, null, null, 'om_selector'],
  )
  assert.deepEqual(w.via.delivery.listable('s1'), [
    { id: 'om_hi~1', key: 'om_hi', attempt: 1, kind: 'prompt', text: 'hello' },
  ])
  assert.deepEqual(since(w, from), [
    ['om_hi', 'received', 's1', 1],
    ['om_hi', 'sent', 's1', 1],
  ])
  await settle()
  assert.deepEqual(w.asked, [{ op: 'listableChanged', sessionId: 's1' }])
})

test('the selector picked A, then B: only A takes, and B answers that the state changed', async (t) => {
  const w = await coreWorld(t)
  await readySession(w, 'sA')
  await readySession(w, 'sB')
  await awaitingPick(w)
  assert.deepEqual(await w.via.delivery.pick('om_hi', 'sA'), { outcome: 'done', state: 'sent' })
  const from = w.commits.length
  assert.deepEqual(await w.via.delivery.pick('om_hi', 'sB'), { outcome: 'changed' })
  assert.deepEqual([w.via.inbound.get('om_hi')?.sessionId, w.via.inbound.get('om_hi')?.state], ['sA', 'sent'])
  assert.deepEqual([w.via.delivery.listable('sB'), w.commits.length], [[], from])
})

test('a message withdrawn while the selector is up is discarded, the selector kept as its card; a pick then changes nothing', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  await awaitingPick(w)
  w.via.inbound.setNotice({ key: 'om_hi', state: 'awaiting_pick', attempt: 1 }, 'om_selector')
  assert.deepEqual(w.via.delivery.withdraw('om_hi'), { outcome: 'withdrawn' })
  assert.deepEqual(await w.via.delivery.pick('om_hi', 's1'), { outcome: 'changed' })
  const row = w.via.inbound.get('om_hi')
  assert.deepEqual([row?.state, row?.originCard, w.via.delivery.listable('s1')], ['discarded', 'om_selector', []])
})

test('a pick goes through the table as a topic message does: a session not taken over turns it away, with "接管并发送"', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  w.via.takeover.set('s1', false, 'test')
  await awaitingPick(w)
  const from = w.commits.length
  assert.deepEqual(await w.via.delivery.pick('om_hi', 's1'), { outcome: 'done', state: 'rejected' })
  assert.deepEqual(w.via.inbound.get('om_hi')?.reason, { code: 'not-taken-over' })
  assert.deepEqual(since(w, from), [
    ['om_hi', 'received', 's1', 1],
    ['om_hi', 'rejected', 's1', 1],
  ])
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_hi', 1), { outcome: 'done', state: 'sent' })
})

test('a pick of a session that never registered turns the message away, and the core says nothing of that session’s scope', async (t) => {
  const w = await coreWorld(t)
  await awaitingPick(w)
  const trail = w.trail.length
  const picked = await w.via.delivery.pick('om_hi', 's9')
  assert.deepEqual([picked, w.via.inbound.get('om_hi')?.sessionId], [{ outcome: 'done', state: 'rejected' }, 's9'])
  assert.deepEqual(w.trail.slice(trail), [], 'a session not registered keeps its scope as it is')
})

test('a pick of a session taken over that has no topic turns the message away as unbound', async (t) => {
  const w = await coreWorld(t)
  w.via.sessions.upsert(registration('s1'))
  w.via.sessions.setLiveness('s1', 'attached')
  w.via.takeover.set('s1', true, 'test')
  await awaitingPick(w)
  assert.deepEqual(await w.via.delivery.pick('om_hi', 's1'), { outcome: 'done', state: 'rejected' })
  assert.deepEqual(w.via.inbound.get('om_hi')?.reason, { code: 'unbound' })
})

test('a pick after the 24 hours, or of a message that never waited for one, answers that the state changed', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  await awaitingPick(w)
  w.clock.advance(86_400_000)
  assert.deepEqual(await w.via.delivery.pick('om_hi', 's1'), { outcome: 'changed' })
  assert.equal(w.via.inbound.get('om_hi')?.state, 'discarded')
  assert.deepEqual(await w.via.delivery.pick('om_none', 's1'), { outcome: 'changed' })
})

test('a picked message that failed is sent again into the session picked by "重新发送", not back to a pick', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  await awaitingPick(w)
  await w.via.delivery.pick('om_hi', 's1')
  w.via.sessions.forget('s1')
  assert.equal(w.via.inbound.get('om_hi')?.state, 'failed')
  w.via.sessions.upsert(registration('s1'))
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(await w.via.delivery.resend('om_hi', 1), { outcome: 'done', state: 'sent' })
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_hi~2'],
  )
})

test('a picked message a crash left received goes into the session picked at the start', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text)
       VALUES ('om_hi', 'prompt', 's1', 'pick', 'received', 1, ?, 'hello')`,
    )
    .run(w.clock.now())
  const again = await w.reopen()
  await again.core.recover()
  again.via.sessions.setLiveness('s1', 'attached')
  assert.equal(again.via.inbound.get('om_hi')?.state, 'sent')
})

test('failed, "重新发送" then "不发了": only "重新发送" takes, and "不发了" with the old attempt changes nothing', async (t) => {
  const w = await coreWorld(t)
  await failed(w)
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'done', state: 'sent' })
  const from = w.commits.length
  assert.deepEqual(w.via.delivery.discard('om_1', 1), { outcome: 'changed' })
  assert.deepEqual([w.via.inbound.get('om_1')?.state, w.via.inbound.get('om_1')?.attempt], ['sent', 2])
  assert.equal(w.commits.length, from)
})

test('every button pressed with an old attempt answers that the state changed and changes nothing', async (t) => {
  const w = await coreWorld(t)
  await notTakenOver(w)
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_1', 1), { outcome: 'done', state: 'sent' })
  w.via.takeover.set('s1', false, 'test')
  assert.deepEqual([w.via.inbound.get('om_1')?.state, w.via.inbound.get('om_1')?.attempt], ['rejected', 2])
  const before = w.db.prepare('SELECT * FROM inbound').all()
  const from = w.commits.length
  const presses = [
    await w.via.delivery.takeoverAndSend('om_1', 1),
    await w.via.delivery.resend('om_1', 1),
    w.via.delivery.discard('om_1', 1),
  ]
  assert.deepEqual(presses, [{ outcome: 'changed' }, { outcome: 'changed' }, { outcome: 'changed' }])
  assert.deepEqual([w.db.prepare('SELECT * FROM inbound').all(), w.commits.length], [before, from])
  assert.equal(w.via.takeover.get('s1')?.enabled, false)
})

test('rejected for want of a takeover, "接管并发送": the takeover turns on and the message is routed again as a new attempt', async (t) => {
  const w = await coreWorld(t)
  await notTakenOver(w)
  const from = w.commits.length
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_1', 1), { outcome: 'done', state: 'sent' })
  const takeover = w.via.takeover.get('s1')
  assert.deepEqual([takeover?.enabled, takeover?.source], [true, 'takeoverAndSend'])
  const row = w.via.inbound.get('om_1')
  assert.deepEqual([row?.state, row?.attempt, row?.reason, row?.sendText], ['sent', 2, null, 'text of om_1'])
  assert.deepEqual(since(w, from), ['takeover.changed', ['om_1', 'received', 's1', 2], ['om_1', 'sent', 's1', 2]])
})

/** A plugin whose inbound.rewrite appends " [rewritten]" to every draft. */
const rewriter = host.plugin({
  name: 'rewriter',
  version: '1.0.0',
  'inbound.rewrite': (draft) => ({ text: `${draft.text} [rewritten]` }),
})

test('"接管并发送" on a message listed before its takeover went off lists a new id, rewritten once from the text as it came', async (t) => {
  const w = await coreWorld(t, { plugins: [rewriter] })
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  assert.equal(w.via.inbound.get('om_1')?.sendText, 'text of om_1 [rewritten]')
  w.via.takeover.set('s1', false, 'test')
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'i1', true), { decision: 'void' })
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_1', 1), { outcome: 'done', state: 'sent' })
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => [listed.id, listed.text]),
    [['om_1~2', 'text of om_1 [rewritten]']],
  )
  assert.deepEqual(w.via.delivery.confirm('om_1~2', 'i1', true), { decision: 'execute' })
})

test('"接管并发送" once the session is taken over again elsewhere: the message is sent, the takeover left as it is', async (t) => {
  const w = await coreWorld(t)
  await notTakenOver(w)
  w.via.takeover.set('s1', true, 'test')
  const from = w.commits.length
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_1', 1), { outcome: 'done', state: 'sent' })
  assert.equal(w.via.takeover.get('s1')?.source, 'test')
  assert.deepEqual(since(w, from), [
    ['om_1', 'received', 's1', 2],
    ['om_1', 'sent', 's1', 2],
  ])
})

test('"接管并发送" twice, or on a message turned away for another reason: the state changed', async (t) => {
  const w = await coreWorld(t)
  await notTakenOver(w)
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_1', 1), { outcome: 'done', state: 'sent' })
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_1', 1), { outcome: 'changed' })
  await failed(w, 'om_2', 's2')
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_2', 1), { outcome: 'changed' })
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: null })
  const topic = w.via.bindings.get('s1')?.threadId ?? null
  assert.equal(stateAfter(await w.via.inbound.claim(message(w, 'om_3', topic))), 'rejected')
  assert.deepEqual(await w.via.delivery.takeoverAndSend('om_3', 1), { outcome: 'changed' })
})
