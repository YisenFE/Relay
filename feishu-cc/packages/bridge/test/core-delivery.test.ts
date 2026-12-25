// The core seam for delivery (ticket 33; ticket 34's cells are in test/core-cells.test.ts): the fake adapter confirms and reports through the delivery token; the cells
// `sent` → `submitting` and `submitting` → `delivered` of spec §4.4's table; the events of one message from received to
// delivered; and at most once across a crash between any two steps: the core dropped, the same store opened again by
// a new one, the first left as it was.

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { commandId, parseCommandId } from '../src/core/inbound-rows.ts'
import { type DeliveredResult, type Draft, host } from '../src/host/contract.ts'
import { coreWorld, message, readySession, stateIn, states, type World } from './core-world.ts'
import { atEnd } from './helpers.ts'

/** A world with session s1 ready and message om_1 claimed in its topic: sent. */
async function sentOne(t: Parameters<typeof coreWorld>[0]): Promise<World> {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'sent' })
  return w
}

function confirmedBy(db: DatabaseSync, key: string): unknown {
  return db.prepare('SELECT confirmed_by FROM inbound WHERE key = ?').get(key)?.['confirmed_by']
}

test('sent: the right asker confirms: execute, submitting, confirmed by that instance, committed before the answer', async (t) => {
  const w = await sentOne(t)
  const decision = w.via.delivery.confirm('om_1~1', 'instance-1', true)
  const reader = new DatabaseSync(w.path, { readOnly: true })
  atEnd(t, () => {
    reader.close()
  })
  assert.deepEqual(decision, { decision: 'execute' })
  assert.equal(stateIn(reader, 'om_1'), 'submitting', 'another connection reads it: committed')
  assert.equal(confirmedBy(reader, 'om_1'), 'instance-1')
  assert.deepEqual(w.via.delivery.listable('s1'), [], 'a confirmed command is listed no more')
  assert.equal(w.via.inbound.get('om_1')?.confirmedBy, 'instance-1')
})

test('submitting: another instance asks to start it: void, no again, no new attempt, nothing changes', async (t) => {
  const w = await sentOne(t)
  w.via.delivery.confirm('om_1~1', 'instance-1', true)
  const commits = w.commits.length
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-2', true), { decision: 'void' })
  const row = w.via.inbound.get('om_1')
  assert.deepEqual([row?.state, row?.attempt, row?.confirmedBy], ['submitting', 1, 'instance-1'])
  assert.equal(w.commits.length, commits)
})

test('confirm answers void and changes nothing for an id the core never gave or a later attempt (what the right asker meets on a session no longer taken over or bound, and a queued message asked about: test/core-changes.test.ts)', async (t) => {
  const w = await sentOne(t)
  for (const id of ['om_1', 'om_1~2', 'om_1~0', 'om_9~1']) {
    assert.deepEqual(w.via.delivery.confirm(id, 'instance-1', true), { decision: 'void' }, id)
    const row = w.via.inbound.get('om_1')
    assert.deepEqual([row?.state, row?.attempt, row?.confirmedBy], ['sent', 1, null])
  }
})

test('a confirm inside the adapter’s transaction that then throws is rolled back: still sent, no event; confirmed again it executes', async (t) => {
  const w = await sentOne(t)
  const store = w.core.store('fake-adapter')
  const commits = w.commits.length
  assert.throws(() =>
    w.via.transaction.transaction(() => {
      assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
      store.set('confirmed', 'om_1~1')
      throw new Error('the adapter fails before it answers')
    }),
  )
  assert.equal(w.via.inbound.get('om_1')?.state, 'sent')
  assert.equal(store.get('confirmed'), undefined)
  assert.equal(w.commits.length, commits)
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
})

const DELIVERED: readonly DeliveredResult[] = [
  { outcome: 'accepted' },
  { outcome: 'ran', text: 'compacted' },
  { outcome: 'dialog' },
]

for (const result of DELIVERED) {
  test(`submitting: reported ${result.outcome}: delivered, the result recorded in inbound.result`, async (t) => {
    const w = await sentOne(t)
    w.via.delivery.confirm('om_1~1', 'instance-1', true)
    w.via.delivery.report('om_1~1', result)
    const row = w.via.inbound.get('om_1')
    assert.deepEqual([row?.state, row?.result], ['delivered', result])
    assert.deepEqual(states(w).at(-1), ['om_1', 'delivered'])
  })
}

test('a second report of the same command changes nothing, and is acknowledged all the same', async (t) => {
  const w = await sentOne(t)
  w.via.delivery.confirm('om_1~1', 'instance-1', true)
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  const commits = w.commits.length
  w.via.delivery.report('om_1~1', { outcome: 'accepted' })
  assert.deepEqual(w.via.inbound.get('om_1')?.result, { outcome: 'ran' })
  assert.equal(w.commits.length, commits)
  assert.deepEqual(w.logs.at(-1), {
    level: 'info',
    event: 'delivery.report-ignored',
    extra: { detail: { commandId: 'om_1~1', state: 'delivered' } },
  })
})

test('a report for an attempt never confirmed, an older attempt or an id the core never gave changes nothing', async (t) => {
  const w = await sentOne(t)
  w.via.delivery.report('om_1~1', { outcome: 'accepted' })
  w.via.delivery.report('om_1~2', { outcome: 'accepted' })
  w.via.delivery.report('nothing', { outcome: 'accepted' })
  const row = w.via.inbound.get('om_1')
  assert.deepEqual([row?.state, row?.result], ['sent', null])
  assert.deepEqual(
    w.logs.map((line) => line.extra?.detail),
    [
      { commandId: 'om_1~1', state: 'sent' },
      { commandId: 'om_1~2', state: null },
      { commandId: 'nothing', state: null },
    ],
  )
})

test('queue lists the session’s queued, sent and submitting messages in queue order', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const start = w.clock.now()
  await w.via.inbound.claim(message(w, 'om_a', topic, { createTime: start }))
  await w.via.inbound.claim(message(w, 'om_b', topic, { createTime: start + 1 }))
  w.via.delivery.confirm('om_a~1', 'instance-1', true)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_c', topic, { createTime: start + 2 }))
  await w.via.inbound.claim(message(w, 'om_old', topic, { createTime: 0 }))
  assert.deepEqual(
    w.via.delivery.queue('s1').map((row) => [row.key, row.state]),
    [
      ['om_a', 'submitting'],
      ['om_b', 'queued'],
      ['om_c', 'queued'],
    ],
  )
})

test('one message from received to delivered: the outlet gets each state in order, after the events of setting the session up', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.via.delivery.confirm('om_1~1', 'instance-1', true)
  w.via.delivery.report('om_1~1', { outcome: 'accepted' })
  assert.deepEqual(
    w.commits.map((events) =>
      events.map((event) => (event.hook === 'inbound.state' ? `${event.hook} ${event.state}` : event.hook)),
    ),
    [
      ['session.registered'],
      ['session.liveness'],
      ['takeover.changed'],
      ['binding.changed'],
      ['inbound.state received'],
      ['inbound.state sent'],
      ['inbound.state submitting'],
      ['inbound.state delivered'],
    ],
  )
  const sent = w.commits[5]?.[0]
  assert.deepEqual(sent, {
    hook: 'inbound.state',
    key: 'om_1',
    sessionId: 's1',
    state: 'sent',
    attempt: 1,
    reason: null,
    replay: false,
  })
  assert.deepEqual(w.commits[4]?.[0], { ...sent, sessionId: null, state: 'received' }, 'registered before routing')
})

test('crash after claim registered the message, before routing: the store has it received; claimed again it is seen, not routed', async (t) => {
  let crash: (error: Error) => void = () => undefined
  const holding = host.plugin({
    name: 'holding-rewrite',
    version: '1.0.0',
    'inbound.rewrite': () => new Promise<Draft>((_resolve, reject) => (crash = reject)),
  })
  const w = await coreWorld(t, { plugins: [holding] })
  const topic = await readySession(w)
  const pending = w.via.inbound.claim(message(w, 'om_1', topic))
  await until(() => stateIn(w.db, 'om_1') === 'received')
  const after = await w.reopen({ plugins: [] })
  assert.equal(after.via.inbound.get('om_1')?.state, 'received')
  assert.deepEqual(await after.via.inbound.claim(message(after, 'om_1', topic)), { outcome: 'seen', state: 'received' })
  assert.deepEqual(after.via.delivery.listable('s1'), [])
  assert.deepEqual(after.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'void' })
  // The old core's process is gone: its connection with it. (Alive, it would turn the message away, ticket 40.)
  w.db.close()
  crash(new Error('the old core is gone'))
  await assert.rejects(pending)
  assert.equal(stateIn(after.db, 'om_1'), 'received', 'the old core wrote nothing more')
})

test('crash after routing: the store has it sent; the new core lists it with the same id and executes it once', async (t) => {
  const w = await sentOne(t)
  const after = await w.reopen()
  assert.deepEqual(
    after.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_1~1'],
  )
  assert.deepEqual(after.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  assert.deepEqual(after.via.delivery.confirm('om_1~1', 'instance-2', true), { decision: 'void' })
})

test('crash after confirm committed, before the answer reached the mod: submitting, confirmed by it; no asker gets a second execute', async (t) => {
  const w = await sentOne(t)
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  const after = await w.reopen()
  const row = after.via.inbound.get('om_1')
  assert.deepEqual([row?.state, row?.confirmedBy, row?.attempt], ['submitting', 'instance-1', 1])
  assert.deepEqual(after.via.delivery.listable('s1'), [])
  assert.deepEqual(after.via.delivery.confirm('om_1~1', 'instance-2', true), { decision: 'void' })
  after.via.delivery.report('om_1~1', { outcome: 'accepted' })
  assert.equal(after.via.inbound.get('om_1')?.state, 'delivered', 'its result, when it comes, is taken')
})

test('crash after report: delivered with its result; a report again changes nothing, and nothing is listed or executed', async (t) => {
  const w = await sentOne(t)
  w.via.delivery.confirm('om_1~1', 'instance-1', true)
  w.via.delivery.report('om_1~1', { outcome: 'dialog' })
  const after = await w.reopen()
  const row = after.via.inbound.get('om_1')
  assert.deepEqual([row?.state, row?.result], ['delivered', { outcome: 'dialog' }])
  after.via.delivery.report('om_1~1', { outcome: 'accepted' })
  assert.deepEqual(after.via.inbound.get('om_1')?.result, { outcome: 'dialog' })
  assert.deepEqual(after.via.delivery.listable('s1'), [])
  assert.deepEqual(after.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'void' })
})

test('a command id names one attempt of one message, and reads back to it; anything else names nothing', () => {
  assert.equal(commandId('om_1', 1), 'om_1~1')
  assert.deepEqual(parseCommandId('om_1~12'), { key: 'om_1', attempt: 12 })
  assert.deepEqual(parseCommandId('spawn:om_x~a~2'), { key: 'spawn:om_x~a', attempt: 2 })
  for (const id of ['om_1', '~1', 'om_1~', 'om_1~0', 'om_1~-1', 'om_1~1.5', 'om_1~01', 'om_1~ 1', 'om_1~x'])
    assert.equal(parseCommandId(id), undefined, id)
})

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !check(); i++) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(check(), 'the condition was not reached')
}
