// The core seam for what follows a change of a session's facts (ticket 36, spec §4.4 "事实变化时", "适配插件不在或还没
// 报上会话时", the `queued` and `sent` cells of "状态与转换"; spec §4.3 `delivery.confirm`): the session waiting for the
// person, a slash command's dialog, an interrupted turn, the session detached, forgotten or blocked, its takeover or
// binding gone, what waited settling, and the adapter not running or not yet reporting the session. Real SQLite in a
// temporary directory, the fake clock, the fake adapter through the kernel's tokens; every change asserted on the
// core's event outlet as well.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WAITS } from '../src/core/waits.ts'
import { type CoreEvent, host, type Inbound, type Reason } from '../src/host/contract.ts'
import { AGENT, coreWorld, message, readySession, registration, settle, type World } from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

const RESUME_MS = WAITS.resume.limitMs
const REPORT_MS = WAITS.report.limitMs

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** State, attempt and reason of `key`. */
function where(w: World, key: string): [string, number, Reason | null] {
  const { state, attempt, reason } = row(w, key)
  return [state, attempt, reason]
}

/** The inbound.state events the outlet got for `key`, as [state, attempt, reason]. */
function changes(w: World, key: string): [string, number, Reason | null][] {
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

/** The events of every commit, other than inbound.state, by hook. */
function others(w: World): CoreEvent[] {
  return w.commits.flat().filter((event) => event.hook !== 'inbound.state')
}

/** The requests the fake adapter got, as [op, session]. */
function asked(w: World): [string, string][] {
  return w.asked.map((request) => [request.op, request.sessionId])
}

/**
 * Session s1 ready (attached, taken over, bound) and, a millisecond apart: om_a confirmed by instance-1 (submitting),
 * om_b and om_c sent behind it. Returns the world and the topic.
 */
async function lane(t: Hooks, first = 'text of om_a'): Promise<{ w: World; topic: string }> {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const start = w.clock.now()
  await w.via.inbound.claim(message(w, 'om_a', topic, { createTime: start, text: first }))
  assert.deepEqual(w.via.delivery.confirm('om_a~1', 'instance-1', true), { decision: 'execute' })
  for (const [i, key] of ['om_b', 'om_c'].entries())
    await w.via.inbound.claim(message(w, key, topic, { createTime: start + 1 + i }))
  await settle()
  assert.deepEqual(listed(w), ['om_b~1', 'om_c~1'])
  w.clock.advance(10)
  return { w, topic }
}

/** Adds om_q to s1, `queued`: the adapter stops while it comes (so it waits for the report), and runs again. */
async function queuedToo(w: World, topic: string): Promise<void> {
  w.core.adapterChanged(AGENT, false)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_q', topic)), { outcome: 'first', state: 'queued' })
  w.core.adapterChanged(AGENT, true)
}

/** How an interrupted turn ends, as the adapter says it. */
const interrupted = { interrupted: true, reason: 'aborted' }

/** The ways the session's messages nobody confirmed are taken back by a change of its facts, and where they go. */
const WITHDRAWALS: readonly [what: string, change: (w: World) => void, state: string, reason: Reason][] = [
  [
    '回合被中断',
    (w) => w.via.sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: 'p1', ended: interrupted }),
    'rejected',
    { code: 'interrupted' },
  ],
  ['变成 blocked', (w) => w.via.sessions.setLiveness('s1', 'blocked'), 'rejected', { code: 'blocked' }],
  ['停止接管', (w) => w.via.takeover.set('s1', false, 'test'), 'rejected', { code: 'not-taken-over' }],
  ['解除绑定', (w) => w.via.bindings.unbind('s1'), 'rejected', { code: 'unbound' }],
  ['会话被遗忘', (w) => w.via.sessions.forget('s1'), 'failed', { code: 'forgotten' }],
]

// --- 1. the session comes to wait for the person ---------------------------------------------------------------

test('1. the session comes to wait for the person: both sent stay sent and listed; one arriving meanwhile is rejected, saying what it waits for', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const start = w.clock.now()
  for (const [i, key] of ['om_a', 'om_b'].entries())
    await w.via.inbound.claim(message(w, key, topic, { createTime: start + i }))
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'permission', promptId: 'p1' })
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_b').state], ['sent', 'sent'])
  assert.deepEqual(listed(w), ['om_a~1', 'om_b~1'])
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_c', topic)), { outcome: 'first', state: 'rejected' })
  assert.deepEqual(row(w, 'om_c').reason, { code: 'waiting', waitingFor: 'permission' })
  assert.deepEqual(changes(w, 'om_c').at(-1), ['rejected', 1, { code: 'waiting', waitingFor: 'permission' }])
  assert.deepEqual(changes(w, 'om_a'), [
    ['received', 1, null],
    ['sent', 1, null],
  ])
  w.via.sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: 'p1' })
  assert.deepEqual(w.via.delivery.confirm('om_a~1', 'instance-1', true), { decision: 'execute' })
})

// --- 2. a slash command reports dialog -------------------------------------------------------------------------

test('2. a slash command reports dialog: delivered; what is listed behind it stays sent, no wait starts, and once idle the holder executes the next', async (t) => {
  const { w } = await lane(t, '/model')
  assert.equal(row(w, 'om_a').kind, 'slash')
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'dialog open', promptId: null })
  w.via.delivery.report('om_a~1', { outcome: 'dialog' })
  assert.deepEqual(changes(w, 'om_a').at(-1), ['delivered', 1, null])
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_c').state], ['sent', 'sent'])
  assert.deepEqual(listed(w), ['om_b~1', 'om_c~1'])
  assert.deepEqual([row(w, 'om_b').waitingFor, row(w, 'om_c').waitingFor], [null, null])
  w.via.sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: null })
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'execute' })
})

test('2. while the dialog is open (activity waiting) a new message is rejected, saying the dialog is open; a dialog report alone turns nothing away', async (t) => {
  const { w, topic } = await lane(t, '/model')
  w.via.delivery.report('om_a~1', { outcome: 'dialog' })
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_d', topic)), { outcome: 'first', state: 'sent' })
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'dialog open', promptId: null })
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_e', topic)), { outcome: 'first', state: 'rejected' })
  assert.deepEqual(row(w, 'om_e').reason, { code: 'waiting', waitingFor: 'dialog open' })
  assert.deepEqual(changes(w, 'om_e').at(-1), ['rejected', 1, { code: 'waiting', waitingFor: 'dialog open' }])
  assert.deepEqual(listed(w), ['om_b~1', 'om_c~1', 'om_d~1'])
})

test('2. a dialog that comes late (the dialog closed, the command unknown) only makes that command delivered: nothing is taken back or turned away', async (t) => {
  const { w, topic } = await lane(t, '/model')
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'dialog open', promptId: null })
  w.via.sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: null })
  w.via.delivery.lost('instance-1')
  assert.equal(row(w, 'om_a').state, 'unknown')
  w.via.delivery.report('om_a~1', { outcome: 'dialog' })
  assert.deepEqual(changes(w, 'om_a').at(-1), ['delivered', 1, null])
  assert.deepEqual(listed(w), ['om_b~1', 'om_c~1'])
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_d', topic)), { outcome: 'first', state: 'sent' })
})

// --- 3. the turn is interrupted ----------------------------------------------------------------------------------

test('3. sent and queued: the turn ends interrupted: every message nobody confirmed is rejected, "回合已被中断"; the confirmed one stays; turn.completed', async (t) => {
  const { w, topic } = await lane(t)
  await queuedToo(w, topic)
  w.commits.length = 0
  const ended = { state: 'idle', waitingFor: null, promptId: 'p1', ended: interrupted } as const
  w.via.sessions.setState('s1', ended)
  for (const key of ['om_b', 'om_c', 'om_q']) {
    assert.deepEqual(where(w, key), ['rejected', 1, { code: 'interrupted' }], key)
    assert.deepEqual(changes(w, key), [['rejected', 1, { code: 'interrupted' }]], key)
  }
  assert.equal(row(w, 'om_a').state, 'submitting')
  assert.deepEqual(listed(w), [])
  assert.deepEqual(others(w), [
    { hook: 'session.state', sessionId: 's1', state: 'idle', waitingFor: null, promptId: 'p1' },
    { hook: 'turn.completed', sessionId: 's1', promptId: 'p1', ended: interrupted },
  ])
})

test('3. a turn that ends otherwise raises turn.completed and takes nothing back, its end stored nowhere', async (t) => {
  const { w } = await lane(t)
  w.via.sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: 'p1' })
  w.commits.length = 0
  const ended = { interrupted: false, reason: 'end_turn' }
  w.via.sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: 'p1', ended })
  assert.deepEqual(others(w), [{ hook: 'turn.completed', sessionId: 's1', promptId: 'p1', ended }])
  assert.deepEqual(listed(w), ['om_b~1', 'om_c~1'])
  assert.equal(w.via.sessions.get('s1')?.state, 'busy')
})

// --- 4. the session becomes detached; 8. what waited settles -----------------------------------------------------

test('4. sent: the session becomes detached: back to queued, attempt and place kept, listed no more; the resume starts; 2 minutes from then, failed', async (t) => {
  const { w } = await lane(t)
  w.clock.advance(5_000)
  const since = w.clock.now()
  w.via.sessions.setLiveness('s1', 'detached')
  await settle()
  for (const key of ['om_b', 'om_c']) {
    const { state, attempt, waitingFor, waitingSince } = row(w, key)
    assert.deepEqual([state, attempt, waitingFor, waitingSince], ['queued', 1, 'resume', since], key)
    assert.deepEqual(changes(w, key).at(-1), ['queued', 1, null])
  }
  assert.deepEqual(listed(w), [])
  assert.deepEqual(
    w.via.delivery.queue('s1').map((queued) => [queued.key, queued.state]),
    [
      ['om_a', 'submitting'],
      ['om_b', 'queued'],
      ['om_c', 'queued'],
    ],
  )
  assert.deepEqual(asked(w).at(-1), ['resume', 's1'])
  assert.equal(asked(w).filter(([op]) => op === 'resume').length, 1, 'one resume for the session')
  w.clock.advance(RESUME_MS - 1)
  assert.equal(row(w, 'om_b').state, 'queued')
  w.clock.advance(1)
  const timedOut = { code: 'timed-out', waitingFor: 'resume' } as const
  for (const key of ['om_b', 'om_c']) {
    assert.deepEqual(where(w, key), ['failed', 1, timedOut])
    assert.deepEqual(changes(w, key).at(-1), ['failed', 1, timedOut])
  }
})

test('queued: a start asked for the attempt listed before it went back to queued: void, the new attempt in again, still queued where it stood, waiting as before', async (t) => {
  const { w } = await lane(t)
  const since = w.clock.now()
  w.via.sessions.setLiveness('s1', 'detached')
  w.clock.advance(10_000)
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void', again: 'om_b~2' })
  assert.deepEqual(w.via.delivery.confirm('om_c~1', 'instance-2', false), { decision: 'void', again: 'om_c~2' })
  for (const key of ['om_b', 'om_c']) {
    const { state, attempt, waitingFor, waitingSince } = row(w, key)
    assert.deepEqual([state, attempt, waitingFor, waitingSince], ['queued', 2, 'resume', since], key)
    assert.deepEqual(changes(w, key).at(-1), ['queued', 2, null])
  }
  assert.deepEqual(
    w.via.delivery.queue('s1').map((queued) => queued.key),
    ['om_a', 'om_b', 'om_c'],
  )
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void', again: 'om_b~2' })
  assert.equal(row(w, 'om_b').attempt, 2, 'asked again for the voided id: no third attempt')
  w.clock.advance(RESUME_MS - 10_000)
  assert.deepEqual(row(w, 'om_b').reason, { code: 'timed-out', waitingFor: 'resume' }, 'its limit is the first one')
})

test('8. the session attaches after the resume: the queued ones are decided again and sent, listed in their order, the adapter told', async (t) => {
  const { w } = await lane(t)
  w.via.sessions.setLiveness('s1', 'detached')
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void', again: 'om_b~2' })
  w.asked.length = 0
  w.via.sessions.setLiveness('s1', 'attached')
  await settle()
  assert.deepEqual(listed(w), ['om_b~2', 'om_c~1'])
  assert.deepEqual(changes(w, 'om_c').at(-1), ['sent', 1, null])
  assert.deepEqual(new Set(asked(w).map(String)), new Set(['listableChanged,s1']), 'told, nothing resumed')
  assert.deepEqual(w.via.delivery.confirm('om_b~2', 'instance-9', true), { decision: 'execute' })
})

test('4. a process that dies while its session waits for the person: what it said goes with it; after the resume what waited is sent, not turned away', async (t) => {
  const { w } = await lane(t)
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: 'p1' })
  w.via.sessions.setLiveness('s1', 'detached')
  const session = w.via.sessions.get('s1')
  assert.deepEqual([session?.state, session?.waitingFor, session?.promptId], [null, null, null])
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(listed(w), ['om_b~1', 'om_c~1'])
})

// --- 5. the session is forgotten ---------------------------------------------------------------------------------

test('5. sent and queued: the session is forgotten: both failed; the confirmed one stays; session.forgotten; it leaves the list until it registers again', async (t) => {
  const { w, topic } = await lane(t)
  await queuedToo(w, topic)
  w.commits.length = 0
  w.clock.advance(1_000)
  const forgotten = w.via.sessions.forget('s1')
  assert.equal(forgotten.forgottenAt, w.clock.now())
  for (const key of ['om_b', 'om_c', 'om_q']) {
    assert.deepEqual(where(w, key), ['failed', 1, { code: 'forgotten' }], key)
    assert.deepEqual(changes(w, key), [['failed', 1, { code: 'forgotten' }]], key)
  }
  assert.equal(row(w, 'om_a').state, 'submitting')
  assert.deepEqual(others(w), [{ hook: 'session.forgotten', sessionId: 's1' }])
  assert.deepEqual(w.via.sessions.list(), [])
  assert.deepEqual(w.via.sessions.get('s1')?.liveness, 'attached', 'its liveness stays')
  const commits = w.commits.length
  assert.equal(w.via.sessions.forget('s1').forgottenAt, forgotten.forgottenAt, 'forgotten again: nothing changes')
  assert.equal(w.commits.length, commits)
  w.via.sessions.upsert(registration('s1'))
  assert.deepEqual(
    w.via.sessions.list().map((session) => [session.sessionId, session.forgottenAt]),
    [['s1', null]],
  )
})

test('5. queued again after the session was forgotten (sessionLeft), and a message arriving for it: failed', async (t) => {
  const { w, topic } = await lane(t)
  w.via.sessions.forget('s1')
  w.via.delivery.report('om_a~1', { outcome: 'sessionLeft' })
  assert.deepEqual(where(w, 'om_a'), ['failed', 2, { code: 'forgotten' }])
  assert.deepEqual(changes(w, 'om_a').at(-1), ['failed', 2, { code: 'forgotten' }])
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_d', topic)), { outcome: 'first', state: 'failed' })
  assert.deepEqual(row(w, 'om_d').reason, { code: 'forgotten' })
})

test('5. a message for a forgotten session, its takeover stopped as forgetting does: failed without asking the interception hooks', async (t) => {
  const asked: string[] = []
  const spy = host.plugin({
    name: 'spy-interception',
    version: '1.0.0',
    'inbound.rewrite': (draft, context) => {
      asked.push(`rewrite ${context.key}`)
      return draft
    },
    'inbound.veto': (_draft, context) => {
      asked.push(`veto ${context.key}`)
      return undefined
    },
  })
  const w = await coreWorld(t, { plugins: [spy] })
  const topic = await readySession(w)
  w.via.takeover.set('s1', false, 'forgetting')
  w.via.sessions.forget('s1')
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'failed' })
  assert.deepEqual([row(w, 'om_1').reason, row(w, 'om_1').sessionId], [{ code: 'forgotten' }, 's1'])
  assert.deepEqual(changes(w, 'om_1').at(-1), ['failed', 1, { code: 'forgotten' }])
  assert.deepEqual(asked, [])
})

// --- 6, 7. blocked, takeover off, unbound: every one nobody confirmed --------------------------------------------

for (const [what, change, state, reason] of WITHDRAWALS.slice(1, 4))
  test(`sent and queued: ${what}: every message nobody confirmed (the one handed to the holder first included) → ${state}; the confirmed one stays`, async (t) => {
    const { w, topic } = await lane(t)
    await queuedToo(w, topic)
    change(w)
    for (const key of ['om_b', 'om_c', 'om_q']) {
      assert.deepEqual(where(w, key), [state, 1, reason], key)
      assert.deepEqual(changes(w, key).at(-1), [state, 1, reason], key)
    }
    assert.equal(row(w, 'om_a').state, 'submitting')
    assert.deepEqual(listed(w), [])
    assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void' })
    assert.equal(row(w, 'om_b').attempt, 1, 'a start for it is not queued again')
  })

test('6. a blocked session forgets what its holder said, and what was queued for a resume is turned away too', async (t) => {
  const { w } = await lane(t)
  w.via.sessions.setLiveness('s1', 'detached')
  w.via.sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: 'p1' })
  assert.equal(row(w, 'om_b').waitingFor, 'resume')
  w.via.sessions.setLiveness('s1', 'blocked')
  assert.deepEqual(
    [where(w, 'om_b'), where(w, 'om_c')],
    [
      ['rejected', 1, { code: 'blocked' }],
      ['rejected', 1, { code: 'blocked' }],
    ],
  )
  assert.equal(w.via.sessions.get('s1')?.state, null)
})

// --- 7. the right asker asks while the takeover, the binding or the session is gone -----------------------------

const GONE: readonly [what: string, sql: string, state: string, reason: Reason][] = [
  ['会话已不在接管', `UPDATE takeover SET enabled = 0 WHERE session_id = 's1'`, 'rejected', { code: 'not-taken-over' }],
  ['绑定已不在', `DELETE FROM bindings WHERE session_id = 's1'`, 'rejected', { code: 'unbound' }],
  ['会话已被遗忘', `UPDATE sessions SET forgotten_at = 0 WHERE session_id = 's1'`, 'failed', { code: 'forgotten' }],
]

for (const [what, sql, state, reason] of GONE)
  test(`sent: the right asker asks to start it, ${what} (its withdrawal not yet made): void with no again, ${state}, listed no more`, async (t) => {
    const { w } = await lane(t)
    w.db.exec(sql)
    assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void' })
    assert.deepEqual(where(w, 'om_b'), [state, 1, reason])
    assert.deepEqual(changes(w, 'om_b').at(-1), [state, 1, reason])
    assert.ok(!listed(w).includes('om_b~1'))
    assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void' })
    assert.equal(row(w, 'om_b').attempt, 1)
  })

// --- 9. the adapter not running, or not yet reporting the session ------------------------------------------------

test('9. the adapter stopped: a message for its session is queued for the report; back and reporting within 30 s, it is sent', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.core.adapterChanged(AGENT, false)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  assert.equal(row(w, 'om_1').waitingFor, 'report')
  w.clock.advance(REPORT_MS - 1)
  w.core.adapterChanged(AGENT, true)
  assert.equal(row(w, 'om_1').state, 'queued', 'running again is not yet a report')
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(changes(w, 'om_1').slice(1), [
    ['queued', 1, null],
    ['sent', 1, null],
  ])
  assert.deepEqual(listed(w), ['om_1~1'])
  w.clock.advance(1)
  assert.equal(row(w, 'om_1').state, 'sent', 'the limit did nothing')
})

test('9. while the adapter is stopped, its sessions are not reported, whatever their liveness says: a message waits for it to run again', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.core.adapterChanged(AGENT, false)
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  w.core.adapterChanged(AGENT, true)
  w.via.sessions.setLiveness('s1', 'attached')
  assert.equal(row(w, 'om_1').state, 'sent')
})

test('9. a report inside the adapter’s transaction that rolls back is no report: the session still waits for one', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const again = await w.reopen()
  await again.core.recover()
  assert.throws(() =>
    again.via.transaction.transaction(() => {
      again.via.sessions.setLiveness('s1', 'attached')
      throw new Error('the adapter’s own write failed')
    }),
  )
  assert.deepEqual(await again.via.inbound.claim(message(again, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  assert.equal(row(again, 'om_1').waitingFor, 'report')
  again.via.sessions.setLiveness('s1', 'attached')
  assert.equal(row(again, 'om_1').state, 'sent')
})

test('9. a replaced adapter, as the host tells it (the one before stopped, the new one runs): what was handed out counts 30 s for the new one’s report', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.core.adapterChanged(AGENT, false)
  w.clock.advance(1)
  w.core.adapterChanged(AGENT, true)
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').waitingFor], ['sent', 'report'])
  w.clock.advance(REPORT_MS)
  assert.deepEqual(where(w, 'om_1'), ['failed', 1, { code: 'timed-out', waitingFor: 'report' }])
})

test('9. the adapter stopped and not reporting the session within 30 s: the message fails, saying what it waited for', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.core.adapterChanged(AGENT, false)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.clock.advance(REPORT_MS)
  const timedOut = { code: 'timed-out', waitingFor: 'report' } as const
  assert.deepEqual(where(w, 'om_1'), ['failed', 1, timedOut])
  assert.deepEqual(changes(w, 'om_1').at(-1), ['failed', 1, timedOut])
})

test('sent: the adapter stops: 30 s from then; at the limit failed and listed no more; a session reported in time keeps its sent ones; another agent’s session is untouched', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await readySession(w, 's2')
  w.core.adapterChanged('other-agent', true)
  w.via.sessions.upsert({ ...registration('s3'), agent: 'other-agent' })
  w.via.sessions.setLiveness('s3', 'attached')
  w.via.takeover.set('s3', true, 'test')
  await w.via.bindings.ensure('s3')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await w.via.inbound.claim(message(w, 'om_2', 'omt_s2'))
  await w.via.inbound.claim(message(w, 'om_3', 'omt_s3'))
  w.clock.advance(1_000)
  const since = w.clock.now()
  const commits = w.commits.length
  w.core.adapterChanged(AGENT, false)
  assert.equal(w.commits.length, commits, 'no state changed, no event')
  for (const key of ['om_1', 'om_2']) {
    const { state, waitingFor, waitingSince } = row(w, key)
    assert.deepEqual([state, waitingFor, waitingSince], ['sent', 'report', since], key)
  }
  assert.deepEqual(listed(w), ['om_1~1'], 'still listable')
  assert.deepEqual([row(w, 'om_3').state, row(w, 'om_3').waitingFor], ['sent', null], 'another agent')
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_4', 'omt_s3')), { outcome: 'first', state: 'sent' })
  w.core.adapterChanged(AGENT, true)
  w.via.sessions.setLiveness('s2', 'attached')
  assert.deepEqual([row(w, 'om_2').state, row(w, 'om_2').waitingFor], ['sent', null])
  w.clock.advance(REPORT_MS)
  const timedOut = { code: 'timed-out', waitingFor: 'report' } as const
  assert.deepEqual(where(w, 'om_1'), ['failed', 1, timedOut])
  assert.deepEqual(changes(w, 'om_1').at(-1), ['failed', 1, timedOut])
  assert.deepEqual(listed(w), [])
  assert.equal(row(w, 'om_2').state, 'sent')
  assert.deepEqual(w.via.delivery.confirm('om_2~1', 'instance-1', true), { decision: 'execute' })
})

test('9. queued again while the adapter is stopped (sessionLeft): queued for the report, 30 s', async (t) => {
  const { w } = await lane(t)
  w.core.adapterChanged(AGENT, false)
  w.via.delivery.report('om_a~1', { outcome: 'sessionLeft' })
  assert.deepEqual([row(w, 'om_a').state, row(w, 'om_a').attempt, row(w, 'om_a').waitingFor], ['queued', 2, 'report'])
  w.clock.advance(REPORT_MS)
  assert.deepEqual(where(w, 'om_a'), ['failed', 2, { code: 'timed-out', waitingFor: 'report' }])
})

test('9. the bridge started again: before the adapter first reports the session, a message is queued for 30 s, by neither the liveness last known nor a resume', async (t) => {
  for (const last of ['detached', 'blocked'] as const) {
    const w = await coreWorld(t)
    const topic = await readySession(w)
    w.via.sessions.setLiveness('s1', last)
    const again = await w.reopen()
    await again.core.recover()
    assert.deepEqual(await again.via.inbound.claim(message(again, 'om_1', topic)), {
      outcome: 'first',
      state: 'queued',
    })
    assert.equal(row(again, 'om_1').waitingFor, 'report', last)
    await settle()
    assert.deepEqual(asked(again), [], `${last}: nothing resumed`)
    again.clock.advance(REPORT_MS)
    assert.deepEqual(where(again, 'om_1'), ['failed', 1, { code: 'timed-out', waitingFor: 'report' }], last)
  }
})

test('9. at the start a message left received waits for the report too, though its session was blocked as last known', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'blocked')
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, thread_id, path, state, attempt, create_time, text)
       VALUES ('om_1', 'prompt', ?, 'live', 'received', 1, ?, 'hello')`,
    )
    .run(topic, w.clock.now())
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual([row(again, 'om_1').state, row(again, 'om_1').waitingFor], ['queued', 'report'])
  again.via.sessions.setLiveness('s1', 'attached')
  assert.equal(row(again, 'om_1').state, 'sent')
})

test('sent at the start: 30 s for the first report, kept across a second restart; reported attached in time, it stays sent and executes', async (t) => {
  const { w } = await lane(t)
  const first = await w.reopen()
  const since = first.clock.now()
  await first.core.recover()
  assert.deepEqual([row(first, 'om_b').waitingFor, row(first, 'om_b').waitingSince], ['report', since])
  assert.deepEqual(first.commits, [], 'no state changed')
  first.clock.advance(20_000)
  const second = await first.reopen()
  await second.core.recover()
  assert.equal(row(second, 'om_b').waitingSince, since, 'counting goes on from when it began')
  second.clock.advance(REPORT_MS - 20_000 - 1)
  second.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual([row(second, 'om_b').state, row(second, 'om_b').waitingFor], ['sent', null])
  second.clock.advance(1)
  assert.equal(row(second, 'om_b').state, 'sent')
  assert.deepEqual(second.via.delivery.confirm('om_b~1', 'instance-2', true), { decision: 'execute' })
})

test('the first report after the start, the liveness as stored: detached sends the sent back to queued and resumes; blocked turns them away', async (t) => {
  const { w } = await lane(t)
  w.via.sessions.setLiveness('s1', 'detached')
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(listed(w), ['om_b~1', 'om_c~1'])
  w.db.exec(`UPDATE sessions SET liveness = 'detached' WHERE session_id = 's1'`)
  const again = await w.reopen()
  await again.core.recover()
  assert.equal(row(again, 'om_b').state, 'sent')
  again.via.sessions.setLiveness('s1', 'detached')
  await settle()
  assert.deepEqual([row(again, 'om_b').state, row(again, 'om_b').waitingFor], ['queued', 'resume'])
  assert.deepEqual(asked(again), [['resume', 's1']])
  assert.deepEqual(changes(again, 'om_b'), [['queued', 1, null]])
  const third = await again.reopen()
  third.db.exec(`UPDATE sessions SET liveness = 'blocked' WHERE session_id = 's1'`)
  await third.core.recover()
  third.via.sessions.setLiveness('s1', 'blocked')
  assert.deepEqual(where(third, 'om_b'), ['rejected', 1, { code: 'blocked' }])
  assert.deepEqual(changes(third, 'om_b'), [['rejected', 1, { code: 'blocked' }]])
})

test('9. the adapter runs again: its sessions count as not reported until it says, the same liveness included', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.core.adapterChanged(AGENT, false)
  w.core.adapterChanged(AGENT, true)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  const commits = w.commits.length
  w.via.sessions.setLiveness('s1', 'attached')
  assert.equal(row(w, 'om_1').state, 'sent')
  assert.ok(
    !w.commits
      .slice(commits)
      .flat()
      .some((event) => event.hook === 'session.liveness'),
    'the liveness did not change',
  )
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(w.commits.slice(commits).length, 1, 'a report again with nothing new changes nothing')
})

// --- after every withdrawal, a crash -----------------------------------------------------------------------------

const TAKEN_BACK: readonly [what: string, take: (w: World) => void][] = [
  ...WITHDRAWALS.map(([what, change]): [string, (w: World) => void] => [what, change]),
  [
    '适配插件不在满 30 秒',
    (w) => {
      w.core.adapterChanged(AGENT, false)
      w.clock.advance(REPORT_MS)
    },
  ],
  [
    '该问的人来问而接管已不在',
    (w) => {
      w.db.exec(`UPDATE takeover SET enabled = 0 WHERE session_id = 's1'`)
      w.via.delivery.confirm('om_b~1', 'instance-1', true)
      w.db.exec(`UPDATE takeover SET enabled = 1 WHERE session_id = 's1'`)
    },
  ],
]

for (const [what, take] of TAKEN_BACK)
  test(`${what}, then a crash: the new core, started and reported to, neither lists the message taken back nor executes it`, async (t) => {
    const { w } = await lane(t)
    take(w)
    const state = row(w, 'om_b').state
    assert.ok(state === 'rejected' || state === 'failed', state)
    const again = await w.reopen()
    await again.core.recover()
    again.db.exec(`UPDATE takeover SET enabled = 1 WHERE session_id = 's1'`)
    again.db.exec(`UPDATE sessions SET forgotten_at = NULL WHERE session_id = 's1'`)
    if (again.via.bindings.get('s1') === undefined) await again.via.bindings.ensure('s1')
    again.via.sessions.setLiveness('s1', 'attached')
    assert.ok(!listed(again).includes('om_b~1'), what)
    assert.deepEqual(again.via.delivery.confirm('om_b~1', 'instance-2', true), { decision: 'void' })
    assert.equal(row(again, 'om_b').state, state)
  })
