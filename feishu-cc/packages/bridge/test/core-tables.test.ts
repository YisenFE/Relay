// The core seam for sessions, takeover and bindings (ticket 33): each action through its kernel token, as the fake
// adapter plugin calls it; the state in the store and the events at the outlet after each commit; a rollback that
// hands out nothing.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  BadColumn,
  field,
  integer,
  json,
  oneOf,
  orNull,
  type Read,
  type Row,
  stringList,
  text,
} from '../src/core/columns.ts'
import { Refused, type Threads } from '../src/core/parts.ts'
import type { Thread } from '../src/host/contract.ts'
import { coreWorld, fakeThreads, registration, settle, thrownCause } from './core-world.ts'

const START = Date.UTC(2026, 11, 9, 8, 0, 0)

test('sessions.upsert registers a session and updates its registration, raising session.registered each time', async (t) => {
  const w = await coreWorld(t)
  const first = w.via.sessions.upsert(registration('s1'))
  assert.deepEqual(first, {
    ...registration('s1'),
    liveness: null,
    detachedSince: null,
    state: null,
    waitingFor: null,
    promptId: null,
    lastSeen: START,
    forgottenAt: null,
    holding: null,
    holdingSince: null,
  })
  w.clock.advance(1000)
  const again = w.via.sessions.upsert({ ...registration('s1'), cwd: '/elsewhere', name: 'named', kind: 'bg' })
  assert.equal(again.cwd, '/elsewhere')
  assert.equal(again.name, 'named')
  assert.equal(again.kind, 'bg')
  assert.equal(again.lastSeen, START + 1000)
  assert.deepEqual(w.commits, [
    [{ hook: 'session.registered', session: first }],
    [{ hook: 'session.registered', session: again }],
  ])
  w.via.sessions.upsert(registration('s0'))
  assert.deepEqual(
    w.via.sessions.list().map((s) => s.sessionId),
    ['s0', 's1'],
  )
  assert.deepEqual(w.via.sessions.get('s1'), again)
  assert.equal(w.via.sessions.get('nobody'), undefined)
})

test('sessions.setLiveness writes liveness, keeps since when the session became detached, and raises session.liveness on a change only', async (t) => {
  const w = await coreWorld(t)
  w.via.sessions.upsert(registration('s1'))
  w.commits.length = 0
  assert.equal(w.via.sessions.setLiveness('s1', 'attached').liveness, 'attached')
  w.clock.advance(5000)
  const detached = w.via.sessions.setLiveness('s1', 'detached')
  assert.equal(detached.detachedSince, START + 5000)
  w.clock.advance(5000)
  assert.equal(w.via.sessions.setLiveness('s1', 'detached').detachedSince, START + 5000, 'still detached: since stays')
  const blocked = w.via.sessions.setLiveness('s1', 'blocked')
  assert.equal(blocked.detachedSince, null)
  assert.deepEqual(w.commits, [
    [{ hook: 'session.liveness', sessionId: 's1', liveness: 'attached' }],
    [{ hook: 'session.liveness', sessionId: 's1', liveness: 'detached' }],
    [{ hook: 'session.liveness', sessionId: 's1', liveness: 'blocked' }],
  ])
})

test('sessions.setState writes the activity, what it waits for and the turn, and raises session.state on a change only', async (t) => {
  const w = await coreWorld(t)
  w.via.sessions.upsert(registration('s1'))
  w.commits.length = 0
  const busy = { state: 'busy', waitingFor: null, promptId: 'p1' } as const
  assert.deepEqual(
    [w.via.sessions.setState('s1', busy)].map((s) => [s.state, s.waitingFor, s.promptId]),
    [['busy', null, 'p1']],
  )
  w.via.sessions.setState('s1', busy)
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: 'p1' })
  w.via.sessions.setState('s1', { state: 'waiting', waitingFor: 'question', promptId: 'p2' })
  assert.deepEqual(w.commits, [
    [{ hook: 'session.state', sessionId: 's1', ...busy }],
    [{ hook: 'session.state', sessionId: 's1', state: 'waiting', waitingFor: 'question', promptId: 'p1' }],
    [{ hook: 'session.state', sessionId: 's1', state: 'waiting', waitingFor: 'question', promptId: 'p2' }],
  ])
})

test('a liveness or state for a session not registered is refused, and nothing is written', async (t) => {
  const w = await coreWorld(t)
  const cause = thrownCause(() => w.via.sessions.setLiveness('ghost', 'attached'))
  assert.ok(cause instanceof Refused)
  assert.equal(cause.message, 'session ghost is not registered')
  assert.ok(
    thrownCause(() => w.via.sessions.setState('ghost', { state: 'idle', waitingFor: null, promptId: null })) instanceof
      Refused,
  )
  assert.deepEqual(w.via.sessions.list(), [])
  assert.deepEqual(w.commits, [])
})

test('takeover.set turns a session on and off with since and source, raises takeover.changed, and setting it as it is changes nothing', async (t) => {
  const w = await coreWorld(t)
  assert.equal(w.via.takeover.get('s1'), undefined)
  const on = w.via.takeover.set('s1', true, 'button')
  assert.deepEqual(on, { sessionId: 's1', enabled: true, since: START, source: 'button' })
  w.clock.advance(1000)
  assert.deepEqual(w.via.takeover.set('s1', true, 'command'), on, 'already on: since and source stay')
  const off = w.via.takeover.set('s1', false, 'command')
  assert.deepEqual(off, { sessionId: 's1', enabled: false, since: START + 1000, source: 'command' })
  w.via.takeover.set('s0', true, 'button')
  assert.deepEqual(w.via.takeover.get('s1'), off)
  assert.deepEqual(
    w.via.takeover.list().map((row) => [row.sessionId, row.enabled]),
    [
      ['s0', true],
      ['s1', false],
    ],
  )
  assert.deepEqual(
    w.commits
      .flat()
      .map((event) => (event.hook === 'takeover.changed' ? [event.sessionId, event.takeover.enabled] : event.hook)),
    [
      ['s1', true],
      ['s1', false],
      ['s0', true],
    ],
  )
})

test('bindings.ensure makes a topic through the port and then binds it; a second ensure gives the binding without the port', async (t) => {
  const made: string[] = []
  const threads: Threads = {
    create: (sessionId) => {
      made.push(sessionId)
      return fakeThreads.create(sessionId)
    },
  }
  const w = await coreWorld(t, { threads })
  const binding = await w.via.bindings.ensure('s1')
  const expected = { sessionId: 's1', chatId: 'oc_chat', rootMessageId: 'om_root_s1', threadId: 'omt_s1' }
  assert.deepEqual(binding, expected)
  assert.deepEqual(await w.via.bindings.ensure('s1'), expected)
  assert.deepEqual(made, ['s1'])
  assert.deepEqual(w.via.bindings.get('s1'), expected)
  assert.deepEqual(w.via.bindings.byThread('omt_s1'), expected)
  assert.equal(w.via.bindings.get('s2'), undefined)
  assert.equal(w.via.bindings.byThread('omt_s2'), undefined)
  assert.deepEqual(w.via.bindings.byRoot('om_root_s1'), expected)
  assert.equal(w.via.bindings.byRoot('om_root_s2'), undefined)
  assert.deepEqual(w.commits, [[{ hook: 'binding.changed', sessionId: 's1', binding: expected }]])
})

test('bindings.ensure called again while the topic is being made shares that one: one topic, one binding', async (t) => {
  const waiting: ((thread: Thread) => void)[] = []
  const threads: Threads = { create: () => new Promise((resolve) => waiting.push(resolve)) }
  const w = await coreWorld(t, { threads })
  const both = Promise.allSettled([w.via.bindings.ensure('s1'), w.via.bindings.ensure('s1')])
  await Promise.resolve()
  assert.equal(waiting.length, 1, 'one topic asked for')
  for (const resolve of waiting) resolve({ chatId: 'c', rootMessageId: 'r', threadId: 't' })
  const [first, second] = await both
  assert.equal(first.status, 'fulfilled')
  assert.deepEqual(second, first)
  assert.equal(w.commits.length, 1)
})

test('bindings.ensure whose port fails writes no binding and rejects with what the port threw', async (t) => {
  const broken = new Error('topic not made')
  const w = await coreWorld(t, { threads: { create: () => Promise.reject(broken) } })
  await assert.rejects(
    w.via.bindings.ensure('s1'),
    (error: unknown) => error instanceof Error && error.cause === broken,
  )
  assert.equal(w.via.bindings.get('s1'), undefined)
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM bindings').get()?.['n'], 0)
  assert.deepEqual(w.commits, [])
})

test('a topic is bound to one session and a session to one topic: a second either way is refused, and nothing changes', async (t) => {
  const w = await coreWorld(t, {
    threads: {
      create: (sessionId) => Promise.resolve({ chatId: 'c', rootMessageId: `r-${sessionId}`, threadId: 'same-topic' }),
    },
  })
  await w.via.bindings.ensure('s1')
  await assert.rejects(w.via.bindings.ensure('s2'), (error: unknown) => {
    const cause = error instanceof Error ? error.cause : undefined
    return cause instanceof Refused && cause.message === 'topic same-topic is bound to session s1 already'
  })
  assert.equal(w.via.bindings.get('s2'), undefined, 'a topic is not bound to a second session')
  const other = await coreWorld(t)
  await other.via.bindings.ensure('a')
  await other.via.bindings.ensure('b')
  const cause = thrownCause(() => other.via.bindings.rebind('omt_a', 'b'))
  assert.ok(cause instanceof Refused)
  assert.equal(cause.message, 'session b is bound to topic omt_b already', 'a session is not bound to a second topic')
  assert.equal(other.via.bindings.byThread('omt_a')?.sessionId, 'a')
  assert.equal(other.via.bindings.byThread('omt_b')?.sessionId, 'b')
})

test('bindings.ensure refuses a session that was bound while its topic was being made, and keeps the binding it has', async (t) => {
  let release: (thread: Thread) => void = () => undefined
  const w = await coreWorld(t, { threads: { create: () => new Promise((resolve) => (release = resolve)) } })
  const making = w.via.bindings.ensure('s1')
  const other = await coreWorld(t, { path: w.path })
  await other.via.bindings.ensure('s1')
  release({ chatId: 'c', rootMessageId: 'r', threadId: 'late-topic' })
  await assert.rejects(making, (error: unknown) => error instanceof Error && error.cause instanceof Refused)
  assert.equal(w.via.bindings.get('s1')?.threadId, 'omt_s1')
  assert.equal(w.via.bindings.byThread('late-topic'), undefined)
})

test('bindings.rebind moves a topic to another session, raising binding.changed for both; the same session changes nothing; an unbound topic is refused', async (t) => {
  const w = await coreWorld(t)
  await w.via.bindings.ensure('old')
  w.commits.length = 0
  const moved = w.via.bindings.rebind('omt_old', 'new')
  assert.deepEqual(moved, { sessionId: 'new', chatId: 'oc_chat', rootMessageId: 'om_root_old', threadId: 'omt_old' })
  assert.equal(w.via.bindings.get('old'), undefined)
  assert.deepEqual(w.via.bindings.get('new'), moved)
  assert.deepEqual(w.via.bindings.rebind('omt_old', 'new'), moved)
  assert.deepEqual(w.commits, [
    [
      { hook: 'binding.changed', sessionId: 'old', binding: null },
      { hook: 'binding.changed', sessionId: 'new', binding: moved },
    ],
  ])
  const cause = thrownCause(() => w.via.bindings.rebind('nowhere', 'new'))
  assert.ok(cause instanceof Refused)
  assert.equal(cause.message, 'topic nowhere is bound to no session')
})

test('bindings.unbind removes the binding, raising binding.changed, and says whether there was one', async (t) => {
  const w = await coreWorld(t)
  await w.via.bindings.ensure('s1')
  w.commits.length = 0
  assert.equal(w.via.bindings.unbind('s1'), true)
  assert.equal(w.via.bindings.get('s1'), undefined)
  assert.equal(w.via.bindings.unbind('s1'), false)
  assert.deepEqual(w.commits, [[{ hook: 'binding.changed', sessionId: 's1', binding: null }]])
})

test('core actions in a plugin transaction commit with its store writes and hand out their events after it; a throw rolls back both and hands out nothing', async (t) => {
  const w = await coreWorld(t)
  const store = w.core.store('fake-adapter')
  w.via.transaction.transaction(() => {
    w.via.sessions.upsert(registration('s1'))
    store.set('holder', 'instance-1')
    w.via.takeover.set('s1', true, 'test')
    assert.deepEqual(w.commits, [], 'nothing before the outer commit')
  })
  assert.deepEqual(
    w.commits.map((events) => events.map((event) => event.hook)),
    [['session.registered', 'takeover.changed']],
    'one commit, its events in order',
  )
  assert.throws(() =>
    w.via.transaction.transaction(() => {
      w.via.sessions.setLiveness('s1', 'attached')
      store.set('holder', 'instance-2')
      w.via.transaction.transaction(() => w.via.takeover.set('s1', false, 'test'))
      throw new Error('the adapter fails')
    }),
  )
  assert.equal(w.commits.length, 1, 'the rolled-back transaction handed out nothing')
  assert.equal(w.via.sessions.get('s1')?.liveness, null)
  assert.equal(w.via.takeover.get('s1')?.enabled, true)
  assert.equal(store.get('holder'), 'instance-1')
  w.via.transaction.transaction(() => {
    w.via.sessions.setLiveness('s1', 'attached')
    assert.throws(() =>
      w.via.transaction.transaction(() => {
        w.via.takeover.set('s1', false, 'test')
        throw new Error('the inner one fails')
      }),
    )
  })
  assert.deepEqual(
    w.commits.at(-1)?.map((event) => event.hook),
    ['session.liveness'],
    'a savepoint that rolled back drops its own events only',
  )
})

test('a row read back that holds what the core never writes there throws, naming the table and the column', () => {
  const bad = (row: Row, read: (r: Read) => unknown) => {
    assert.throws(() => read({ table: 't', row }), BadColumn)
  }
  bad({ c: 1 }, (r) => text(r, 'c'))
  bad({ c: 1.5 }, (r) => integer(r, 'c'))
  bad({ c: 'x' }, (r) => oneOf(r, 'c', ['a', 'b']))
  bad({ c: 1 }, (r) => json(r, 'c', stringList))
  bad({ c: '[1]' }, (r) => json(r, 'c', stringList))
  bad({ c: '{}' }, (r) => json(r, 'c', stringList))
  bad({ c: 'not json' }, (r) => json(r, 'c', (value) => value))
  assert.throws(() => oneOf({ table: 'sessions', row: { c: 'x' } }, 'c', ['a']), {
    message: 'sessions.c holds x, not a',
  })
  assert.equal(orNull({ table: 't', row: { c: null } }, 'c', integer), null)
  assert.equal(orNull({ table: 't', row: { c: 7 } }, 'c', integer), 7)
  for (const value of ['"code"', '5', 'null', '["code"]'])
    assert.throws(() => json({ table: 't', row: { c: value } }, 'c', (v) => field(v, 'code')), {
      message: `t.c holds ${value}, not JSON it reads (not an object)`,
    })
  assert.equal(
    json({ table: 't', row: { c: '{"code":"x"}' } }, 'c', (v) => field(v, 'code')),
    'x',
  )
})

test('an inbound row whose reason, result or spawn is not one the core writes throws when read, naming the column', async (t) => {
  const w = await coreWorld(t)
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text) VALUES ('k', 'prompt', 'live', 'rejected', 1, 0, '')`,
    )
    .run()
  const readWith = (column: string, value: string) => {
    w.db
      .prepare(`UPDATE inbound SET reason = NULL, result = NULL, spawn = NULL, ${column} = ? WHERE key = 'k'`)
      .run(value)
    return () => w.core.inbound.get('k')
  }
  assert.throws(readWith('reason', '"not-taken-over"'), { name: 'BadColumn', message: /^inbound\.reason holds/ })
  assert.throws(readWith('reason', '{"code":"vetoed"}'), BadColumn)
  assert.deepEqual(readWith('reason', '{"code":"vetoed","text":"no"}')()?.reason, { code: 'vetoed', text: 'no' })
  assert.deepEqual(readWith('result', '{"outcome":"dropped","reason":"esc"}')()?.result, {
    outcome: 'dropped',
    reason: 'esc',
  })
  assert.throws(readWith('result', '{"outcome":"aborted"}'), { name: 'BadColumn', message: /aborted/ })
  assert.throws(readWith('result', '{"outcome":"stale"}'), { name: 'BadColumn', message: /stale/ })
  assert.throws(readWith('result', '{"outcome":"nonsense"}'), BadColumn)
  assert.deepEqual(readWith('reason', '{"code":"waiting","waitingFor":null}')()?.reason, {
    code: 'waiting',
    waitingFor: null,
  })
  for (const reason of [
    '{"code":"timed-out"}',
    '{"code":"timed-out","waitingFor":"bogus"}',
    '{"code":"nonsense","waitingFor":null}',
    '{"code":"intercept-failed","hook":"inbound.other","text":"t"}',
    '{"code":"intercept-failed","hook":"inbound.veto"}',
    '{"code":"nonsense","text":"t"}',
  ])
    assert.throws(readWith('reason', reason), BadColumn, reason)
  const spawn = { agent: 'a', cwd: '/w', progress: 'pending', name: null, startedAt: null, ticket: null }
  assert.deepEqual(readWith('spawn', JSON.stringify(spawn))()?.spawn, spawn)
  for (const bad of [{ agent: 5 }, { cwd: 5 }, { startedAt: 1.5 }])
    assert.throws(readWith('spawn', JSON.stringify({ ...spawn, ...bad })), BadColumn, JSON.stringify(bad))
})

test('telling the adapter about a session that is not registered tells nobody and logs nothing', async (t) => {
  const w = await coreWorld(t, { decide: () => ({ rule: 'free', state: 'sent' }) })
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, session_id, path, state, attempt, create_time, text)
       VALUES ('k', 'prompt', 'ghost', 'live', 'sent', 1, 0, '')`,
    )
    .run()
  assert.deepEqual(w.via.delivery.confirm('k~1', 'instance-1', false), { decision: 'void', again: 'k~2' })
  await settle()
  assert.deepEqual(w.asked, [])
  assert.deepEqual(w.logs, [])
})

test('sessions.rename calls the session otherwise, raising session.renamed on a change only; a registration does not take the name away', async (t) => {
  const w = await coreWorld(t)
  w.via.sessions.upsert(registration('s1'))
  w.commits.length = 0
  w.via.sessions.rename('s1', 'a')
  w.via.sessions.rename('s1', 'a')
  w.via.sessions.rename('nobody', 'b')
  assert.deepEqual(w.commits, [[{ hook: 'session.renamed', sessionId: 's1', name: 'a' }]])
  assert.equal(w.via.sessions.upsert({ ...registration('s1'), name: 'job' }).name, 'a')
})
