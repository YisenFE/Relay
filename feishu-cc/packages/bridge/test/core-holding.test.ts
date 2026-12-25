// The core seam for whether the session's holder answers (M6 ticket 17, spec §4.4 "M6 加的行": "持有者答不答", "交接
// 中", "终端没有响应"; §4.2 `sessions.holding`, `inbound.requeued`; §4.3 "变成 detached"): `sessions.setHolding`, the
// waits for a handover and for a holder not answering, their 30 seconds, what they come to as the holder answers again
// or the session detaches or is blocked, a report made in the adapter's setup() at a restart, and the messages queued
// again, which a holder waiting for the person does not turn away. Real SQLite in a temporary directory, the fake
// clock, the fake adapter through the kernel's tokens.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Refused } from '../src/core/parts.ts'
import { WAITS } from '../src/core/waits.ts'
import type { CoreEvent, Holding, Inbound } from '../src/host/contract.ts'
import { AGENT, coreWorld, message, readySession, registration, settle, thrownCause, type World } from './core-world.ts'

const HOLDER_MS = WAITS.handover.limitMs
const RESUME_MS = WAITS.resume.limitMs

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

/** Whether the row of `key` is marked as queued again (`inbound.requeued`), read straight from the store. */
function requeued(w: World, key: string): unknown {
  return w.db.prepare('SELECT requeued FROM inbound WHERE key = ?').get(key)?.['requeued']
}

/** The inbound.state events the outlet got for `key`, as [state, attempt, reason]. */
function changes(w: World, key: string): [string, number, unknown][] {
  return w.commits
    .flat()
    .flatMap((event: CoreEvent) =>
      event.hook === 'inbound.state' && event.key === key ? [[event.state, event.attempt, event.reason]] : [],
    )
}

/** The ids the holder of s1 may be given now. */
function listed(w: World): string[] {
  return w.via.delivery.listable('s1').map((item) => item.id)
}

/** Session s1 ready and its holder answering, and om_a claimed in its topic: `sent`. Returns the world and topic. */
async function answering(t: Parameters<typeof coreWorld>[0]): Promise<{ w: World; topic: string }> {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setHolding('s1', 'answering')
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_a', topic)), { outcome: 'first', state: 'sent' })
  w.clock.advance(1000)
  return { w, topic }
}

/** Claims `key` in `topic`, created now, and returns where it went. */
async function claim(w: World, key: string, topic: string): Promise<string> {
  const claimed = await w.via.inbound.claim(message(w, key, topic))
  assert.ok(claimed.outcome === 'first', JSON.stringify(claimed))
  return claimed.state
}

// --- the action --------------------------------------------------------------------------------------------------

test('sessions.setHolding writes whether the holder answers and since when, only when it changes; raises nothing; a session not registered is refused; the core made again clears both', async (t) => {
  const w = await coreWorld(t)
  const start = w.clock.now()
  w.via.sessions.upsert(registration('s1'))
  w.via.sessions.setLiveness('s1', 'attached')
  w.commits.length = 0
  const first = w.via.sessions.setHolding('s1', 'answering')
  assert.deepEqual([first.holding, first.holdingSince], ['answering', start])
  w.clock.advance(1000)
  const same = w.via.sessions.setHolding('s1', 'answering')
  assert.deepEqual([same.holding, same.holdingSince], ['answering', start], 'the same value: since when stays')
  const handover = w.via.sessions.setHolding('s1', 'handover')
  assert.deepEqual([handover.holding, handover.holdingSince], ['handover', start + 1000])
  assert.deepEqual(w.via.sessions.get('s1'), handover)
  assert.deepEqual(w.commits.flat(), [], 'no event: the holder’s answer is no state of a message')
  assert.ok(thrownCause(() => w.via.sessions.setHolding('nobody', 'answering')) instanceof Refused)
  const again = await w.reopen()
  const session = again.via.sessions.get('s1')
  assert.deepEqual([session?.holding, session?.holdingSince], [null, null])
})

// --- 交接中 -------------------------------------------------------------------------------------------------------

test('交接中: what was handed out waits for the handover from its start, still sent and listed, with no event; what arrives meanwhile is queued from its arrival; each fails 30 s on', async (t) => {
  const { w, topic } = await answering(t)
  const began = w.clock.now()
  const before = changes(w, 'om_a').length
  w.via.sessions.setHolding('s1', 'handover')
  assert.deepEqual(where(w, 'om_a'), ['sent', 'handover', began])
  assert.equal(changes(w, 'om_a').length, before, 'its state did not change: no inbound.state')
  assert.deepEqual(listed(w), ['om_a~1'])
  w.clock.advance(5000)
  assert.equal(await claim(w, 'om_b', topic), 'queued')
  assert.deepEqual(where(w, 'om_b'), ['queued', 'handover', began + 5000])
  w.clock.advance(HOLDER_MS - 5001)
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_b').state], ['sent', 'queued'])
  w.clock.advance(1)
  assert.deepEqual(where(w, 'om_a'), ['failed', null, null])
  assert.deepEqual(row(w, 'om_a').reason, { code: 'timed-out', waitingFor: 'handover' })
  assert.deepEqual(listed(w), [], 'failed: taken back, listed no more')
  w.clock.advance(5000)
  assert.deepEqual(row(w, 'om_b').state, 'failed')
  assert.deepEqual(row(w, 'om_b').reason, { code: 'timed-out', waitingFor: 'handover' })
})

test('交接中, then the new holder answers: what was handed out stops counting and stays sent, what was queued is handed out in order, and nothing fails later', async (t) => {
  const { w, topic } = await answering(t)
  w.via.sessions.setHolding('s1', 'handover')
  await claim(w, 'om_b', topic)
  w.clock.advance(10_000)
  w.trail.length = 0
  w.via.sessions.setHolding('s1', 'answering')
  assert.deepEqual(where(w, 'om_a'), ['sent', null, null])
  assert.deepEqual(where(w, 'om_b'), ['sent', null, null])
  assert.deepEqual(listed(w), ['om_a~1', 'om_b~1'])
  await settle()
  assert.deepEqual(w.trail, ['open s1', 'told s1'])
  w.clock.advance(2 * HOLDER_MS)
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_b').state], ['sent', 'sent'])
})

// --- 终端没有响应 -------------------------------------------------------------------------------------------------

test('终端没有响应: what was handed out before and what arrives within 30 s wait together from when it was judged and fail at the same moment; one arriving past that fails at once, not answering', async (t) => {
  const { w, topic } = await answering(t)
  const judged = w.clock.now()
  w.via.sessions.setHolding('s1', 'silent')
  assert.deepEqual(where(w, 'om_a'), ['sent', 'silent', judged])
  w.clock.advance(10_000)
  assert.equal(await claim(w, 'om_b', topic), 'queued')
  assert.deepEqual(where(w, 'om_b'), ['queued', 'silent', judged], 'counted from when it was judged, not its arrival')
  w.clock.advance(HOLDER_MS - 10_001)
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_b').state], ['sent', 'queued'])
  w.clock.advance(1)
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_b').state], ['failed', 'failed'])
  for (const key of ['om_a', 'om_b']) assert.deepEqual(row(w, key).reason, { code: 'timed-out', waitingFor: 'silent' })
  assert.equal(await claim(w, 'om_c', topic), 'failed')
  assert.deepEqual(row(w, 'om_c').reason, { code: 'not-answering' })
  assert.deepEqual(changes(w, 'om_c').at(-1), ['failed', 1, { code: 'not-answering' }])
  w.clock.advance(60_000)
  assert.equal(await claim(w, 'om_d', topic), 'failed', 'until it answers again')
})

test('终端没有响应, then it answers again within 30 s: everything waiting is handed out and runs as usual', async (t) => {
  const { w, topic } = await answering(t)
  w.via.sessions.setHolding('s1', 'silent')
  await claim(w, 'om_b', topic)
  w.clock.advance(20_000)
  w.via.sessions.setHolding('s1', 'answering')
  assert.deepEqual(where(w, 'om_a'), ['sent', null, null])
  assert.deepEqual(where(w, 'om_b'), ['sent', null, null])
  w.clock.advance(2 * HOLDER_MS)
  assert.deepEqual(listed(w), ['om_a~1', 'om_b~1'])
  assert.equal(await claim(w, 'om_c', topic), 'sent')
  assert.deepEqual(w.via.delivery.confirm('om_a~1', 'instance-2', true), { decision: 'execute' })
})

test('终端没有响应, then a handover begins, then the new holder answers: both kinds wait for the handover from its start, not past the silence’s 30 s, and are decided again together', async (t) => {
  const { w, topic } = await answering(t)
  w.via.sessions.setHolding('s1', 'silent')
  await claim(w, 'om_b', topic)
  w.clock.advance(20_000)
  const began = w.clock.now()
  w.via.sessions.setHolding('s1', 'handover')
  assert.deepEqual(where(w, 'om_a'), ['sent', 'handover', began])
  assert.deepEqual(where(w, 'om_b'), ['queued', 'handover', began])
  w.clock.advance(HOLDER_MS - 1)
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_b').state], ['sent', 'queued'], 'the silence’s 30 s passed')
  w.via.sessions.setHolding('s1', 'answering')
  assert.deepEqual(where(w, 'om_a'), ['sent', null, null])
  assert.deepEqual(where(w, 'om_b'), ['sent', null, null])
  assert.deepEqual(listed(w), ['om_a~1', 'om_b~1'])
})

// --- detached and blocked during a handover or a silence ----------------------------------------------------------

for (const holding of ['handover', 'silent'] as const satisfies readonly Holding[]) {
  test(`${holding}, then the session detaches: the holder’s answer is cleared; what was handed out goes back to queued, marked as queued again, and what waited is decided again: all wait for the resume`, async (t) => {
    const { w, topic } = await answering(t)
    w.via.sessions.setHolding('s1', holding)
    await claim(w, 'om_b', topic)
    w.clock.advance(1000)
    const detached = w.clock.now()
    w.via.sessions.setLiveness('s1', 'detached')
    const session = w.via.sessions.get('s1')
    assert.deepEqual([session?.holding, session?.holdingSince], [null, null])
    assert.deepEqual(where(w, 'om_a'), ['queued', 'resume', detached])
    assert.deepEqual(where(w, 'om_b'), ['queued', 'resume', detached])
    assert.deepEqual([requeued(w, 'om_a'), requeued(w, 'om_b')], [1, 0])
    w.clock.advance(HOLDER_MS)
    assert.deepEqual([row(w, 'om_a').state, row(w, 'om_b').state], ['queued', 'queued'])
    w.clock.advance(RESUME_MS - HOLDER_MS)
    assert.deepEqual(row(w, 'om_b').reason, { code: 'timed-out', waitingFor: 'resume' })
  })

  test(`${holding}, then the session is blocked: the holder’s answer is cleared and everything nobody confirmed is turned away`, async (t) => {
    const { w, topic } = await answering(t)
    w.via.sessions.setHolding('s1', holding)
    await claim(w, 'om_b', topic)
    w.via.sessions.setLiveness('s1', 'blocked')
    assert.equal(w.via.sessions.get('s1')?.holding, null)
    for (const key of ['om_a', 'om_b']) {
      assert.deepEqual(where(w, key), ['rejected', null, null])
      assert.deepEqual(row(w, key).reason, { code: 'blocked' })
    }
  })
}

// --- a restart ----------------------------------------------------------------------------------------------------

test('a restart: the adapter reports handover for the stored holder in its setup(); once the host says it runs, what was handed out waits for the handover from then, and fails 30 s on', async (t) => {
  const { w, topic } = await answering(t)
  const again = await w.reopen({ runs: false })
  again.via.sessions.setLiveness('s1', 'attached')
  again.via.sessions.setHolding('s1', 'handover')
  assert.deepEqual(where(again, 'om_a'), ['sent', null, null], 'not yet: the adapter is not running yet')
  again.clock.advance(1000)
  const runs = again.clock.now()
  again.core.adapterChanged(AGENT, true)
  assert.deepEqual(where(again, 'om_a'), ['sent', 'handover', runs])
  await again.core.recover()
  assert.equal(await claim(again, 'om_b', topic), 'queued')
  assert.deepEqual(where(again, 'om_b'), ['queued', 'handover', runs])
  again.clock.advance(HOLDER_MS)
  assert.deepEqual(row(again, 'om_a').state, 'failed')
  assert.deepEqual(row(again, 'om_a').reason, { code: 'timed-out', waitingFor: 'handover' })
})

test('终端没有响应, a restart longer than 30 s, handover reported in setup(), then the terminal answers: what was handed out and what waited for the silence run as usual, their 30 s counted from the handover', async (t) => {
  const { w, topic } = await answering(t)
  const judged = w.clock.now()
  w.via.sessions.setHolding('s1', 'silent')
  w.clock.advance(10_000)
  await claim(w, 'om_b', topic)
  assert.deepEqual(where(w, 'om_b'), ['queued', 'silent', judged])
  const again = await w.reopen({ runs: false })
  again.clock.advance(40_000)
  again.via.sessions.setLiveness('s1', 'attached')
  again.via.sessions.setHolding('s1', 'handover')
  const runs = again.clock.now()
  again.core.adapterChanged(AGENT, true)
  await again.core.recover()
  assert.deepEqual(where(again, 'om_a'), ['sent', 'handover', runs])
  assert.deepEqual(where(again, 'om_b'), ['queued', 'handover', runs])
  again.clock.advance(HOLDER_MS - 1)
  again.via.sessions.setHolding('s1', 'answering')
  assert.deepEqual(where(again, 'om_a'), ['sent', null, null])
  assert.deepEqual(where(again, 'om_b'), ['sent', null, null])
  again.clock.advance(HOLDER_MS)
  assert.deepEqual(listed(again), ['om_a~1', 'om_b~1'])
})

test('the adapter stops and runs again while its holder is judged not answering: what waits goes on counting from the judgement; while it holds a handover, from when it runs again', async (t) => {
  const { w } = await answering(t)
  const judged = w.clock.now()
  w.via.sessions.setHolding('s1', 'silent')
  w.clock.advance(10_000)
  w.core.adapterChanged(AGENT, false)
  w.core.adapterChanged(AGENT, true)
  assert.deepEqual(where(w, 'om_a'), ['sent', 'silent', judged])
  w.via.sessions.setHolding('s1', 'handover')
  w.clock.advance(10_000)
  w.core.adapterChanged(AGENT, false)
  w.core.adapterChanged(AGENT, true)
  assert.deepEqual(where(w, 'om_a'), ['sent', 'handover', w.clock.now()])
})

// --- queued again: a holder waiting for the person does not turn it away ----------------------------------------

test('交接中 the old holder asks to start a sent message: queued again for the handover from now, marked as queued again; the new holder’s snapshot says waiting, and it is handed out all the same, while one that arrived meanwhile is turned away', async (t) => {
  const { w, topic } = await answering(t)
  w.via.sessions.setHolding('s1', 'handover')
  w.clock.advance(20_000)
  const asked = w.clock.now()
  assert.deepEqual(w.via.delivery.confirm('om_a~1', 'old-instance', false), { decision: 'void', again: 'om_a~2' })
  assert.deepEqual(where(w, 'om_a'), ['queued', 'handover', asked], '30 s counted again from now')
  assert.equal(requeued(w, 'om_a'), 1)
  assert.equal(await claim(w, 'om_b', topic), 'queued')
  w.via.transaction.transaction(() => {
    w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'permission', promptId: 'p1' })
    w.via.sessions.setHolding('s1', 'answering')
  })
  assert.deepEqual(where(w, 'om_a'), ['sent', null, null])
  assert.deepEqual(row(w, 'om_b').reason, { code: 'waiting', waitingFor: 'permission' })
  assert.ok(!changes(w, 'om_a').some(([state]) => state === 'rejected'), JSON.stringify(changes(w, 'om_a')))
  assert.deepEqual(listed(w), ['om_a~2'])
})

test('the session detaches: what was handed out goes back to queued marked as queued again, also once its old attempt is asked about; resumed, the new holder’s snapshot says waiting, and each is handed out all the same', async (t) => {
  const { w, topic } = await answering(t)
  await claim(w, 'om_b', topic)
  w.via.sessions.setLiveness('s1', 'detached')
  assert.deepEqual([requeued(w, 'om_a'), requeued(w, 'om_b')], [1, 1])
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void', again: 'om_b~2' })
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt, requeued(w, 'om_b')], ['queued', 2, 1])
  w.via.transaction.transaction(() => {
    w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: 'p1' })
    w.via.sessions.setLiveness('s1', 'attached')
  })
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_b').state], ['sent', 'sent'])
  for (const key of ['om_a', 'om_b'])
    assert.ok(!changes(w, key).some(([state]) => state === 'rejected'), JSON.stringify(changes(w, key)))
  assert.equal(await claim(w, 'om_c', topic), 'rejected', 'one arriving now is turned away')
})

test('"重新发送" makes a new attempt not queued again: the mark is cleared and the message is decided as arriving', async (t) => {
  const { w } = await answering(t)
  w.via.sessions.setLiveness('s1', 'detached')
  assert.equal(requeued(w, 'om_a'), 1)
  w.clock.advance(RESUME_MS)
  assert.deepEqual(row(w, 'om_a').reason, { code: 'timed-out', waitingFor: 'resume' })
  assert.deepEqual(await w.via.delivery.resend('om_a', 1), { outcome: 'done', state: 'queued' })
  assert.deepEqual([row(w, 'om_a').attempt, requeued(w, 'om_a')], [2, 0])
  w.via.transaction.transaction(() => {
    w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: 'p1' })
    w.via.sessions.setLiveness('s1', 'attached')
  })
  assert.deepEqual(row(w, 'om_a').state, 'rejected')
  assert.deepEqual(row(w, 'om_a').reason, { code: 'waiting', waitingFor: 'question' })
})
