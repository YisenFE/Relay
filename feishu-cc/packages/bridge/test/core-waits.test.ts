// The core seam for the decision at work (ticket 35, spec §4.4 "排不排队", "判断在核心", "等待的上限"): where a
// message goes as it arrives, by each row of M4; the wait for a resume, its 2 minutes on the fake clock, and a resume
// that fails at once; a `queued` message decided again once what it waited for settled; and where a message queued
// again where it stood goes, each destination reached by one of ticket 34's triggers. Every change is asserted on the
// core's event outlet too.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decide, type Facts } from '../src/core/decide.ts'
import { WAITS } from '../src/core/waits.ts'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { type AdapterAnswer, type AdapterRequest, type CoreEvent, host, type Inbound } from '../src/host/contract.ts'
import {
  AGENT,
  coreWorld,
  message,
  readySession,
  registration,
  settle,
  type World,
  type WorldOptions,
} from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

const RESUME_MS = WAITS.resume.limitMs

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** The inbound.state events the outlet got for `key`, as [state, attempt, reason]. */
function changes(w: World, key: string): [string, number, unknown][] {
  return w.commits
    .flat()
    .flatMap((event: CoreEvent) =>
      event.hook === 'inbound.state' && event.key === key ? [[event.state, event.attempt, event.reason]] : [],
    )
}

/** The requests the fake adapter got, as [op, session]. */
function asked(w: World): [string, string][] {
  return w.asked.map((request) => [request.op, request.sessionId])
}

/** Session s1 ready (attached, taken over, bound), then detached; returns its topic. */
async function detachedSession(w: World): Promise<string> {
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  return topic
}

/** Session s1 ready, and om_a, om_b, om_c claimed in its topic, a millisecond apart: each `sent`; om_b confirmed. */
async function three(t: Hooks, options: WorldOptions = {}): Promise<World> {
  const w = await coreWorld(t, options)
  const topic = await readySession(w)
  const start = w.clock.now()
  for (const [i, key] of ['om_a', 'om_b', 'om_c'].entries())
    await w.via.inbound.claim(message(w, key, topic, { createTime: start + i }))
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'execute' })
  await settle()
  return w
}

test('the limits of the waits are the spec’s: resume 2 minutes, report 30 seconds, pick 24 hours, spawn 2 minutes, handover, silent, landing and move-unknown 30 seconds, classify 90; move none', () => {
  // Spec §4.4 "等待的上限" and §4.3 "票 37 的实现"; the other tests count from these constants, so they pin the numbers.
  assert.deepEqual(WAITS, {
    resume: { limitMs: 2 * 60 * 1000, past: 'failed' },
    report: { limitMs: 30 * 1000, past: 'failed' },
    pick: { limitMs: 24 * 60 * 60 * 1000, past: 'discarded' },
    spawn: { limitMs: 2 * 60 * 1000, past: 'failed' },
    handover: { limitMs: 30 * 1000, past: 'failed' },
    silent: { limitMs: 30 * 1000, past: 'failed' },
    landing: { limitMs: 30 * 1000, past: 'failed' },
    'move-unknown': { limitMs: 30 * 1000, past: 'failed' },
    classify: { limitMs: 90 * 1000, past: 'failed' },
  })
})

// --- as a message arrives ----------------------------------------------------------------------------------------

test('a session busy: what arrives is sent, and listed in order with what is before it and has no result', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const start = w.clock.now()
  await w.via.inbound.claim(message(w, 'om_1', topic, { createTime: start }))
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  w.via.sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: 'p1' })
  for (const [i, key] of ['om_2', 'om_3'].entries())
    assert.deepEqual(await w.via.inbound.claim(message(w, key, topic, { createTime: start + 1 + i })), {
      outcome: 'first',
      state: 'sent',
    })
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_2~1', 'om_3~1'],
  )
  assert.deepEqual(
    w.via.delivery.queue('s1').map((queued) => [queued.key, queued.state]),
    [
      ['om_1', 'submitting'],
      ['om_2', 'sent'],
      ['om_3', 'sent'],
    ],
  )
  assert.deepEqual(changes(w, 'om_3'), [
    ['received', 1, null],
    ['sent', 1, null],
  ])
})

test('a session detached: what arrives is queued waiting for a resume, the adapter asked once; 2 minutes on, each one not attached fails', async (t) => {
  const w = await coreWorld(t)
  const topic = await detachedSession(w)
  const start = w.clock.now()
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  w.clock.advance(10_000)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_2', topic)), { outcome: 'first', state: 'queued' })
  await settle()
  assert.deepEqual(asked(w), [['resume', 's1']], 'one resume for the session, not one per message')
  assert.deepEqual([row(w, 'om_1').waitingFor, row(w, 'om_1').waitingSince], ['resume', start])
  assert.deepEqual([row(w, 'om_2').waitingFor, row(w, 'om_2').waitingSince], ['resume', start + 10_000])
  assert.deepEqual(w.via.delivery.listable('s1'), [])
  w.clock.advance(RESUME_MS - 10_000 - 1)
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_2').state], ['queued', 'queued'])
  w.clock.advance(1)
  const timedOut = { code: 'timed-out', waitingFor: 'resume' }
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').reason], ['failed', timedOut])
  assert.deepEqual([row(w, 'om_1').waitingFor, row(w, 'om_1').waitingSince], [null, null])
  assert.equal(row(w, 'om_2').state, 'queued', 'om_2 counts from when it came')
  w.clock.advance(10_000)
  assert.deepEqual([row(w, 'om_2').state, row(w, 'om_2').reason], ['failed', timedOut])
  assert.deepEqual(changes(w, 'om_1'), [
    ['received', 1, null],
    ['queued', 1, null],
    ['failed', 1, timedOut],
  ])
  assert.deepEqual(changes(w, 'om_2').at(-1), ['failed', 1, timedOut])
})

test('a resume wait that times out keeps no card as where its notice goes, though one was recorded on the waiting message: only a session selector is kept', async (t) => {
  const w = await coreWorld(t)
  const topic = await detachedSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.via.inbound.setNotice({ key: 'om_1', state: 'queued', attempt: 1 }, 'om_late')
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').noticeCard], ['queued', 'om_late'])
  w.clock.advance(RESUME_MS)
  const ended = row(w, 'om_1')
  assert.deepEqual([ended.state, ended.noticeCard, ended.originCard], ['failed', null, null])
})

test('a resume that fails at once fails every message waiting for it, with the adapter’s reason; the next message asks again', async (t) => {
  const w = await coreWorld(t, { resume: () => ({ failed: 'Workspace not trusted' }) })
  const topic = await detachedSession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  await settle()
  const reason = { code: 'resume-failed', text: 'Workspace not trusted' }
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').reason], ['failed', reason])
  assert.deepEqual(changes(w, 'om_1').at(-1), ['failed', 1, reason])
  await w.via.inbound.claim(message(w, 'om_2', topic))
  await settle()
  assert.deepEqual(asked(w), [
    ['resume', 's1'],
    ['resume', 's1'],
  ])
  assert.equal(row(w, 'om_2').state, 'failed')
})

test('a resume that says nothing ends with its limit: a message coming from then on starts another, though an earlier one still waits', async (t) => {
  const w = await coreWorld(t)
  const topic = await detachedSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.clock.advance(100_000)
  await w.via.inbound.claim(message(w, 'om_2', topic))
  assert.deepEqual(asked(w), [['resume', 's1']], 'om_2 waits for the resume in flight')
  w.clock.advance(RESUME_MS - 100_000)
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_2').state], ['failed', 'queued'])
  await w.via.inbound.claim(message(w, 'om_3', topic))
  assert.deepEqual(asked(w), [
    ['resume', 's1'],
    ['resume', 's1'],
  ])
})

test('a resume ends when the session attaches: detached again soon after, the next message starts another', async (t) => {
  const w = await coreWorld(t)
  const topic = await detachedSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.clock.advance(3_000)
  w.via.sessions.setLiveness('s1', 'attached')
  w.clock.advance(57_000)
  w.via.sessions.setLiveness('s1', 'detached')
  await w.via.inbound.claim(message(w, 'om_2', topic))
  assert.deepEqual(
    asked(w).filter(([op]) => op === 'resume'),
    [
      ['resume', 's1'],
      ['resume', 's1'],
    ],
  )
})

test('a resume no adapter answers, or whose adapter throws, fails at once, saying so', async (t) => {
  const throwing = host.plugin({
    name: 'throwing-adapter',
    version: '1.0.0',
    'agent.adapter': {
      broken: (): true => {
        throw new Error('adapter broke')
      },
    },
  })
  const w = await coreWorld(t, { plugins: [throwing] })
  for (const [sessionId, agent] of [
    ['s-none', 'nobody'],
    ['s-broken', 'broken'],
  ] as const) {
    w.via.sessions.upsert({ ...registration(sessionId), agent })
    // The host says it runs: its handler answers nothing for its agent, or throws.
    w.core.adapterChanged(agent, true)
    w.via.sessions.setLiveness(sessionId, 'detached')
    w.via.takeover.set(sessionId, true, 'test')
    await w.via.bindings.ensure(sessionId)
  }
  await w.via.inbound.claim(message(w, 'om_1', 'omt_s-none'))
  await w.via.inbound.claim(message(w, 'om_2', 'omt_s-broken'))
  await settle()
  assert.deepEqual(row(w, 'om_1').reason, { code: 'resume-failed', text: 'no agent adapter answers for nobody' })
  const broken = row(w, 'om_2')
  assert.equal(broken.state, 'failed')
  assert.ok(
    broken.reason?.code === 'resume-failed' && broken.reason.text.includes('adapter broke'),
    broken.reason?.code,
  )
  assert.deepEqual(w.asked, [], `the ${AGENT} adapter was not asked about other agents' sessions`)
})

/** The agent kind of an adapter a test disables, whose resume a reload aborts. */
const HELD = 'held-agent'

/**
 * An adapter of HELD whose every resume waits for good, recording each session it is asked about, as the real one
 * watches its job for 20 seconds (spec §7.7); disabling it past a drain of 0 aborts the call, as a reload does once
 * the drain is over. Its other requests are handled at once.
 */
function holdingAdapter(asked: string[]) {
  return host.plugin({
    name: 'holding-adapter',
    version: '1.0.0',
    'agent.adapter': {
      [HELD]: (request: AdapterRequest): AdapterAnswer | Promise<AdapterAnswer> => {
        if (request.op !== 'resume') return true
        asked.push(request.sessionId)
        return new Promise(() => undefined)
      },
    },
  })
}

/** Session s2 of HELD, its adapter running, taken over, bound and detached; returns its topic. */
async function heldSession(w: World): Promise<string> {
  w.via.sessions.upsert({ ...registration('s2'), agent: HELD })
  w.core.adapterChanged(HELD, true)
  w.via.sessions.setLiveness('s2', 'attached')
  w.via.takeover.set('s2', true, 'test')
  const topic = (await w.via.bindings.ensure('s2')).threadId
  w.via.sessions.setLiveness('s2', 'detached')
  return topic
}

test('a resume whose call the kernel aborts, as a reload retires its adapter past the drain, counts as started: its message waits on, and is sent once the session attaches', async (t) => {
  const asked: string[] = []
  const w = await coreWorld(t, { plugins: [holdingAdapter(asked)], drainTimeoutMs: 0 })
  const topic = await heldSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  assert.deepEqual(asked, ['s2'])
  await w.kernel.disable('holding-adapter')
  await w.kernel.settled()
  await settle()
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').waitingFor], ['queued', 'resume'])
  assert.deepEqual(changes(w, 'om_1'), [
    ['received', 1, null],
    ['queued', 1, null],
  ])
  assert.deepEqual(
    w.logs.map((line) => [line.level, line.event, line.extra?.session]),
    [['warn', 'spawn.resume-aborted', 's2']],
  )
  w.via.sessions.setLiveness('s2', 'attached')
  assert.equal(row(w, 'om_1').state, 'sent')
})

test('a resume aborted so stays in flight for its limit: a message coming meanwhile starts none, and with no session back each fails at its own limit, timed-out', async (t) => {
  const asked: string[] = []
  const w = await coreWorld(t, { plugins: [holdingAdapter(asked)], drainTimeoutMs: 0 })
  const topic = await heldSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  await w.kernel.disable('holding-adapter')
  await w.kernel.settled()
  await settle()
  w.clock.advance(60_000)
  // Were another resume started, no handler would answer it, and both messages would fail at once.
  await w.via.inbound.claim(message(w, 'om_2', topic))
  await settle()
  assert.deepEqual(asked, ['s2'])
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_2').state], ['queued', 'queued'])
  w.clock.advance(RESUME_MS - 60_000)
  const timedOut = { code: 'timed-out', waitingFor: 'resume' }
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').reason], ['failed', timedOut])
  assert.equal(row(w, 'om_2').state, 'queued')
  w.clock.advance(60_000)
  assert.deepEqual([row(w, 'om_2').state, row(w, 'om_2').reason], ['failed', timedOut])
})

test('the spawn service answers a resume whose call is aborted as started', async (t) => {
  const asked: string[] = []
  const w = await coreWorld(t, { plugins: [holdingAdapter(asked)], drainTimeoutMs: 0 })
  w.via.sessions.upsert({ ...registration('s2'), agent: HELD })
  const resumed = w.via.spawn.resume('s2')
  await settle()
  assert.deepEqual(asked, ['s2'])
  await w.kernel.disable('holding-adapter')
  assert.deepEqual(await resumed, { outcome: 'started' })
})

test('a resume rejected otherwise fails at once, though the handler threw an ABORTED of its own: the kernel gives it as HANDLER', async (t) => {
  const throwing = host.plugin({
    name: 'throwing-adapter',
    version: '1.0.0',
    'agent.adapter': {
      [HELD]: (): true => {
        throw new KernelError('ABORTED', 'a call of its own was aborted', { scope: 'root', phase: 'call' })
      },
    },
  })
  const w = await coreWorld(t, { plugins: [throwing] })
  const topic = await heldSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  const failed = row(w, 'om_1')
  assert.equal(failed.state, 'failed')
  assert.ok(
    failed.reason?.code === 'resume-failed' && failed.reason.text.includes('a call of its own was aborted'),
    JSON.stringify(failed.reason),
  )
})

test('a session waiting for the person: what arrives is rejected, saying what it waits for; nothing is listed', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'permission', promptId: 'p1' })
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'rejected' })
  const reason = { code: 'waiting', waitingFor: 'permission' }
  assert.deepEqual(row(w, 'om_1').reason, reason)
  assert.deepEqual(changes(w, 'om_1').at(-1), ['rejected', 1, reason])
  assert.deepEqual(w.via.delivery.listable('s1'), [])
  assert.deepEqual(w.asked, [])
})

test('a session blocked (open in a terminal not using feishu-cc): what arrives is rejected, to be dealt with at the computer, and not resumed', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'blocked')
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'rejected' })
  assert.deepEqual(row(w, 'om_1').reason, { code: 'blocked' })
  assert.deepEqual(changes(w, 'om_1').at(-1), ['rejected', 1, { code: 'blocked' }])
  await settle()
  assert.deepEqual(w.asked, [])
})

test('a session whose liveness the adapter has not said yet: what arrives waits for the report, 30 seconds, then fails', async (t) => {
  const w = await coreWorld(t)
  w.via.sessions.upsert(registration('s1'))
  w.via.takeover.set('s1', true, 'test')
  const topic = (await w.via.bindings.ensure('s1')).threadId
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'queued' })
  assert.equal(row(w, 'om_1').waitingFor, 'report')
  w.clock.advance(WAITS.report.limitMs - 1)
  assert.equal(row(w, 'om_1').state, 'queued')
  w.clock.advance(1)
  assert.deepEqual(row(w, 'om_1').reason, { code: 'timed-out', waitingFor: 'report' })
  assert.deepEqual(w.asked, [])
})

// --- a queued message whose wait settled -------------------------------------------------------------------------

test('queued, and the session attaches (the resume worked): sent, listed, the adapter told; the old limit does nothing', async (t) => {
  const w = await coreWorld(t)
  const topic = await detachedSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.clock.advance(60_000)
  w.via.sessions.setLiveness('s1', 'attached')
  await settle()
  assert.equal(row(w, 'om_1').state, 'sent')
  assert.deepEqual([row(w, 'om_1').waitingFor, row(w, 'om_1').waitingSince], [null, null])
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_1~1'],
  )
  assert.deepEqual(asked(w), [
    ['resume', 's1'],
    ['listableChanged', 's1'],
  ])
  assert.deepEqual(changes(w, 'om_1').at(-1), ['sent', 1, null])
  w.clock.advance(RESUME_MS)
  assert.equal(row(w, 'om_1').state, 'sent', 'the limit of a wait that ended does nothing')
})

test('queued, and once the session attaches the table says not to run it (it waits for the person): rejected, as that row says', async (t) => {
  const w = await coreWorld(t)
  const topic = await detachedSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: 'p1' })
  w.via.sessions.setLiveness('s1', 'attached')
  const reason = { code: 'waiting', waitingFor: 'question' }
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').reason], ['rejected', reason])
  assert.deepEqual(changes(w, 'om_1').at(-1), ['rejected', 1, reason])
})

test('queued, and by the time the session attaches its takeover is off, or its binding gone: rejected', async (t) => {
  for (const [lose, reason] of [
    [(w: World) => w.via.takeover.set('s1', false, 'test'), { code: 'not-taken-over' }],
    [(w: World) => w.via.bindings.unbind('s1'), { code: 'unbound' }],
  ] as const) {
    const w = await coreWorld(t)
    const topic = await detachedSession(w)
    await w.via.inbound.claim(message(w, 'om_1', topic))
    lose(w)
    w.via.sessions.setLiveness('s1', 'attached')
    await settle()
    assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').reason], ['rejected', reason])
    assert.deepEqual(changes(w, 'om_1').at(-1), ['rejected', 1, reason])
    assert.deepEqual(asked(w), [['resume', 's1']], 'nothing is listed')
  }
})

test('queued waiting for the report, and the adapter says the session is detached: queued waiting for a resume, its 2 minutes from then', async (t) => {
  const w = await coreWorld(t)
  w.via.sessions.upsert(registration('s1'))
  w.via.takeover.set('s1', true, 'test')
  const topic = (await w.via.bindings.ensure('s1')).threadId
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.clock.advance(20_000)
  w.via.sessions.setLiveness('s1', 'detached')
  await settle()
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').waitingFor], ['queued', 'resume'])
  assert.deepEqual(asked(w), [['resume', 's1']])
  w.clock.advance(RESUME_MS - 1)
  assert.equal(row(w, 'om_1').state, 'queued', 'the report’s 30 seconds no longer count')
  w.clock.advance(1)
  assert.deepEqual(row(w, 'om_1').reason, { code: 'timed-out', waitingFor: 'resume' })
})

// --- queued again where it stood ---------------------------------------------------------------------------------

test('queued again: the session blocked before the sessionLeft came: rejected, not sent to hang', async (t) => {
  const w = await three(t)
  w.via.sessions.setLiveness('s1', 'blocked')
  w.via.delivery.report('om_b~1', { outcome: 'sessionLeft' })
  assert.deepEqual(
    [row(w, 'om_b').state, row(w, 'om_b').attempt, row(w, 'om_b').reason],
    ['rejected', 2, { code: 'blocked' }],
  )
  assert.deepEqual(changes(w, 'om_b').at(-1), ['rejected', 2, { code: 'blocked' }])
  assert.ok(!w.via.delivery.listable('s1').some((listed) => listed.key === 'om_b'))
})

test('queued again after the takeover was turned off: rejected, and a void for it names no attempt to queue', async (t) => {
  const w = await three(t)
  w.via.takeover.set('s1', false, 'test')
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void' })
  assert.deepEqual(
    [row(w, 'om_b').state, row(w, 'om_b').attempt, row(w, 'om_b').reason],
    ['rejected', 2, { code: 'not-taken-over' }],
  )
  assert.deepEqual(changes(w, 'om_b').at(-1), ['rejected', 2, { code: 'not-taken-over' }])
})

test('queued again after the binding went: rejected', async (t) => {
  const w = await three(t)
  w.via.bindings.unbind('s1')
  w.via.delivery.reconcile('instance-1', [])
  assert.deepEqual(
    [row(w, 'om_b').state, row(w, 'om_b').attempt, row(w, 'om_b').reason],
    ['rejected', 2, { code: 'unbound' }],
  )
  assert.deepEqual(changes(w, 'om_b').at(-1), ['rejected', 2, { code: 'unbound' }])
})

test('queued again while the session is detached: queued, a resume started, its 2 minutes counted from then', async (t) => {
  const w = await three(t)
  w.via.sessions.setLiveness('s1', 'detached')
  w.clock.advance(50_000)
  const asOf = w.clock.now()
  assert.deepEqual(w.via.delivery.confirm('om_b~1', 'instance-1', true), { decision: 'void', again: 'om_b~2' })
  await settle()
  assert.deepEqual(
    [row(w, 'om_b').state, row(w, 'om_b').attempt, row(w, 'om_b').waitingFor, row(w, 'om_b').waitingSince],
    ['queued', 2, 'resume', asOf],
  )
  assert.deepEqual(asked(w).at(-1), ['resume', 's1'])
  w.clock.advance(RESUME_MS - 1)
  assert.equal(row(w, 'om_b').state, 'queued')
  w.clock.advance(1)
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt], ['failed', 2])
  assert.deepEqual(changes(w, 'om_b').slice(-2), [
    ['queued', 2, null],
    ['failed', 2, { code: 'timed-out', waitingFor: 'resume' }],
  ])
})

test('queued again when it can be handed to the holder: sent, listed where it stood, the adapter told', async (t) => {
  const w = await three(t)
  const told = w.asked.length
  w.via.delivery.lost('instance-1')
  w.via.delivery.reconcile('instance-1', [])
  await settle()
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt], ['sent', 2])
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_a~1', 'om_b~2', 'om_c~1'],
  )
  assert.deepEqual(asked(w).slice(told), [['listableChanged', 's1']])
  assert.deepEqual(changes(w, 'om_b').at(-1), ['sent', 2, null])
})

test('queued again while the session waits for the person: sent all the same, since it was handed out before the wait', async (t) => {
  const w = await three(t)
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: 'p1' })
  w.via.delivery.report('om_b~1', { outcome: 'sessionLeft' })
  assert.deepEqual([row(w, 'om_b').state, row(w, 'om_b').attempt], ['sent', 2])
})

test('a message queued again into the wait it had before counts from the new start; the old limit does nothing', async (t) => {
  const w = await coreWorld(t)
  const topic = await detachedSession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.clock.advance(30_000)
  w.via.sessions.setLiveness('s1', 'attached')
  assert.equal(row(w, 'om_1').state, 'sent')
  w.clock.advance(30_000)
  const asOf = w.clock.now()
  w.via.sessions.setLiveness('s1', 'detached')
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').attempt, row(w, 'om_1').waitingSince], ['queued', 1, asOf])
  w.clock.advance(RESUME_MS - 60_000)
  assert.equal(row(w, 'om_1').state, 'queued', 'the first wait’s limit came and went')
  w.clock.advance(60_000)
  assert.equal(row(w, 'om_1').state, 'failed')
})

test('what is before a message, for the decision: the rows of its session with no result before it in queue order, never itself', async (t) => {
  const seen: [string, boolean][] = []
  const w = await coreWorld(t, {
    decide: (facts: Facts, moment) => {
      seen.push([moment, facts.ahead])
      return decide(facts, moment)
    },
  })
  const topic = await readySession(w)
  const start = w.clock.now()
  await w.via.inbound.claim(message(w, 'om_b', topic, { createTime: start }))
  await w.via.inbound.claim(message(w, 'om_a', topic, { createTime: start }))
  await w.via.inbound.claim(message(w, 'om_c', topic, { createTime: start }))
  seen.length = 0
  w.via.delivery.confirm('om_a~1', 'instance-2', false)
  w.via.delivery.confirm('om_b~1', 'instance-2', false)
  assert.deepEqual(seen, [
    ['requeue', false],
    ['requeue', true],
  ])
})

// --- sent --------------------------------------------------------------------------------------------------------

test('sent, and the session registers again (as when its holder changed): it stays sent and listed', async (t) => {
  const w = await three(t)
  w.via.sessions.upsert({ ...registration('s1'), name: 'renamed' })
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_a~1', 'om_c~1'],
  )
  assert.deepEqual(changes(w, 'om_a'), [
    ['received', 1, null],
    ['sent', 1, null],
  ])
})
