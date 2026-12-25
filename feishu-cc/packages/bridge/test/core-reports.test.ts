// The core seam for when an adapter's reports of its sessions go stale (ticket 54, spec §4.3 "没报上", "报上", "30 秒",
// §4.4 "适配插件不在或还没报上会话时", §3.4 start order step 4): a report stands while the adapter that made it runs, and
// one made before the host says the adapter runs (in its setup(), at the start or when it is turned on or retried)
// counts from then; what the previous run reported is cleared as the core is made, before any plugin; an adapter that
// stops takes its reports with it. Real SQLite in a temporary directory, the fake clock, the fake adapter through the
// kernel's tokens.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WAITS } from '../src/core/waits.ts'
import type { Inbound } from '../src/host/contract.ts'
import { AGENT, coreWorld, message, readySession, registration, type World } from './core-world.ts'

const REPORT_MS = WAITS.report.limitMs

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** State and what `key` waits for. */
function waiting(w: World, key: string): [string, string | null] {
  const { state, waitingFor } = row(w, key)
  return [state, waitingFor]
}

/** The inbound.state events the outlet got for `key`, as [state, replay]. */
function changes(w: World, key: string): [string, boolean][] {
  return w.commits
    .flat()
    .flatMap((event) => (event.hook === 'inbound.state' && event.key === key ? [[event.state, event.replay]] : []))
}

test('the start: what the previous run reported is cleared as the core is made, before any plugin runs and before the recovery', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const again = await w.reopen({ runs: false })
  assert.deepEqual(await again.via.inbound.claim(message(again, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  again.core.adapterChanged(AGENT, true)
  assert.deepEqual(waiting(again, 'om_1'), ['queued', 'report'], 'running is no report')
})

test('the start: a report the adapter makes in its setup(), before the host says it runs and before the recovery, is kept: what waited is handed out once it runs, and a sent message carried over does not count 30 s', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_sent', topic))
  w.core.adapterChanged(AGENT, false)
  await w.via.inbound.claim(message(w, 'om_queued', topic))
  assert.deepEqual(waiting(w, 'om_queued'), ['queued', 'report'])
  const again = await w.reopen({ runs: false })
  again.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(waiting(again, 'om_queued'), ['queued', 'report'], 'not yet: the adapter is not running yet')
  again.core.adapterChanged(AGENT, true)
  assert.deepEqual(waiting(again, 'om_queued'), ['sent', null], 'running, its report counts')
  await again.core.recover()
  assert.deepEqual(await again.via.inbound.claim(message(again, 'om_new', topic)), { outcome: 'first', state: 'sent' })
  again.clock.advance(REPORT_MS)
  for (const key of ['om_sent', 'om_queued', 'om_new']) assert.deepEqual(waiting(again, key), ['sent', null], key)
  assert.deepEqual(
    again.via.delivery
      .listable('s1')
      .map((item) => item.id)
      .toSorted(),
    ['om_new~1', 'om_queued~1', 'om_sent~1'],
  )
})

test('a report made while the adapter is stopped (its setup() as it is turned on again or retried) counts once the host says it runs: the waits for it end then, and the sent ones stop counting', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_sent', topic))
  w.core.adapterChanged(AGENT, false)
  assert.deepEqual(waiting(w, 'om_sent'), ['sent', 'report'])
  await w.via.inbound.claim(message(w, 'om_queued', topic))
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(waiting(w, 'om_queued'), ['queued', 'report'], 'not yet: the adapter is not running')
  w.core.adapterChanged(AGENT, true)
  assert.deepEqual(waiting(w, 'om_queued'), ['sent', null])
  w.clock.advance(REPORT_MS)
  for (const key of ['om_sent', 'om_queued']) assert.deepEqual(waiting(w, key), ['sent', null], key)
})

test('a report made while the adapter is stopped is only recorded until the host says it runs: if it never does, what was handed out fails at 30 s, and nothing is turned away by it', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_sent', topic))
  w.core.adapterChanged(AGENT, false)
  await w.via.inbound.claim(message(w, 'om_queued', topic))
  w.via.sessions.setLiveness('s1', 'attached')
  w.via.sessions.setLiveness('s1', 'blocked')
  assert.deepEqual(waiting(w, 'om_queued'), ['queued', 'report'], 'not turned away while the adapter is stopped')
  w.clock.advance(REPORT_MS)
  for (const key of ['om_sent', 'om_queued']) assert.deepEqual(waiting(w, key), ['failed', null], key)
})

test('the host says the adapter runs with no stop before: the sessions it reported stay reported, and what was handed out on them does not count 30 s', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.core.adapterChanged(AGENT, true)
  assert.deepEqual(waiting(w, 'om_1'), ['sent', null])
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_2', topic)), { outcome: 'first', state: 'sent' })
  w.clock.advance(REPORT_MS)
  assert.deepEqual(waiting(w, 'om_1'), ['sent', null])
})

test('a session of an agent whose adapter the host never said runs is not reported, whatever was reported for it: its message waits for the report', async (t) => {
  const w = await coreWorld(t)
  w.via.sessions.upsert({ ...registration('s3'), agent: 'other-agent' })
  w.via.sessions.setLiveness('s3', 'attached')
  w.via.takeover.set('s3', true, 'test')
  const topic = (await w.via.bindings.ensure('s3')).threadId
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  assert.equal(row(w, 'om_1').waitingFor, 'report')
  w.core.adapterChanged('other-agent', true)
  assert.deepEqual(waiting(w, 'om_1'), ['sent', null], 'its adapter runs: the report counts')
})

test('the start: a sent message of a session reported in a setup() whose adapter then failed counts 30 s for a report', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  const again = await w.reopen({ runs: false })
  again.via.sessions.setLiveness('s1', 'attached')
  await again.core.recover()
  assert.deepEqual(waiting(again, 'om_1'), ['sent', 'report'])
  again.clock.advance(REPORT_MS)
  assert.deepEqual(waiting(again, 'om_1'), ['failed', null])
})

test('the start: a message a setup() report moves into a state the person is told about is broadcast as it moves and not replayed; one left so by the previous run is replayed, unless a setup() recorded its notice', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.takeover.set('s1', false, 'test')
  await w.via.inbound.claim(message(w, 'om_rejected', topic))
  await w.via.inbound.claim(message(w, 'om_noticed', topic))
  assert.equal(row(w, 'om_rejected').state, 'rejected')
  w.via.takeover.set('s1', true, 'test')
  await w.via.inbound.claim(message(w, 'om_sent', topic))
  w.core.adapterChanged(AGENT, false)
  await w.via.inbound.claim(message(w, 'om_later', topic))
  assert.deepEqual(waiting(w, 'om_later'), ['queued', 'report'])
  const again = await w.reopen({ runs: false })
  assert.equal(again.via.inbound.setNotice({ key: 'om_noticed', state: 'rejected', attempt: 1 }, 'card-1'), true)
  again.via.sessions.setLiveness('s1', 'blocked')
  again.core.adapterChanged(AGENT, true)
  await again.core.recover()
  assert.deepEqual(changes(again, 'om_noticed'), [], 'its notice was recorded in a setup()')
  assert.deepEqual(changes(again, 'om_sent'), [['rejected', false]])
  assert.deepEqual(changes(again, 'om_later'), [['rejected', false]])
  assert.deepEqual(changes(again, 'om_rejected'), [['rejected', true]])
})
