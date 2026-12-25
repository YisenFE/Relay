// The core seam for a message behind a slash command still being classified (M6 ticket 39, spec §4.4 "M6 加的行":
// "排在换会话后面（屏障）", its paragraph "还没归类完的斜杠命令也挡在前面"): `classify` is asked between two
// transactions, so a slash command stands `received` while its agent's adapter classifies it, and a message after it in
// its topic would otherwise be handed out first, into the old conversation. It waits for the classification
// (`classify`), 90 seconds from its arrival; once the slash command leaves `received` (in `moveTo`, where a barrier's
// moves are dealt with), what waits for it is decided again as arriving: behind it as a barrier, it waits for the move,
// its 90 seconds stopped; otherwise it goes on. A barrier ahead holds a message back before a classification does.
// Landing (`sessions.moved`), where what waits behind a barrier moves to the new session and waits for the
// classification there, is ticket 21's. Real SQLite in a temporary directory, the fake clock, the fake adapter through
// the kernel's tokens, answering `classify` when the test says.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decide, type Decide } from '../src/core/decide.ts'
import { WAITS } from '../src/core/waits.ts'
import { DISPATCH_LIMIT_MS } from '../src/host/dispatch.ts'
import {
  type AdapterAnswer,
  type AdapterRequest,
  type Claimed,
  type ClassifyRequest,
  type CoreEvent,
  host,
  type Inbound,
} from '../src/host/contract.ts'
import { coreWorld, message, readySession, registration, settle, type World, type WorldOptions } from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

const CLASSIFY_MS = WAITS.classify.limitMs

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

/** The inbound.state events the outlet got for `key`, as their states. */
function changes(w: World, key: string): string[] {
  return w.commits
    .flat()
    .flatMap((event: CoreEvent) => (event.hook === 'inbound.state' && event.key === key ? [event.state] : []))
}

/** The ids the holder of s1 may be given now. */
function listed(w: World): string[] {
  return w.via.delivery.listable('s1').map((item) => item.id)
}

/**
 * The adapter's answers to `classify`: each text in `now` is answered at once; any other waits for the test to
 * `answer` it (or never is, until its 10 seconds are up).
 */
class Answers {
  private readonly now: Readonly<Record<string, AdapterAnswer>>
  private readonly waiting = new Map<string, (answer: AdapterAnswer | Promise<AdapterAnswer>) => void>()

  constructor(now: Readonly<Record<string, AdapterAnswer>> = {}) {
    this.now = now
  }

  classify(request: ClassifyRequest): AdapterAnswer | Promise<AdapterAnswer> {
    const known = this.now[request.text]
    if (known !== undefined) return known
    return new Promise((resolve) => this.waiting.set(request.text, resolve))
  }

  /** Answers the classification of `text` asked last. */
  answer(text: string, answer: AdapterAnswer | Promise<AdapterAnswer>): void {
    const resolve = this.waiting.get(text)
    assert.ok(resolve, `${text} is not being classified`)
    this.waiting.delete(text)
    resolve(answer)
  }
}

/** A world whose adapter classifies as `answers` says, with session s1 ready; returns it and the topic. */
async function ready(t: Hooks, answers: Answers, more: WorldOptions = {}): Promise<{ w: World; topic: string }> {
  const w = await coreWorld(t, { classify: (request) => answers.classify(request), ...more })
  const topic = await readySession(w)
  return { w, topic }
}

/** Claims `text` in `topic` as `key`, created now, and returns where it went; then a second passes. */
async function claim(w: World, key: string, topic: string, text = `text of ${key}`): Promise<string> {
  const claimed = await w.via.inbound.claim(message(w, key, topic, { text }))
  assert.ok(claimed.outcome === 'first', JSON.stringify(claimed))
  w.clock.advance(1000)
  return claimed.state
}

/**
 * Claims the slash command `text` in `topic` as `key` and lets its route reach the adapter, which has not answered;
 * returns the claim, still in flight (wrapped, so that awaiting this does not await it), and a second passes.
 */
async function classifying(w: World, key: string, topic: string, text: string): Promise<{ claimed: Promise<Claimed> }> {
  const claimed = w.via.inbound.claim(message(w, key, topic, { text }))
  await settle()
  assert.equal(row(w, key).state, 'received', 'being classified')
  w.clock.advance(1000)
  return { claimed }
}

/** Where a claim ended. */
async function ended(claimed: Promise<Claimed>): Promise<string> {
  const done = await claimed
  assert.ok('state' in done, 'refused')
  return done.state
}

/**
 * Session s1 ready, the slash command om_1 (`text`) being classified, and om_2 claimed after it, which waits for the
 * classification from its arrival. Returns the world, the topic, om_1's claim and when om_2 arrived.
 */
async function behindClassifying(t: Hooks, answers: Answers, text = '/clear', more: WorldOptions = {}) {
  const { w, topic } = await ready(t, answers, more)
  const { claimed: slash } = await classifying(w, 'om_1', topic, text)
  const at = w.clock.now()
  assert.equal(await claim(w, 'om_2', topic), 'queued')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'classify', at])
  assert.deepEqual(listed(w), [], 'nothing handed out while om_1 is classified')
  return { w, topic, slash, at }
}

test('a message after a slash command being classified waits for it; classified as a move, it is the barrier, and what waited waits for the move with no limit, no event', async (t) => {
  const answers = new Answers()
  const { w, slash } = await behindClassifying(t, answers)
  answers.answer('/clear', { movesSession: true })
  assert.equal(await ended(slash), 'sent')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', w.clock.now()])
  assert.deepEqual(changes(w, 'om_2'), ['received', 'queued'], 'its state did not change: no inbound.state')
  w.clock.advance(10 * CLASSIFY_MS)
  assert.deepEqual(where(w, 'om_2')[0], 'queued', 'its wait stopped')
  assert.deepEqual(listed(w), ['om_1~1'])
})

test('a message after a slash command being classified waits for it; classified as no move, it goes on: handed out after it', async (t) => {
  const answers = new Answers()
  const { w, slash } = await behindClassifying(t, answers, '/model')
  answers.answer('/model', { movesSession: false })
  assert.equal(await ended(slash), 'sent')
  assert.deepEqual(where(w, 'om_2'), ['sent', null, null])
  assert.deepEqual(changes(w, 'om_2'), ['received', 'queued', 'sent'])
  assert.deepEqual(listed(w), ['om_1~1', 'om_2~1'])
  w.clock.advance(CLASSIFY_MS)
  assert.equal(row(w, 'om_2').state, 'sent', 'its wait stopped')
})

/** How a classification turns the slash command away, and how the test brings it about. */
const REFUSALS: readonly [string, (answers: Answers, w: World) => void][] = [
  [
    'agent-refused',
    (answers) => {
      answers.answer('/resume x', { refuse: '不能从飞书发 /resume' })
    },
  ],
  [
    'intercept-failed (it throws)',
    (answers) => {
      answers.answer('/resume x', Promise.reject(new Error('broke')))
    },
  ],
  [
    'intercept-failed (past its 10 seconds)',
    (_, w) => {
      w.clock.advance(DISPATCH_LIMIT_MS)
    },
  ],
]

for (const [refusal, bring] of REFUSALS)
  test(`a message after a slash command being classified goes on once the command is turned away, ${refusal}`, async (t) => {
    const answers = new Answers()
    const { w, slash } = await behindClassifying(t, answers, '/resume x')
    bring(answers, w)
    assert.equal(await ended(slash), 'rejected')
    assert.equal(row(w, 'om_1').reason?.code, refusal.split(' ')[0])
    assert.deepEqual(where(w, 'om_2'), ['sent', null, null])
    assert.deepEqual(listed(w), ['om_2~1'])
  })

/** The agent of the adapter a test disables while a slash command is held in interception. */
const OTHER = 'other-agent'

test('a message after a slash command still in interception waits for its classification; no adapter answers it (agent-absent): the message goes on', async (t) => {
  const held: (() => void)[] = []
  const interceptor = host.plugin({
    name: 'interceptor',
    version: '1.0.0',
    'inbound.rewrite': (draft: { text: string }) =>
      draft.text.startsWith('/')
        ? new Promise<{ text: string }>((resolve) =>
            held.push(() => {
              resolve(draft)
            }),
          )
        : draft,
  })
  const other = host.plugin({
    name: 'other-adapter',
    version: '1.0.0',
    'agent.adapter': {
      [OTHER]: (request: AdapterRequest): AdapterAnswer => (request.op === 'classify' ? { movesSession: true } : true),
    },
  })
  const w = await coreWorld(t, { plugins: [interceptor, other] })
  w.via.sessions.upsert({ ...registration('s2'), agent: OTHER })
  w.via.sessions.setLiveness('s2', 'attached')
  w.via.takeover.set('s2', true, 'test')
  w.core.adapterChanged(OTHER, true)
  const topic = (await w.via.bindings.ensure('s2')).threadId
  const slash = w.via.inbound.claim(message(w, 'om_1', topic, { text: '/clear' }))
  await settle()
  w.clock.advance(1000)
  assert.equal(await claim(w, 'om_2', topic), 'queued')
  assert.equal(row(w, 'om_2').waitingFor, 'classify')
  await w.kernel.disable('other-adapter')
  held.shift()?.()
  assert.equal(await ended(slash), 'rejected')
  assert.deepEqual(row(w, 'om_1').reason, { code: 'agent-absent' })
  assert.deepEqual(where(w, 'om_2'), ['sent', null, null])
})

test('a slash command whose route throws stays received: what waits for its classification fails 90 s from its arrival (timed-out, classify)', async (t) => {
  let broken = false
  const failing: Decide = (facts, moment) => {
    if (broken) throw new Error('the route broke')
    return decide(facts, moment)
  }
  const answers = new Answers()
  const { w, topic, slash, at } = await behindClassifying(t, answers, '/clear', { decide: failing })
  broken = true
  answers.answer('/clear', { movesSession: true })
  await assert.rejects(slash)
  broken = false
  assert.equal(row(w, 'om_1').state, 'received')
  assert.equal(await claim(w, 'om_3', topic), 'queued')
  assert.deepEqual(where(w, 'om_3'), ['queued', 'classify', at + 1000], 'from its own arrival')
  w.clock.advance(at + CLASSIFY_MS - 1 - w.clock.now())
  assert.equal(row(w, 'om_2').state, 'queued')
  w.clock.advance(1)
  assert.deepEqual(where(w, 'om_2'), ['failed', null, null])
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'classify' })
  assert.equal(row(w, 'om_3').state, 'queued', 'om_3 counts from its own arrival')
  w.clock.advance(1000)
  assert.deepEqual(row(w, 'om_3').reason, { code: 'timed-out', waitingFor: 'classify' })
})

test('a restart while a message waits for a slash command to be classified: the wait goes on from the stored moment', async (t) => {
  let broken = false
  const failing: Decide = (facts, moment) => {
    if (broken) throw new Error('the route broke')
    return decide(facts, moment)
  }
  const answers = new Answers()
  const { w, slash, at } = await behindClassifying(t, answers, '/clear', { decide: failing })
  broken = true
  answers.answer('/clear', { movesSession: true })
  await assert.rejects(slash)
  w.clock.advance(at + CLASSIFY_MS - 5000 - w.clock.now())
  const again = await w.reopen()
  await again.core.recover()
  assert.equal(row(again, 'om_1').state, 'received', 'routed again at the start, and it threw again')
  assert.deepEqual(where(again, 'om_2'), ['queued', 'classify', at])
  again.clock.advance(4999)
  assert.equal(row(again, 'om_2').state, 'queued')
  again.clock.advance(1)
  assert.deepEqual(row(again, 'om_2').reason, { code: 'timed-out', waitingFor: 'classify' })
})

test('a message behind both a barrier not run yet and a slash command being classified waits for the move, not the classification', async (t) => {
  const answers = new Answers({ '/clear': { movesSession: true } })
  const { w, topic } = await ready(t, answers)
  assert.equal(await claim(w, 'om_1', topic, '/clear'), 'sent')
  const { claimed: model } = await classifying(w, 'om_2', topic, '/model')
  assert.equal(await claim(w, 'om_3', topic), 'queued')
  assert.equal(row(w, 'om_3').waitingFor, 'move')
  const waited = where(w, 'om_3')
  answers.answer('/model', { movesSession: false })
  assert.equal(await ended(model), 'queued')
  assert.equal(row(w, 'om_2').waitingFor, 'move', 'the slash command itself waits behind the barrier')
  assert.deepEqual(where(w, 'om_3'), waited, 'unchanged')
  assert.deepEqual(changes(w, 'om_3'), ['received', 'queued'])
})

test('a barrier sent again ("重新发送") goes back to received: what waited behind it waits for its classification, then for the move again, with no event', async (t) => {
  let asked = 0
  const answers = new Answers()
  const classify = (request: ClassifyRequest): AdapterAnswer | Promise<AdapterAnswer> =>
    asked++ === 0 ? { movesSession: true } : answers.classify(request)
  const w = await coreWorld(t, { classify })
  const topic = await readySession(w)
  assert.equal(await claim(w, 'om_1', topic, '/clear'), 'sent')
  assert.equal(await claim(w, 'om_2', topic), 'queued')
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  w.via.delivery.report('om_1~1', { outcome: 'failed', error: 'Claude Code threw' })
  assert.equal(row(w, 'om_2').waitingFor, 'move-unknown')
  w.clock.advance(1000)
  const resent = w.via.delivery.resend('om_1', 1)
  await settle()
  const pressed = w.clock.now()
  assert.deepEqual(where(w, 'om_1')[0], 'received')
  assert.deepEqual(where(w, 'om_2'), ['queued', 'classify', pressed])
  answers.answer('/clear', { movesSession: true })
  assert.deepEqual(await resent, { outcome: 'done', state: 'sent' })
  assert.deepEqual(where(w, 'om_2'), ['queued', 'move', pressed])
  assert.deepEqual(changes(w, 'om_2'), ['received', 'queued'])
})

test('a slash command withdrawn while it is classified is discarded and does not run; what waited behind it goes on at once', async (t) => {
  const answers = new Answers()
  const w = await coreWorld(t, { classify: (request) => answers.classify(request) })
  const topic = await readySession(w)
  const claiming = w.via.inbound.claim(message(w, 'om_1', topic, { text: '/compact' }))
  await settle()
  w.clock.advance(1000)
  await w.via.inbound.claim(message(w, 'om_2', topic))
  assert.deepEqual(where(w, 'om_2').slice(0, 2), ['queued', 'classify'])
  assert.deepEqual(w.via.delivery.withdraw('om_1'), { outcome: 'withdrawn' })
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').sessionId, row(w, 'om_2').state], ['discarded', 's1', 'sent'])
  answers.answer('/compact', { movesSession: false })
  assert.deepEqual(await claiming, { outcome: 'first', state: 'discarded' })
  assert.deepEqual([changes(w, 'om_1'), listed(w)], [['received', 'discarded'], ['om_2~1']])
})
