// The core seam for what the core does when the bridge starts again (ticket 35, spec §3.4 start order step 7, §4.4
// "桥接程序启动时", §4.2 `sessions` and `inbound`): the core object dropped as in a crash (its timers with it), the same
// store opened by a new one, and `recover` run. A message left `received` is routed again; every wait goes on counting
// from its stored start, ending at once when its limit passed meanwhile; what came with a session's registration is
// cleared; `queued`, `sent` and `submitting` stay; rows settled more than 7 days ago go.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Decide, decide } from '../src/core/decide.ts'
import { KEEP_SETTLED_MS } from '../src/core/inbound-rows.ts'
import { WAITS } from '../src/core/waits.ts'
import type { Inbound } from '../src/host/contract.ts'
import {
  AGENT,
  CONNECTED_AT,
  coreWorld,
  message,
  readySession,
  registration,
  settle,
  stateIn,
  type World,
} from './core-world.ts'

const RESUME_MS = WAITS.resume.limitMs

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** The inbound.state events the outlet of `w` got for `key`, as [state, attempt]. */
function changes(w: World, key: string): [string, number][] {
  return w.commits
    .flat()
    .flatMap((event) => (event.hook === 'inbound.state' && event.key === key ? [[event.state, event.attempt]] : []))
}

/**
 * A decision that throws: routing stops between the registration and the decision, as in a crash. (A failed
 * interception hook does not stop it: the message is turned away, ticket 40.)
 */
function breaking(): never {
  throw new Error('the decision broke')
}

/** The decision, broken while `broken.now` is set. */
function switchable(broken: { now: boolean }): Decide {
  return (facts, moment) => (broken.now ? breaking() : decide(facts, moment))
}

test('a message left received, as by a crash while it was routed, is routed again at the start: queued for the report (ticket 36), then sent, listed, the adapter told', async (t) => {
  const w = await coreWorld(t, { decide: breaking })
  const topic = await readySession(w)
  await assert.rejects(w.via.inbound.claim(message(w, 'om_1', topic)))
  assert.equal(row(w, 'om_1').state, 'received')
  const again = await w.reopen({ decide })
  await again.core.recover()
  assert.deepEqual([row(again, 'om_1').state, row(again, 'om_1').waitingFor], ['queued', 'report'])
  again.via.sessions.setLiveness('s1', 'attached')
  await settle()
  assert.equal(row(again, 'om_1').state, 'sent')
  assert.deepEqual(changes(again, 'om_1'), [
    ['queued', 1],
    ['sent', 1],
  ])
  assert.deepEqual(again.asked, [{ op: 'listableChanged', sessionId: 's1' }])
  assert.deepEqual(
    again.via.delivery.listable('s1').map((listed) => [listed.id, listed.text]),
    [['om_1~1', 'text of om_1']],
  )
})

test('"重新发送" cut short while it routed (received, as the new attempt) is routed again at the start', async (t) => {
  const broken = { now: false }
  const w = await coreWorld(t, { resume: () => ({ failed: 'not trusted' }), decide: switchable(broken) })
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  assert.equal(row(w, 'om_1').state, 'failed')
  w.via.sessions.setLiveness('s1', 'attached')
  broken.now = true
  await assert.rejects(w.via.delivery.resend('om_1', 1))
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').attempt, row(w, 'om_1').sendText], ['received', 2, null])
  const again = await w.reopen({ decide })
  await again.core.recover()
  assert.deepEqual([row(again, 'om_1').state, row(again, 'om_1').attempt], ['queued', 2])
  again.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual([row(again, 'om_1').state, row(again, 'om_1').attempt], ['sent', 2])
  assert.deepEqual(changes(again, 'om_1'), [
    ['queued', 2],
    ['sent', 2],
  ])
})

test('a message registered and not yet routed when the bridge stopped is routed at the start by the path it came by', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, thread_id, path, state, attempt, create_time, text)
       VALUES ('om_off', 'prompt', ?, 'catchup', 'received', 1, ?, 'hello')`,
    )
    .run(topic, CONNECTED_AT - 1)
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual([row(again, 'om_off').state, row(again, 'om_off').sessionId], ['discarded', 's1'])
  assert.deepEqual(changes(again, 'om_off'), [['discarded', 1]])
})

test('a message whose routing throws at the start is logged and stays received', async (t) => {
  const w = await coreWorld(t, { decide: breaking })
  const topic = await readySession(w)
  await assert.rejects(w.via.inbound.claim(message(w, 'om_1', topic)))
  const again = await w.reopen()
  await again.core.recover()
  assert.equal(row(again, 'om_1').state, 'received')
  assert.deepEqual(
    again.logs.map((line) => [line.level, line.event, line.extra?.detail]),
    [['error', 'inbound.reroute-failed', { key: 'om_1' }]],
  )
})

test('a queued message that waited 90 seconds before the restart fails 30 seconds after it, counted from its stored start', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.clock.advance(90_000)
  const again = await w.reopen()
  await again.core.recover()
  assert.equal(row(again, 'om_1').state, 'queued', 'a restart leaves queued as it is')
  again.clock.advance(RESUME_MS - 90_000 - 1)
  assert.equal(row(again, 'om_1').state, 'queued')
  again.clock.advance(1)
  assert.deepEqual(
    [row(again, 'om_1').state, row(again, 'om_1').reason],
    ['failed', { code: 'timed-out', waitingFor: 'resume' }],
  )
  assert.deepEqual(changes(again, 'om_1'), [['failed', 1]])
})

/** How many resumes the adapter of `w` was asked for. */
function resumes(w: World): number {
  return w.asked.filter((request) => request.op === 'resume').length
}

test('a message waiting for a resume across a restart: the report that its session is detached starts one, once, whatever else comes or is reported meanwhile', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  const again = await w.reopen()
  await again.core.recover()
  assert.equal(resumes(again), 0, 'its liveness is only as last known')
  again.via.sessions.setLiveness('s1', 'detached')
  assert.equal(resumes(again), 1)
  await again.via.inbound.claim(message(again, 'om_2', topic))
  again.core.adapterChanged(AGENT, false)
  again.via.sessions.setLiveness('s1', 'detached')
  again.core.adapterChanged(AGENT, true)
  await settle()
  assert.equal(resumes(again), 1, 'one is in flight')
  again.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual([row(again, 'om_1').state, row(again, 'om_2').state], ['sent', 'sent'])
})

test('a detached session with nothing waiting for a resume, or only a message past its limit as the bridge was down, starts none', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  assert.equal(resumes(w), 0)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.core.close()
  w.clock.advance(RESUME_MS)
  const again = await w.reopen({ runs: false })
  again.via.sessions.setLiveness('s1', 'detached')
  again.core.adapterChanged(AGENT, true)
  await again.core.recover()
  await settle()
  assert.deepEqual([row(again, 'om_1').state, resumes(again)], ['failed', 0])
})

test('a queued message 1 ms short of its limit at the restart is not ended at the start: it fails 1 ms later', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.core.close()
  w.clock.advance(RESUME_MS - 1)
  const again = await w.reopen()
  await again.core.recover()
  assert.equal(row(again, 'om_1').state, 'queued')
  again.clock.advance(1)
  assert.equal(row(again, 'om_1').state, 'failed')
})

test('a queued message whose limit passed while the bridge was down fails at the start, at once', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.core.close()
  w.clock.advance(RESUME_MS + 60_000)
  assert.equal(row(w, 'om_1').state, 'queued', 'nothing counted while the bridge was down')
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual(
    [row(again, 'om_1').state, row(again, 'om_1').reason],
    ['failed', { code: 'timed-out', waitingFor: 'resume' }],
  )
  assert.deepEqual(changes(again, 'om_1'), [['failed', 1]])
})

test('an awaiting_pick row goes on counting its 24 hours from its stored start across a restart', async (t) => {
  const w = await coreWorld(t)
  const since = w.clock.now() - 23 * 60 * 60 * 1000
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text, waiting_since, waiting_for)
       VALUES ('om_pick', 'prompt', 'live', 'awaiting_pick', 1, ?, 'hello', ?, 'pick')`,
    )
    .run(since, since)
  const again = await w.reopen()
  await again.core.recover()
  again.clock.advance(60 * 60 * 1000 - 1)
  assert.equal(row(again, 'om_pick').state, 'awaiting_pick')
  again.clock.advance(1)
  assert.deepEqual(
    [row(again, 'om_pick').state, row(again, 'om_pick').reason],
    ['discarded', { code: 'timed-out', waitingFor: 'pick' }],
  )
  // The first is the start's replay of a told state with no notice recorded (ticket 38, test/core-notices.test.ts).
  assert.deepEqual(changes(again, 'om_pick'), [
    ['awaiting_pick', 1],
    ['discarded', 1],
  ])
})

test('at the start, what came with a registration is cleared, liveness and detached_since kept; queued, sent and submitting stay', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const start = w.clock.now()
  for (const [i, key] of ['om_a', 'om_b'].entries())
    await w.via.inbound.claim(message(w, key, topic, { createTime: start + i }))
  w.via.delivery.confirm('om_a~1', 'instance-1', true)
  w.via.sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: 'p1' })
  w.core.adapterChanged(AGENT, false)
  await w.via.inbound.claim(message(w, 'om_c', topic, { createTime: start + 2 }))
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: 'p2' })
  w.via.sessions.upsert(registration('s2'))
  w.via.sessions.setLiveness('s2', 'detached')
  const detachedSince = w.via.sessions.get('s2')?.detachedSince
  assert.equal(typeof detachedSince, 'number')
  const queueBefore = w.via.delivery.queue('s1')
  const again = await w.reopen()
  await again.core.recover()
  const session = again.via.sessions.get('s1')
  assert.deepEqual([session?.state, session?.waitingFor, session?.promptId], [null, null, null])
  const other = again.via.sessions.get('s2')
  assert.deepEqual([other?.liveness, other?.detachedSince], ['detached', detachedSince])
  assert.deepEqual(again.via.delivery.queue('s1'), queueBefore)
  assert.deepEqual(
    queueBefore.map((queued) => [queued.key, queued.state, queued.confirmedBy]),
    [
      ['om_a', 'submitting', 'instance-1'],
      ['om_b', 'sent', null],
      ['om_c', 'queued', null],
    ],
  )
  assert.deepEqual(again.commits, [], 'nothing changed state')
})

test('a row settled more than 7 days ago is deleted, at the start and as a message comes; one settled since, or still open however old, stays', async (t) => {
  assert.equal(KEEP_SETTLED_MS, 7 * 24 * 60 * 60 * 1000, 'spec §4.2 inbound: 7 days')
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_old', topic, { createTime: CONNECTED_AT - 1 }))
  await w.via.inbound.claim(message(w, 'om_open', topic))
  w.via.delivery.confirm('om_open~1', 'instance-1', true)
  w.clock.advance(24 * 60 * 60 * 1000)
  await w.via.inbound.claim(message(w, 'om_later', topic))
  w.via.delivery.confirm('om_later~1', 'instance-1', true)
  w.via.delivery.report('om_later~1', { outcome: 'accepted' })
  const keys = (world: World): string[] =>
    world.db
      .prepare('SELECT key FROM inbound ORDER BY key')
      .all()
      .map((r) => String(r['key']))
  w.clock.advance(KEEP_SETTLED_MS - 24 * 60 * 60 * 1000)
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual(keys(again), ['om_later', 'om_old', 'om_open'], 'settled exactly 7 days ago: kept')
  again.clock.advance(1)
  await again.via.inbound.claim(message(again, 'om_new', topic))
  assert.deepEqual(keys(again), ['om_later', 'om_new', 'om_open'], 'a message coming deletes what settled 7 days ago')
  again.clock.advance(24 * 60 * 60 * 1000)
  const third = await again.reopen()
  await third.core.recover()
  assert.deepEqual(keys(third), ['om_new', 'om_open'], 'the start deletes it too; submitting is open, however old')
})

test('"重新发送" opens a settled row again: it is not deleted while it waits for its turn, however long ago it settled', async (t) => {
  const w = await coreWorld(t, { resume: () => ({ failed: 'not trusted' }) })
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  assert.equal(row(w, 'om_1').state, 'failed')
  w.via.sessions.setLiveness('s1', 'attached')
  w.clock.advance(KEEP_SETTLED_MS - 1)
  assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'done', state: 'sent' })
  w.clock.advance(2)
  await w.via.inbound.claim(message(w, 'om_2', topic))
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual([row(again, 'om_1').state, row(again, 'om_1').attempt], ['sent', 2], 'still there')
})

test('a wait whose row cannot be read at the start is logged, and the others go on', async (t) => {
  const w = await coreWorld(t)
  const since = w.clock.now() - RESUME_MS - 1
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text, result, waiting_since,
         waiting_for)
       VALUES (?, 'prompt', 's1', 'live', 'queued', 1, 0, '', ?, ?, 'resume')`,
    )
    .run('om_bad', 'not json', since)
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual(
    again.logs.map((line) => [line.level, line.event, line.extra?.detail]),
    [['error', 'inbound.expire-failed', { key: 'om_bad', waitingFor: 'resume' }]],
  )
})

test('a limit that comes due once the store is closed, as the bridge stops, does nothing and logs nothing', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.db.close()
  w.clock.advance(RESUME_MS)
  assert.deepEqual(w.logs, [])
})

test('a resume that fails once the store is closed, as the bridge stops, does nothing and logs nothing', async (t) => {
  let answer: (value: { failed: string }) => void = () => undefined
  const w = await coreWorld(t, {
    resume: () =>
      new Promise((resolve) => {
        answer = resolve
      }),
  })
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  w.db.close()
  answer({ failed: 'too late' })
  await settle()
  assert.deepEqual(w.logs, [])
})

test('a resume whose call is aborted as the bridge stops (its kernel closed past the drain) counts as started: its message stays queued, and after the start is sent once the session attaches', async (t) => {
  const w = await coreWorld(t, { resume: () => new Promise(() => undefined), drainTimeoutMs: 10 })
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  assert.deepEqual(
    w.asked.map((request) => request.op),
    ['resume'],
  )
  await w.kernel.root.close()
  await w.kernel.settled()
  await settle()
  assert.equal(stateIn(w.db, 'om_1'), 'queued')
  const again = await w.reopen({ resume: () => true })
  await again.core.recover()
  assert.deepEqual([row(again, 'om_1').state, row(again, 'om_1').waitingFor], ['queued', 'resume'])
  again.via.sessions.setLiveness('s1', 'attached')
  assert.equal(row(again, 'om_1').state, 'sent')
})

test('a resume that fails while a row of the session cannot be read is logged', async (t) => {
  let answer: (value: { failed: string }) => void = () => undefined
  const w = await coreWorld(t, {
    resume: () =>
      new Promise((resolve) => {
        answer = resolve
      }),
  })
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text, result)
       VALUES ('om_bad', 'prompt', 's1', 'live', 'queued', 1, 0, '', 'not json')`,
    )
    .run()
  answer({ failed: 'not trusted' })
  await settle()
  assert.deepEqual(
    w.logs.map((line) => [line.level, line.event, line.extra?.session]),
    [['error', 'spawn.resume-failed', 's1']],
  )
  assert.equal(row(w, 'om_1').state, 'queued', 'nothing was written')
})

test('a wait with one of its two columns, written behind the core’s back, is logged by its key as stored, an empty one too, and left out at the start; the others go on', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text, waiting_for, waiting_since)
       VALUES ('om_half', 'prompt', 's1', 'live', 'queued', 1, 0, '', 'resume', NULL),
              ('', 'prompt', 's1', 'live', 'queued', 1, 0, '', NULL, 0)`,
    )
    .run()
  w.core.close()
  w.clock.advance(RESUME_MS)
  const again = await w.reopen()
  await again.core.recover()
  assert.equal(row(again, 'om_1').state, 'failed', 'the readable wait ended')
  assert.equal(row(again, 'om_half').state, 'queued')
  assert.deepEqual(
    again.logs.map((line) => [line.level, line.event, line.extra?.detail]),
    [
      ['error', 'inbound.wait-unreadable', { key: '' }],
      ['error', 'inbound.wait-unreadable', { key: 'om_half' }],
    ],
  )
})
