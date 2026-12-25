// The core seam for M6 ticket 23 (spec §4.3 "M6 的改动", §7.2 "先确认、后执行" 10): `delivery.stuck`, which only
// raises `inbound.stuck`, once for each command, and writes nothing. The fake adapter calls it through the delivery token.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CoreEvent } from '../src/host/contract.ts'
import { coreWorld, message, readySession, type World } from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

/** Every row of the inbound table as the store holds it: what an action that writes nothing leaves as it was. */
function rows(w: World): unknown[] {
  return w.db.prepare('SELECT * FROM inbound ORDER BY key').all()
}

/** The `inbound.stuck` events of the commits since the `from`th. */
function stuckSince(w: World, from: number): CoreEvent[] {
  return w.commits.slice(from).flatMap((events) => events.filter((event) => event.hook === 'inbound.stuck'))
}

/** A world with session s1 ready and om_1 claimed in its topic and confirmed by instance-1: submitting. */
async function submittingOne(t: Hooks): Promise<{ w: World; topic: string }> {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  return { w, topic }
}

test('stuck: a submitting message’s current attempt raises one inbound.stuck with its key, session, attempt and how long it has run; asked again, nothing; the store is unchanged', async (t) => {
  const { w } = await submittingOne(t)
  const before = rows(w)
  const from = w.commits.length
  w.via.delivery.stuck('om_1~1', 60_000)
  assert.deepEqual(w.commits.slice(from), [
    [{ hook: 'inbound.stuck', sessionId: 's1', key: 'om_1', attempt: 1, elapsedMs: 60_000 }],
  ])
  w.via.delivery.stuck('om_1~1', 120_000)
  assert.deepEqual(stuckSince(w, from + 1), [], 'once for each command')
  assert.deepEqual(rows(w), before, 'nothing written')
  assert.equal(w.via.inbound.get('om_1')?.state, 'submitting')
})

test('stuck: a new attempt of the same message is another command, stuck once of its own', async (t) => {
  const { w } = await submittingOne(t)
  w.via.delivery.stuck('om_1~1', 60_000)
  w.via.delivery.report('om_1~1', { outcome: 'sessionLeft' })
  assert.deepEqual(
    w.via.delivery.listable('s1').map((item) => item.id),
    ['om_1~2'],
  )
  assert.deepEqual(w.via.delivery.confirm('om_1~2', 'instance-1', true), { decision: 'execute' })
  const from = w.commits.length
  w.via.delivery.stuck('om_1~2', 300_000)
  assert.deepEqual(stuckSince(w, from), [
    { hook: 'inbound.stuck', sessionId: 's1', key: 'om_1', attempt: 2, elapsedMs: 300_000 },
  ])
})

test('stuck: an older attempt, a message that is not submitting, or an id that names nothing: no event, nothing thrown, the store unchanged; the current one is still stuck once after them', async (t) => {
  const { w, topic } = await submittingOne(t)
  w.via.delivery.report('om_1~1', { outcome: 'sessionLeft' })
  assert.deepEqual(w.via.delivery.confirm('om_1~2', 'instance-1', true), { decision: 'execute' })
  await w.via.inbound.claim(message(w, 'om_sent', topic))
  await w.via.inbound.claim(message(w, 'om_done', topic))
  w.via.delivery.confirm('om_done~1', 'instance-2', true)
  w.via.delivery.report('om_done~1', { outcome: 'accepted' })
  await w.via.inbound.claim(message(w, 'om_lost', topic))
  w.via.delivery.confirm('om_lost~1', 'instance-2', true)
  w.via.delivery.lost('instance-2')
  assert.deepEqual(
    ['om_sent', 'om_done', 'om_lost'].map((key) => w.via.inbound.get(key)?.state),
    ['sent', 'delivered', 'unknown'],
  )
  const before = rows(w)
  const from = w.commits.length
  for (const id of ['om_1~1', 'om_sent~1', 'om_done~1', 'om_lost~1', 'om_1~3', 'om_9~1', 'om_1', 'not an id'])
    w.via.delivery.stuck(id, 60_000)
  assert.deepEqual(stuckSince(w, from), [])
  assert.deepEqual(rows(w), before)
  w.via.delivery.stuck('om_1~2', 60_000)
  assert.deepEqual(stuckSince(w, from), [
    { hook: 'inbound.stuck', sessionId: 's1', key: 'om_1', attempt: 2, elapsedMs: 60_000 },
  ])
})

test('stuck inside the adapter’s transaction that then throws raises nothing and does not count: called again, it is raised', async (t) => {
  const { w } = await submittingOne(t)
  const from = w.commits.length
  assert.throws(() =>
    w.via.transaction.transaction(() => {
      w.via.delivery.stuck('om_1~1', 60_000)
      throw new Error('the adapter fails')
    }),
  )
  assert.deepEqual(stuckSince(w, from), [])
  w.via.delivery.stuck('om_1~1', 62_000)
  assert.deepEqual(stuckSince(w, from), [
    { hook: 'inbound.stuck', sessionId: 's1', key: 'om_1', attempt: 1, elapsedMs: 62_000 },
  ])
})
