// A process moving between sessions, as the `claude-code` plugin tells the core (M6 ticket 33; brief seam 1; protocol
// rules 10 and 16; spec §4.4 "屏障落定", §4.3 "M6 的改动" `sessions.moved`, §7.2 "形状", §9.7 step 2): the registration
// that finds its process on session A and registering B calls `sessions.moved` with every instance the process used on
// A, after B's registration and liveness and before what a replaced instance confirmed is lost. The bridge started
// through its one entry on the plugin's fixture (test/claude-code-world.ts), a `/clear` from Feishu claimed through the
// core's entry and classified by the plugin, the mod's starts, dones and registrations sent over the socket; what came
// of them read from the core, the `session.moved` the core raised, and the plugin's store. The core's own landing is
// test/core-landing.test.ts's.

import assert from 'node:assert/strict'
import { type TestContext, test } from 'node:test'
import { type CommandResult, donePath, startPath } from '@feishu-cc/mod/protocol'
import { MEMBERS_KEY } from '../src/plugins/claude-code/generation.ts'
import type { MembersStore } from '../src/plugins/claude-code/members.ts'
import { type Registering, registrationOf, type World, world } from './claude-code-world.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** The process the session's holder runs in. */
const PID = 101

/** A registration of `instanceId` in the holder's process, on `sessionId`, as load `loadSeq` of the mod. */
function load(instanceId: string, sessionId: string, loadSeq: number, rest: Registering = {}) {
  return registrationOf(instanceId, PID, T, { sessionId, loadSeq, ...rest })
}

/** Where the message `key` stands: its state, its session, and what it waits for. */
function where(w: World, key: string): [string | undefined, string | null | undefined, string | null | undefined] {
  const record = w.via().inbound.get(key)
  return [record?.state, record?.sessionId, record?.waitingFor]
}

/** The instance's start of the command on `s-1`: the decision. */
function start(w: World, instanceId: string, commandId: string): Promise<unknown> {
  return w.call(startPath('s-1', commandId), { instanceId })
}

/** The instance's result of the command on `s-1`. */
function done(w: World, instanceId: string, commandId: string, result: CommandResult): Promise<unknown> {
  return w.call(donePath('s-1', commandId), { instanceId, result })
}

/** The session the topic is bound to, and each session's takeover as [enabled, source]. */
function followed(w: World, topic: string): [string | undefined, Record<string, [boolean, string]>] {
  const { bindings, takeover } = w.via()
  const takeovers = Object.fromEntries(
    takeover.list().map((each): [string, [boolean, string]] => [each.sessionId, [each.enabled, each.source]]),
  )
  return [bindings.byThread(topic)?.sessionId, takeovers]
}

/** The instances of each member of each session the plugin's store keeps, by session. */
function storedInstances(w: World): Record<string, (readonly string[])[]> {
  const kept = w.stored().get(MEMBERS_KEY) as MembersStore
  return Object.fromEntries(
    kept.places.map((place) => [place.sessionId, place.members.map((member) => member.instances)]),
  )
}

/**
 * `s-1` registered by `i-1` in the holder's process, taken over with its topic bound; a `/clear` from Feishu (`om_1`,
 * the barrier) confirmed by `i-1`, and `om_2` claimed behind it, waiting for the move. Returns the topic.
 */
async function clearing(t: TestContext): Promise<{ w: World; topic: string }> {
  const w = world(t)
  await w.start()
  await w.register(load('i-1', 's-1', 1))
  w.via().takeover.set('s-1', true, 'test')
  const topic = w.bind('s-1')
  assert.deepEqual(await w.via().inbound.claim({ ...w.message('om_1', topic), text: '/clear' }), {
    outcome: 'first',
    state: 'sent',
  })
  assert.equal(w.moveOf('om_1'), 'pending')
  assert.deepEqual(await w.via().inbound.claim(w.message('om_2', topic)), { outcome: 'first', state: 'queued' })
  assert.deepEqual(await start(w, 'i-1', 'om_1~1'), { decision: 'execute' })
  return { w, topic }
}

/** What landing on `s-2` leaves: om_2 sent there, the topic and the takeover moved, one session.moved, followed. */
function assertLanded(w: World, topic: string): void {
  assert.deepEqual(where(w, 'om_2'), ['sent', 's-2', null])
  assert.deepEqual(followed(w, topic), [
    's-2',
    {
      's-1': [false, 'move'],
      's-2': [true, 'move'],
    },
  ])
  assert.equal(w.moveOf('om_1'), 'landed')
  assert.deepEqual(w.moved(), [{ from: 's-1', to: 's-2', followed: true }])
}

test('a /clear from Feishu run through: the barrier reported ran and the same process registering another session lands it there: what waited behind, the topic and the takeover move', async (t) => {
  const { w, topic } = await clearing(t)
  assert.deepEqual(await done(w, 'i-1', 'om_1~1', { outcome: 'ran' }), {})
  assert.deepEqual(where(w, 'om_2'), ['queued', 's-1', 'landing'])
  await w.register(load('i-1', 's-2', 1))
  assertLanded(w, topic)
  assert.equal(w.via().inbound.get('om_1')?.state, 'delivered')
})

test('the mod reloaded in the process on A and registered A again, then B: both instances are told, so the barrier the first confirmed lands; A’s member and its instances go', async (t) => {
  const { w, topic } = await clearing(t)
  assert.deepEqual(await done(w, 'i-1', 'om_1~1', { outcome: 'ran' }), {})
  await w.register(load('i-2', 's-1', 2))
  assert.deepEqual(storedInstances(w), { 's-1': [['i-1', 'i-2']] })
  await w.register(load('i-2', 's-2', 2))
  assertLanded(w, topic)
  assert.deepEqual(storedInstances(w), { 's-2': [['i-2']] })
})

test('the mod reloaded after the /clear ran and before its done, the new instance registering B: moved before the old instance is lost, so it lands; then the barrier is unknown, still landed', async (t) => {
  const { w, topic } = await clearing(t)
  assert.equal(w.via().inbound.get('om_1')?.state, 'submitting')
  await w.register(load('i-2', 's-2', 2))
  assertLanded(w, topic)
  assert.equal(w.via().inbound.get('om_1')?.state, 'unknown', 'what the replaced instance confirmed is lost after')
})

test('a move typed in the terminal (no barrier): only session.moved, not followed; the topic and the takeover stay', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(load('i-1', 's-1', 1))
  await w.register(load('i-1', 's-1', 1))
  assert.deepEqual(w.moved(), [], 'registering the same session again is no move')
  w.via().takeover.set('s-1', true, 'test')
  const topic = w.bind('s-1')
  await w.register(load('i-1', 's-2', 1))
  assert.deepEqual(w.moved(), [{ from: 's-1', to: 's-2', followed: false }])
  assert.deepEqual(followed(w, topic), ['s-1', { 's-1': [true, 'test'] }])
})

test('another process registering the session moves nothing: no session.moved, and what waits behind the barrier waits on', async (t) => {
  const { w } = await clearing(t)
  await w.register(registrationOf('i-9', 109, T, { sessionId: 's-2' }))
  assert.deepEqual(w.moved(), [])
  assert.deepEqual(where(w, 'om_2'), ['queued', 's-1', 'move'])
  assert.equal(w.moveOf('om_1'), 'pending')
})

test('the instances a member used are in the store: after a restart the process’s move still names the first, and the barrier it confirmed lands', async (t) => {
  const { w, topic } = await clearing(t)
  assert.deepEqual(await done(w, 'i-1', 'om_1~1', { outcome: 'ran' }), {})
  await w.register(load('i-2', 's-1', 2))
  await w.restart()
  assert.deepEqual(storedInstances(w), { 's-1': [['i-1', 'i-2']] })
  await w.register(load('i-2', 's-2', 2))
  assertLanded(w, topic)
})
