// The core seam for a move from Feishu landing (M6 ticket 21, spec §9.7 steps 2 and 3; §4.4 "M6 加的行": "屏障落定"):
// the agent adapter, in the transaction that registers a process on session B that was on A, calls `sessions.moved`
// with every instance the process used on A. A barrier on A that one of them confirmed, `submitting` or reported run
// within 30 seconds (`landing`), lands: in that transaction what waits behind it moves to B, the topic is bound to B,
// the takeover goes to B and A's is turned off, what moved is decided on B, the barrier is marked `landed`, and
// `session.moved` says the topic followed. Unknown whether it ran, another process, or no barrier: only `session.moved`,
// the topic not followed. B bound already: what waits behind fails (`moved-to-bound`). A message still being routed as
// it lands is written on the session its topic is bound to then (`ifStillReceived`), and its adapter told. Real SQLite
// in a temporary directory, the fake clock, the fake adapter through the kernel's tokens.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WAITS } from '../src/core/waits.ts'
import {
  type AdapterAnswer,
  type ClassifyRequest,
  type CoreEvent,
  host,
  type Inbound,
  type SessionMove,
} from '../src/host/contract.ts'
import {
  coreWorld,
  message,
  readySession,
  registration,
  settle,
  thrownCause,
  type World,
  type WorldOptions,
} from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

const MOVE_MS = WAITS.landing.limitMs
const INSTANCE = 'instance-1'
/** The process of INSTANCE moving from s1 to s2. */
const MOVE: SessionMove = { from: 's1', to: 's2', instances: [INSTANCE] }

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** State, session, what `key` waits for and since when. */
function where(w: World, key: string): [string, string | null, string | null, number | null] {
  const { state, sessionId, waitingFor, waitingSince } = row(w, key)
  return [state, sessionId, waitingFor, waitingSince]
}

/** The inbound.state events the outlet got for `key`, as their states. */
function changes(w: World, key: string): string[] {
  return w.commits
    .flat()
    .flatMap((event: CoreEvent) => (event.hook === 'inbound.state' && event.key === key ? [event.state] : []))
}

/** The ids the holder of `sessionId` may be given now. */
function listed(w: World, sessionId: string): string[] {
  return w.via.delivery.listable(sessionId).map((item) => item.id)
}

/** What the barrier om_1 records of its move (`inbound.move`). */
function moveOf(w: World): unknown {
  return w.db.prepare(`SELECT move FROM inbound WHERE key = 'om_1'`).get()?.['move']
}

/** The session.moved events of every commit. */
function movedEvents(w: World): CoreEvent[] {
  return w.commits.flat().filter((event) => event.hook === 'session.moved')
}

/** Each session's takeover as [enabled, source]. */
function takeovers(w: World): Record<string, [boolean, string]> {
  return Object.fromEntries(w.via.takeover.list().map((each) => [each.sessionId, [each.enabled, each.source]]))
}

/** Claims `text` in `topic` as `key`, created now, and returns where it went; then a second passes. */
async function claim(w: World, key: string, topic: string, text = `text of ${key}`): Promise<string> {
  const claimed = await w.via.inbound.claim(message(w, key, topic, { text }))
  assert.ok(claimed.outcome === 'first', JSON.stringify(claimed))
  w.clock.advance(1000)
  return claimed.state
}

/** What the fake adapter answers a `classify`: `/clear` moves the session; any other is no move. */
function clearMoves(request: ClassifyRequest): AdapterAnswer {
  return { movesSession: request.text.startsWith('/clear') }
}

/**
 * Session s1 ready, a `/clear` from Feishu claimed as om_1 and confirmed by INSTANCE (the barrier, running), and om_2
 * claimed after it, waiting for the move. Returns the world and the topic.
 */
async function running(t: Hooks, more: WorldOptions = {}): Promise<{ w: World; topic: string }> {
  const w = await coreWorld(t, { classify: clearMoves, ...more })
  const topic = await readySession(w)
  assert.equal(await claim(w, 'om_1', topic, '/clear'), 'sent')
  assert.equal(await claim(w, 'om_2', topic), 'queued')
  assert.deepEqual(w.via.delivery.confirm('om_1~1', INSTANCE, true), { decision: 'execute' })
  return { w, topic }
}

/**
 * The adapter's registration of `move.to`, attached, in one transaction with `sessions.moved` (and `then`, when given),
 * as the adapter makes it; returns what `moved` answered and the events of that commit, by hook.
 */
function register(w: World, move: SessionMove = MOVE, then: () => void = () => undefined) {
  const before = w.commits.length
  const answered = w.via.transaction.transaction(() => {
    w.via.sessions.upsert(registration(move.to))
    w.via.sessions.setLiveness(move.to, 'attached')
    const moved = w.via.sessions.moved(move)
    then()
    return moved
  })
  const hooks = w.commits.slice(before).flat()
  return { answered, hooks }
}

/** How the barrier stands as the process registers s2, and how the test brings it there. */
const LANDS_FROM: readonly [string, (w: World) => void][] = [
  ['submitting (the registration before its ran)', () => undefined],
  [
    'reported ran, 30 s less 1 ms before',
    (w) => {
      w.via.delivery.report('om_1~1', { outcome: 'ran' })
      w.clock.advance(MOVE_MS - 1)
    },
  ],
  [
    'reconciled as accepted, 30 s less 1 ms before',
    (w) => {
      w.via.delivery.reconcile(INSTANCE, [{ id: 'om_1~1', result: { outcome: 'accepted' } }])
      w.clock.advance(MOVE_MS - 1)
    },
  ],
]

for (const [how, bring] of LANDS_FROM)
  test(`a barrier ${how} lands as its process registers another session: in one transaction what was behind it moves there and is sent, the topic is rebound, the takeover carried and the old one closed, the barrier landed, one session.moved; all of it there after a reopen`, async (t) => {
    const { w, topic } = await running(t)
    bring(w)
    const trail = w.trail.length
    const { answered, hooks } = register(w)
    assert.deepEqual(answered, { from: 's1', to: 's2', followed: true })
    assert.deepEqual(
      hooks.map((event) => [event.hook, 'sessionId' in event ? event.sessionId : null]),
      [
        ['session.registered', null],
        ['session.liveness', 's2'],
        ['binding.changed', 's1'],
        ['binding.changed', 's2'],
        ['takeover.changed', 's2'],
        ['takeover.changed', 's1'],
        ['inbound.state', 's2'],
        ['session.moved', null],
      ],
      'moved, rebound, the takeover carried, then decided on the new session',
    )
    assert.deepEqual(hooks.at(-1), { hook: 'session.moved', from: 's1', to: 's2', followed: true })
    await settle()
    assert.deepEqual(w.trail.slice(trail), ['open s2', 'told s2'], 'the new session’s holder told, the old one not')
    assert.deepEqual(changes(w, 'om_2'), ['received', 'queued', 'sent'], 'never taken back')
    assert.deepEqual(listed(w, 's2'), ['om_2~1'])
    assert.deepEqual(where(w, 'om_2'), ['sent', 's2', null, null])
    for (const world of [w, await w.reopen()]) {
      assert.deepEqual([row(world, 'om_2').state, row(world, 'om_2').sessionId], ['sent', 's2'])
      assert.equal(row(world, 'om_2').attempt, 1)
      assert.equal(world.via.bindings.byThread(topic)?.sessionId, 's2')
      assert.equal(world.via.bindings.get('s1'), undefined)
      assert.deepEqual(takeovers(world), { s1: [false, 'move'], s2: [true, 'move'] })
      assert.equal(moveOf(world), 'landed')
      assert.equal(row(world, 'om_1').sessionId, 's1', 'the barrier stays where it ran')
    }
  })

test('only what is after the landing barrier in queue order goes with it: a message created at the same moment with a smaller key, waiting behind an earlier barrier that arrived late, stays', async (t) => {
  const w = await coreWorld(t, { classify: clearMoves })
  const topic = await readySession(w)
  const at = w.clock.now()
  const arrive = async (key: string, createTime: number, text: string) =>
    (await w.via.inbound.claim(message(w, key, topic, { text, createTime }))).outcome
  assert.equal(await arrive('om_9', at, '/clear'), 'first')
  assert.deepEqual(w.via.delivery.confirm('om_9~1', INSTANCE, true), { decision: 'execute' })
  w.clock.advance(1000)
  assert.equal(await arrive('om_1', at - 500, '/clear'), 'first')
  assert.equal(await arrive('om_5', at, 'text of om_5'), 'first')
  const behind = w.clock.now()
  assert.deepEqual(where(w, 'om_5'), ['queued', 's1', 'move', behind], 'behind om_1, before om_9 in queue order')
  assert.equal(register(w).answered.followed, true)
  assert.deepEqual(
    where(w, 'om_5'),
    ['rejected', 's1', null, null],
    'not moved with om_9: taken back with s1’s takeover',
  )
  assert.deepEqual(row(w, 'om_5').reason, { code: 'not-taken-over' })
  assert.deepEqual(listed(w, 's2'), [])
})

test('a barrier landed before its ran: the late ran is recorded, the barrier stays landed, what moved stays sent', async (t) => {
  const { w } = await running(t)
  register(w)
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  assert.deepEqual([row(w, 'om_1').state, moveOf(w)], ['delivered', 'landed'])
  assert.deepEqual(where(w, 'om_2'), ['sent', 's2', null, null])
  w.clock.advance(MOVE_MS)
  assert.equal(row(w, 'om_2').state, 'sent')
})

test('a barrier reported ran, then its mod reloaded: the new instance’s registration of another session lands it, by process', async (t) => {
  const { w } = await running(t)
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  const { answered } = register(w, { ...MOVE, instances: [INSTANCE, 'instance-2'] })
  assert.equal(answered.followed, true)
  assert.deepEqual(where(w, 'om_2'), ['sent', 's2', null, null])
})

test('the mod reloaded before the barrier’s done: moved, then the old instance lost, in one transaction: landed, then the barrier unknown, still landed', async (t) => {
  const { w } = await running(t)
  const { answered } = register(w, { ...MOVE, instances: [INSTANCE, 'instance-2'] }, () => {
    w.via.delivery.lost(INSTANCE)
  })
  assert.equal(answered.followed, true)
  assert.deepEqual([row(w, 'om_1').state, moveOf(w)], ['unknown', 'landed'])
  assert.deepEqual(where(w, 'om_2'), ['sent', 's2', null, null])
})

// --- no landing: only session.moved -----------------------------------------------------------------------------------

test('the other order in that one transaction, the old instance lost before moved: the barrier is unknown first and lands nothing, only session.moved, not followed; what is behind waits (move-unknown)', async (t) => {
  const { w, topic } = await running(t)
  const lost = w.clock.now()
  const before = w.commits.length
  const answered = w.via.transaction.transaction(() => {
    w.via.sessions.upsert(registration(MOVE.to))
    w.via.sessions.setLiveness(MOVE.to, 'attached')
    w.via.delivery.lost(INSTANCE)
    return w.via.sessions.moved({ ...MOVE, instances: [INSTANCE, 'instance-2'] })
  })
  assert.deepEqual(answered, { from: 's1', to: 's2', followed: false })
  assert.equal(movedEvents(w).length, 1)
  assert.equal(w.commits.length, before + 1)
  assert.deepEqual([row(w, 'om_1').state, moveOf(w)], ['unknown', 'pending'])
  assert.deepEqual(where(w, 'om_2'), ['queued', 's1', 'move-unknown', lost])
  assert.equal(w.via.bindings.byThread(topic)?.sessionId, 's1')
})

test('another process registering another session lands nothing: only session.moved, not followed; what is behind waits on', async (t) => {
  const { w, topic } = await running(t)
  const ran = w.clock.now()
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  const { answered, hooks } = register(w, { ...MOVE, instances: ['instance-9'] })
  assert.deepEqual(answered, { from: 's1', to: 's2', followed: false })
  assert.deepEqual(
    hooks.map((event) => event.hook),
    ['session.registered', 'session.liveness', 'session.moved'],
  )
  assert.deepEqual(where(w, 'om_2'), ['queued', 's1', 'landing', ran])
  assert.equal(w.via.bindings.byThread(topic)?.sessionId, 's1')
  assert.deepEqual(takeovers(w), { s1: [true, 'test'] })
  assert.equal(moveOf(w), 'pending')
})

test('a process that used no instance on the session lands nothing', async (t) => {
  const { w } = await running(t)
  assert.equal(register(w, { ...MOVE, instances: [] }).answered.followed, false)
  assert.equal(moveOf(w), 'pending')
})

test('30 s after the barrier ran, a registration lands nothing: what was behind it failed (landing)', async (t) => {
  const { w } = await running(t)
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  w.clock.advance(MOVE_MS)
  assert.equal(register(w).answered.followed, false)
  assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'landing' })
})

/** How the barrier becomes unknown whether it ran. */
const UNKNOWN_BY: readonly [string, (w: World) => void][] = [
  [
    'its instance lost',
    (w) => {
      w.via.delivery.lost(INSTANCE)
    },
  ],
  [
    'reported failed',
    (w) => {
      w.via.delivery.report('om_1~1', { outcome: 'failed', error: 'Claude Code threw' })
    },
  ],
]

for (const [by, bring] of UNKNOWN_BY)
  test(`a barrier unknown whether it ran (${by}): the same process registering another session lands nothing, only session.moved, not followed; what is behind fails 30 s on (move-unknown)`, async (t) => {
    const { w, topic } = await running(t)
    const unknown = w.clock.now()
    bring(w)
    w.clock.advance(5000)
    assert.deepEqual(register(w).answered, { from: 's1', to: 's2', followed: false })
    assert.deepEqual(where(w, 'om_2'), ['queued', 's1', 'move-unknown', unknown])
    assert.equal(w.via.bindings.byThread(topic)?.sessionId, 's1')
    assert.equal(moveOf(w), 'pending')
    w.clock.advance(MOVE_MS - 5000)
    assert.deepEqual(row(w, 'om_2').reason, { code: 'timed-out', waitingFor: 'move-unknown' })
  })

test('sessions.moved for a session not registered, or to the session it is from, is refused, and nothing is written', async (t) => {
  const { w } = await running(t)
  assert.match(String(thrownCause(() => w.via.sessions.moved(MOVE))), /session s2 is not registered/)
  assert.match(String(thrownCause(() => w.via.sessions.moved({ ...MOVE, to: 's1' }))), /from s1 to itself/)
  assert.equal(moveOf(w), 'pending')
  assert.deepEqual(movedEvents(w), [])
})

// --- the two exceptions ------------------------------------------------------------------------------------------------

test('the new session has a topic already: what is behind the barrier fails (moved-to-bound), nothing rebound or carried, the barrier landed, not followed', async (t) => {
  const { w, topic } = await running(t)
  await claim(w, 'om_3', topic)
  const other = await readySession(w, 's2')
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  const { answered, hooks } = register(w)
  assert.deepEqual(answered, { from: 's1', to: 's2', followed: false })
  for (const key of ['om_2', 'om_3']) {
    assert.deepEqual(where(w, key), ['failed', 's1', null, null])
    assert.deepEqual(row(w, key).reason, { code: 'moved-to-bound' })
  }
  assert.deepEqual(
    hooks.filter((event) => event.hook === 'binding.changed' || event.hook === 'takeover.changed'),
    [],
  )
  assert.deepEqual([w.via.bindings.byThread(topic)?.sessionId, w.via.bindings.byThread(other)?.sessionId], ['s1', 's2'])
  assert.deepEqual(takeovers(w), { s1: [true, 'test'], s2: [true, 'test'] })
  assert.equal(moveOf(w), 'landed')
})

test('the old session lost its topic meanwhile: only the takeover is carried, nothing rebound, the barrier landed, not followed', async (t) => {
  const { w } = await running(t)
  w.via.bindings.unbind('s1')
  assert.equal(row(w, 'om_2').state, 'rejected')
  const { answered, hooks } = register(w)
  assert.deepEqual(answered, { from: 's1', to: 's2', followed: false })
  assert.deepEqual(
    hooks.filter((event) => event.hook === 'binding.changed'),
    [],
  )
  assert.equal(w.via.bindings.get('s2'), undefined)
  assert.deepEqual(takeovers(w), { s1: [false, 'move'], s2: [true, 'move'] })
  assert.equal(moveOf(w), 'landed')
})

test('after landing, the old session registered again and the process moving on lands nothing more: the topic stays with the new session, where what comes goes', async (t) => {
  const { w, topic } = await running(t)
  register(w)
  w.via.sessions.upsert(registration('s1'))
  w.via.sessions.setLiveness('s1', 'attached')
  assert.equal(register(w, { from: 's1', to: 's3', instances: [INSTANCE] }).answered.followed, false)
  assert.equal(w.via.bindings.byThread(topic)?.sessionId, 's2')
  assert.equal(await claim(w, 'om_4', topic), 'sent')
  assert.equal(row(w, 'om_4').sessionId, 's2')
})

// --- a message still being routed as it lands --------------------------------------------------------------------------

/** A plugin whose `inbound.rewrite` holds the message of `key` until the test lets it go; any other passes at once. */
function holding(key: string): { plugin: ReturnType<typeof host.plugin>; release: () => void } {
  const held: (() => void)[] = []
  const plugin = host.plugin({
    name: 'holding',
    version: '1.0.0',
    'inbound.rewrite': (draft: { text: string }, context: { key: string }) =>
      context.key === key
        ? new Promise<{ text: string }>((resolve) =>
            held.push(() => {
              resolve(draft)
            }),
          )
        : draft,
  })
  const release = (): void => {
    const next = held.shift()
    assert.ok(next, `${key} is not held`)
    next()
  }
  return { plugin, release }
}

test('a message still in interception as the barrier lands is written on the new session: sent, never turned away, and only the new session’s holder told, its scope opened first', async (t) => {
  const held = holding('om_3')
  const { w, topic } = await running(t, { plugins: [held.plugin] })
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  const claimed = w.via.inbound.claim(message(w, 'om_3', topic))
  await settle()
  assert.equal(row(w, 'om_3').state, 'received')
  register(w)
  await settle()
  const trail = w.trail.length
  held.release()
  const done = await claimed
  assert.ok('state' in done)
  assert.equal(done.state, 'sent')
  assert.deepEqual(where(w, 'om_3'), ['sent', 's2', null, null])
  assert.deepEqual(changes(w, 'om_3'), ['received', 'sent'])
  assert.deepEqual(w.trail.slice(trail), ['open s2', 'told s2'])
  assert.deepEqual(listed(w, 's2'), ['om_2~1', 'om_3~1'])
})

test('a message picked for the old session, in interception as the barrier lands in its topic, does not follow the topic: decided on the session picked, turned away there', async (t) => {
  const held = holding('om_p')
  const w = await coreWorld(t, { classify: clearMoves, plugins: [held.plugin] })
  const early = await w.via.inbound.claim(message(w, 'om_p', 'omt_s1'))
  assert.ok('state' in early)
  assert.equal(early.state, 'awaiting_pick', 'its topic bound to nothing yet')
  w.clock.advance(1000)
  const topic = await readySession(w)
  assert.equal(topic, 'omt_s1')
  assert.equal(await claim(w, 'om_1', topic, '/clear'), 'sent')
  assert.deepEqual(w.via.delivery.confirm('om_1~1', INSTANCE, true), { decision: 'execute' })
  const picked = w.via.delivery.pick('om_p', 's1')
  await settle()
  assert.deepEqual([row(w, 'om_p').state, row(w, 'om_p').path], ['received', 'pick'])
  assert.equal(register(w).answered.followed, true)
  held.release()
  assert.deepEqual(await picked, { outcome: 'done', state: 'rejected' })
  assert.deepEqual(where(w, 'om_p'), ['rejected', 's1', null, null])
  assert.deepEqual(row(w, 'om_p').reason, { code: 'not-taken-over' })
})

test('a message behind both a barrier and a slash command still being classified moves with the barrier, waits there for the classification from the landing, and goes on once the command is written there', async (t) => {
  let answer: ((value: AdapterAnswer) => void) | undefined
  const classify = (request: ClassifyRequest): AdapterAnswer | Promise<AdapterAnswer> =>
    request.text === '/model'
      ? new Promise((resolve) => {
          answer = resolve
        })
      : clearMoves(request)
  const w = await coreWorld(t, { classify })
  const topic = await readySession(w)
  assert.equal(await claim(w, 'om_1', topic, '/clear'), 'sent')
  assert.deepEqual(w.via.delivery.confirm('om_1~1', INSTANCE, true), { decision: 'execute' })
  const model = w.via.inbound.claim(message(w, 'om_2', topic, { text: '/model' }))
  await settle()
  assert.equal(row(w, 'om_2').state, 'received')
  w.clock.advance(1000)
  assert.equal(await claim(w, 'om_3', topic), 'queued')
  assert.equal(row(w, 'om_3').waitingFor, 'move', 'the barrier before the classification')
  w.via.delivery.report('om_1~1', { outcome: 'ran' })
  assert.equal(row(w, 'om_3').waitingFor, 'landing')
  w.clock.advance(1000)
  const landed = w.clock.now()
  assert.equal(register(w).answered.followed, true)
  assert.deepEqual(where(w, 'om_3'), ['queued', 's2', 'classify', landed])
  assert.deepEqual(changes(w, 'om_3'), ['received', 'queued'], 'no event for the new wait')
  assert.ok(answer, 'the slash command is being classified')
  answer({ movesSession: false })
  const done = await model
  assert.ok('state' in done)
  assert.equal(done.state, 'sent')
  assert.deepEqual(where(w, 'om_2'), ['sent', 's2', null, null])
  assert.deepEqual(where(w, 'om_3'), ['sent', 's2', null, null])
  assert.deepEqual(listed(w, 's2'), ['om_2~1', 'om_3~1'])
})

for (const [how, final, reason] of [
  ['refused by the adapter', { refuse: 'no such command' }, 'agent-refused'],
  ['an answer the core cannot read', true, 'intercept-failed'],
] as const)
  test(`a slash command still being classified as the barrier lands, then ${how}: turned away on the new session, and what waited behind it there goes on at once`, async (t) => {
    let answer: ((value: AdapterAnswer) => void) | undefined
    const classify = (request: ClassifyRequest): AdapterAnswer | Promise<AdapterAnswer> =>
      request.text === '/model'
        ? new Promise((resolve) => {
            answer = resolve
          })
        : clearMoves(request)
    const w = await coreWorld(t, { classify })
    const topic = await readySession(w)
    assert.equal(await claim(w, 'om_1', topic, '/clear'), 'sent')
    assert.deepEqual(w.via.delivery.confirm('om_1~1', INSTANCE, true), { decision: 'execute' })
    const model = w.via.inbound.claim(message(w, 'om_2', topic, { text: '/model' }))
    await settle()
    w.clock.advance(1000)
    assert.equal(await claim(w, 'om_3', topic), 'queued')
    w.via.delivery.report('om_1~1', { outcome: 'ran' })
    assert.equal(register(w).answered.followed, true)
    assert.deepEqual(where(w, 'om_3').slice(0, 3), ['queued', 's2', 'classify'])
    assert.ok(answer, 'the slash command is being classified')
    answer(final)
    await model
    assert.deepEqual(
      [row(w, 'om_2').state, row(w, 'om_2').sessionId, row(w, 'om_2').reason?.code],
      ['rejected', 's2', reason],
    )
    assert.deepEqual(where(w, 'om_3'), ['sent', 's2', null, null])
  })
