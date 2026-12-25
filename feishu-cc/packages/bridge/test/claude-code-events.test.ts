// The `claude-code` plugin's events (M6 ticket 27; brief seam 1; protocol rules 1, 2 and 3; spec §7.2 "事件翻成核心动作",
// §6.1 "M6 交出的那一层"): the bridge started through its one entry on the plugin's fixture (test/claude-code-world.ts)
// and the `heard` fixture beside it (test/fixtures/session-heard.ts), the mod's registrations and events sent over the
// socket, and what came of them read from the answers, from what the core raised and from the core's sessions.

import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { type TestContext, test } from 'node:test'
import { eventsPath, type SessionEvent } from '@feishu-cc/mod/protocol'
import { Events } from '../src/plugins/claude-code/events.ts'
import type { Generation } from '../src/plugins/claude-code/generation.ts'
import type { Members } from '../src/plugins/claude-code/members.ts'
import { registrationOf, ROOT, type World, world } from './claude-code-world.ts'
import { sessionHeard } from './fixtures/session-heard.ts'
import { transcripts } from './fixtures/transcript-files.ts'

/** The plugin root of the `heard` fixture. */
const HEARD = fileURLToPath(new URL('fixtures/claude-code-heard-plugins/', import.meta.url))

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** A bridge on the `claude-code` fixture with `heard` beside it, what `heard` heard cleared. */
function heardWorld(t: TestContext): World {
  sessionHeard.reset()
  return world(t, {}, [ROOT, HEARD])
}

/** The events of `instanceId` on `sessionId`, as the mod sends them: the answer. */
function send(w: World, instanceId: string, events: readonly SessionEvent[], sessionId = 's-1'): Promise<unknown> {
  return w.call(eventsPath(sessionId), { instanceId, events })
}

/** What the core raised of `s-1`'s state, in order: its activity, what it waits for, its turn's promptId. */
function states(): unknown[] {
  return sessionHeard.states
    .filter(({ sessionId }) => sessionId === 's-1')
    .map(({ state }) => [state.state, state.waitingFor, state.promptId])
}

/** The turns of `s-1` the core said ended, in order: the promptId, whether interrupted, and the reason. */
function turns(): unknown[] {
  return sessionHeard.turns
    .filter(({ sessionId }) => sessionId === 's-1')
    .map(({ turn }) => [turn.promptId, turn.ended.interrupted, turn.ended.reason])
}

/** `s-1` as the core holds it: its activity, what it waits for, its turn's promptId. */
function stateOf(w: World): unknown[] {
  const session = w.via().sessions.get('s-1')
  return [session?.state, session?.waitingFor, session?.promptId]
}

test('a registration taken as the holder’s gives the session its state from its snapshot, in one setState: the activity, what it waits for, the turn’s promptId; a standby’s sets nothing', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(
    registrationOf('i-1', 101, T, {
      activity: { status: 'waiting', waitingFor: 'permission' },
      turn: { turnId: 't-1', promptId: 'p-1' },
      seq: 3,
    }),
  )
  assert.deepEqual(states(), [['waiting', 'permission', 'p-1']])
  await w.register(registrationOf('i-2', 102, T - 1, { activity: { status: 'busy' } }))
  assert.deepEqual(states(), [['waiting', 'permission', 'p-1']], 'a standby')
  assert.deepEqual(stateOf(w), ['waiting', 'permission', 'p-1'])
  await w.register(registrationOf('i-3', 103, T - 2, { sessionId: 's-2', activity: { status: 'waiting' } }))
  assert.deepEqual(
    [
      w.via().sessions.get('s-2')?.state,
      w.via().sessions.get('s-2')?.waitingFor,
      w.via().sessions.get('s-2')?.promptId,
    ],
    ['waiting', null, null],
    'waiting on nothing named, with no turn',
  )
})

test('the holder’s events, one row of the table each: activity, turn.start, turn.complete of the turn running (interrupted only when aborted) and of another, session.end', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  assert.deepEqual(states(), [['idle', null, null]], 'its snapshot')
  sessionHeard.states.length = 0
  assert.deepEqual(
    await send(w, 'i-1', [
      { kind: 'activity', seq: 1, activity: { status: 'busy' } },
      { kind: 'turn.start', seq: 2, turnId: 't-1', promptId: 'p-1' },
    ]),
    {},
  )
  await send(w, 'i-1', [{ kind: 'activity', seq: 3, activity: { status: 'waiting', waitingFor: 'question' } }])
  assert.deepEqual(states(), [
    ['busy', null, null],
    ['busy', null, 'p-1'],
    ['waiting', 'question', 'p-1'],
  ])
  await send(w, 'i-1', [{ kind: 'turn.complete', seq: 4, turnId: 't-0', reason: 'answer' }])
  assert.deepEqual(turns(), [], 'not the turn running')
  await send(w, 'i-1', [
    { kind: 'activity', seq: 5, activity: { status: 'busy' } },
    { kind: 'turn.complete', seq: 6, turnId: 't-1', reason: 'answer' },
    { kind: 'activity', seq: 7, activity: { status: 'idle' } },
  ])
  assert.deepEqual(turns(), [['p-1', false, 'answer']])
  assert.deepEqual(stateOf(w), ['idle', null, null], 'the turn ended: none runs')
  await send(w, 'i-1', [
    { kind: 'turn.start', seq: 8, turnId: 't-2' },
    { kind: 'turn.complete', seq: 9, turnId: 't-2', reason: 'aborted' },
    { kind: 'turn.start', seq: 10, turnId: 't-3', promptId: 'p-3' },
    { kind: 'turn.complete', seq: 11, turnId: 't-3', reason: 'error' },
    { kind: 'turn.complete', seq: 12, turnId: 't-3', reason: 'answer' },
  ])
  assert.deepEqual(turns(), [
    ['p-1', false, 'answer'],
    [null, true, 'aborted'],
    ['p-3', false, 'error'],
  ])
  const before = states().length
  assert.deepEqual(await send(w, 'i-1', [{ kind: 'session.end', seq: 13, reason: 'other' }]), {})
  assert.equal(states().length, before, 'session.end: nothing')
  assert.deepEqual(stateOf(w), ['idle', null, 'p-3'])
})

test('what the session waits for is passed on as the mod says it, an empty text as much: only an activity that names nothing waits on null', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, { activity: { status: 'waiting', waitingFor: '' } }))
  await send(w, 'i-1', [{ kind: 'activity', seq: 1, activity: { status: 'waiting' } }])
  assert.deepEqual(states(), [
    ['waiting', '', null],
    ['waiting', null, null],
  ])
})

test('a turn ending aborted that the bridge did not abort itself (Esc in the terminal) withdraws what is queued on the session; one ending otherwise does not', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(
    registrationOf('i-1', 101, T, { activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } }),
  )
  w.via().takeover.set('s-1', true, 'test')
  const topic = w.bind('s-1')
  await w.via().inbound.claim(w.message('om_1', topic))
  await send(w, 'i-1', [{ kind: 'turn.complete', seq: 1, turnId: 't-1', reason: 'answer' }])
  assert.equal(w.via().inbound.get('om_1')?.state, 'sent')
  await send(w, 'i-1', [
    { kind: 'turn.start', seq: 2, turnId: 't-2', promptId: 'p-2' },
    { kind: 'turn.complete', seq: 3, turnId: 't-2', reason: 'aborted' },
  ])
  assert.deepEqual(
    [w.via().inbound.get('om_1')?.state, w.via().inbound.get('om_1')?.reason?.code],
    ['rejected', 'interrupted'],
  )
})

test('events sent again change nothing: those at or below the highest seq taken from the instance, or its registration’s, are dropped, and a turn.start repeating the snapshot raises nothing', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(
    registrationOf('i-1', 101, T, { activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' }, seq: 5 }),
  )
  await send(w, 'i-1', [
    { kind: 'turn.complete', seq: 4, turnId: 't-1', reason: 'answer' },
    { kind: 'turn.complete', seq: 5, turnId: 't-1', reason: 'answer' },
    { kind: 'turn.start', seq: 6, turnId: 't-1', promptId: 'p-1' },
  ])
  assert.deepEqual([turns(), states()], [[], [['busy', null, 'p-1']]], 'at or below the registration’s seq')
  const sent: SessionEvent[] = [
    { kind: 'activity', seq: 7, activity: { status: 'waiting', waitingFor: 'dialog open' } },
    { kind: 'turn.complete', seq: 8, turnId: 't-1', reason: 'answer' },
  ]
  await send(w, 'i-1', sent)
  await send(w, 'i-1', sent)
  assert.deepEqual(turns(), [['p-1', false, 'answer']])
  assert.deepEqual(states(), [
    ['busy', null, 'p-1'],
    ['waiting', 'dialog open', 'p-1'],
  ])
  await w.register(
    registrationOf('i-1', 101, T, { activity: { status: 'waiting', waitingFor: 'dialog open' }, seq: 2 }),
  )
  await send(w, 'i-1', [{ kind: 'activity', seq: 8, activity: { status: 'idle' } }])
  assert.deepEqual(stateOf(w), ['waiting', 'dialog open', null], 'a registration with a lower seq lowers nothing')
  await send(w, 'i-1', [{ kind: 'activity', seq: 9, activity: { status: 'idle' } }])
  assert.deepEqual(stateOf(w), ['idle', null, null])
})

test('events from a standby, from an older load of the holder’s process, and while the session is handed over are taken and not applied; once the member chosen registers, its own are', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T - 1))
  await w.register(registrationOf('i-1b', 101, T, { loadSeq: 2 }))
  sessionHeard.states.length = 0
  const busy: SessionEvent[] = [{ kind: 'activity', seq: 1, activity: { status: 'busy' } }]
  assert.deepEqual(await send(w, 'i-2', busy), {}, 'a standby')
  assert.deepEqual(await send(w, 'i-1', busy), {}, 'an older load')
  await w.leave('i-1b')
  assert.deepEqual(await send(w, 'i-1b', busy), {}, 'the holder that left, late: the session is handed over')
  assert.deepEqual(await send(w, 'i-2', busy), {}, 'the member chosen, not registered')
  assert.deepEqual(states(), [])
  await w.register(registrationOf('i-2', 102, T - 1, { activity: { status: 'waiting' }, seq: 1 }))
  assert.deepEqual(states(), [['waiting', null, null]], 'its snapshot')
  await send(w, 'i-2', [{ kind: 'activity', seq: 2, activity: { status: 'busy' } }])
  assert.deepEqual(stateOf(w), ['busy', null, null])
})

test('after a restart the stored holder’s events wait for its registration: none applied before, its snapshot and its events after', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, { turn: { turnId: 't-1', promptId: 'p-1' } }))
  await w.restart()
  sessionHeard.states.length = 0
  await send(w, 'i-1', [{ kind: 'turn.complete', seq: 1, turnId: 't-1', reason: 'answer' }])
  assert.deepEqual([turns(), states()], [[], []])
  await w.register(
    registrationOf('i-1', 101, T, { activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' }, seq: 1 }),
  )
  await send(w, 'i-1', [{ kind: 'turn.complete', seq: 2, turnId: 't-1', reason: 'answer' }])
  assert.deepEqual(turns(), [['p-1', false, 'answer']])
})

test('used: adopted for the holder, from any load of its process, answered with the adopted use and time; sent again it only raises the time; from a standby or while handed over, not adopted and answered with nothing', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T - 1))
  assert.deepEqual(await send(w, 'i-1', [{ kind: 'used', seq: 1, usedAt: T + 50, useSeq: 1 }]), {
    used: { useSeq: 1, usedAt: T + 50 },
  })
  assert.deepEqual(await send(w, 'i-1', [{ kind: 'used', seq: 1, usedAt: T + 40, useSeq: 1 }]), {
    used: { useSeq: 1, usedAt: T + 50 },
  })
  assert.deepEqual(await send(w, 'i-2', [{ kind: 'used', seq: 1, usedAt: T + 90, useSeq: 1 }]), {}, 'a standby')
  await w.register(registrationOf('i-1b', 101, T + 50, { loadSeq: 2, useSeq: 1 }))
  assert.deepEqual(await send(w, 'i-1', [{ kind: 'used', seq: 2, usedAt: T + 60, useSeq: 2 }]), {
    used: { useSeq: 2, usedAt: T + 60 },
  })
  await w.leave('i-1b')
  assert.deepEqual(await send(w, 'i-1b', [{ kind: 'used', seq: 3, usedAt: T + 70, useSeq: 3 }]), {}, 'handed over')
})

test('text: of the turn running, a message_chunk not committed, with the turn’s promptId and an empty uuid; of another turn, of a turn with no promptId, or with no turn known, dropped', async (t) => {
  const w = heardWorld(t)
  await w.start()
  await w.register(
    registrationOf('i-1', 101, T, { activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } }),
  )
  await send(w, 'i-1', [
    { kind: 'text', seq: 1, turnId: 't-1', text: 'Hel' },
    { kind: 'text', seq: 2, turnId: 't-0', text: 'other' },
    { kind: 'text', seq: 3, turnId: 't-1', text: 'lo' },
    { kind: 'turn.start', seq: 4, turnId: 't-2' },
    { kind: 'text', seq: 5, turnId: 't-2', text: 'no prompt' },
  ])
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2', activity: { status: 'busy' } }))
  await send(w, 'i-2', [{ kind: 'text', seq: 1, turnId: 't-9', text: 'no turn known' }], 's-2')
  const chunk = (text: string): unknown => ({
    sessionId: 's-1',
    update: {
      kind: 'message_chunk',
      uuid: '',
      promptId: 'p-1',
      committed: false,
      content: { role: 'assistant', text, turnId: 't-1' },
    },
  })
  assert.deepEqual(transcripts.updates, [chunk('Hel'), chunk('lo')])
})

test('an instance gone leaves nothing behind: the turn its registration gave its session, and the highest seq taken from it', () => {
  const core = { setState: () => undefined, update: () => undefined }
  const generation = { parts: { ctx: { use: () => core } } } as unknown as Generation
  const members = { holderOf: () => 'i-1', used: () => undefined } as unknown as Members
  const events = new Events(generation)
  const turn = { turnId: 't-1', promptId: 'p-1' }
  events.registered({ ...registrationOf('i-1', 101, T), seq: 5, turn }, true)
  assert.deepEqual(events.running('s-1'), { turnId: 't-1', promptId: 'p-1' })
  events.gone('i-1')
  assert.equal(events.running('s-1'), undefined, 'its session’s turn')
  events.registered({ ...registrationOf('i-1', 101, T), seq: 1 }, true)
  events.take(members, 's-1', 'i-1', [{ kind: 'turn.start', seq: 3, turnId: 't-2', promptId: 'p-2' }])
  assert.deepEqual(events.running('s-1'), { turnId: 't-2', promptId: 'p-2' }, 'seq 3 is above what is taken now')
})
