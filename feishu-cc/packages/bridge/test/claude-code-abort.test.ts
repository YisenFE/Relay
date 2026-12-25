// The `claude-code` plugin's aborts (M6 ticket 28; brief seam 1; protocol rules 1, 5, 6, 7 and 8; spec §7.5 "适配插件里的
// `abort`"): the bridge started through its one entry on the plugin's fixture (test/claude-code-world.ts), the core's
// `cancel` sent through the real `agent.adapter`, or the core's own `delivery.cancel`, the mod's registrations, polls,
// starts, results and events sent over the socket as the mod sends them, the fake clock moved; what came of it read
// from the answers, the core's messages and the log.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  type Command,
  type CommandResult,
  donePath,
  eventsPath,
  type PollRequest,
  pollPath,
  type SessionEvent,
  startPath,
} from '@feishu-cc/mod/protocol'
import { SILENT_MS } from '../src/plugins/claude-code/poll.ts'
import { type Registering, registrationOf, type World, world } from './claude-code-world.ts'
import { machine } from './fixtures/machine.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** A session busy with the turn t-1, on the prompt p-1, as a registration's snapshot says it. */
const BUSY: Registering = { activity: { status: 'busy' }, turn: { turnId: 't-1', promptId: 'p-1' } }

/** A use of the process as it happens: it takes the session (protocol rule 2). */
const USED: Registering = { useSeq: 1, fresh: true, observedAt: T }

/** How long an abort is listed after the cancel that queued it (spec §7.5 "适配插件里的 `abort`"). */
const LISTED_MS = 30_000

/** The core's `cancel` of the turn on `promptId` of `sessionId`, as the core sends it through `agent.adapter`. */
function cancel(w: World, promptId = 'p-1', sessionId = 's-1'): Promise<unknown> {
  return w.adapter('claude-code', { op: 'cancel', sessionId, promptId })
}

/**
 * The commands a poll of the holder `instanceId` on `s-1` is answered with, at once: it says the takeover is not what
 * the bridge holds. Fails unless the answer is the holder's.
 */
async function listed(w: World, instanceId = 'i-1', sessionId = 's-1'): Promise<readonly Command[]> {
  const takeover = !(w.via().takeover.get(sessionId)?.enabled ?? false)
  const request: PollRequest = { instanceId, role: 'holder', takeover, held: [], running: [] }
  const answer = (await w.call(pollPath(sessionId), request)) as { kind: string; commands: readonly Command[] }
  assert.equal(answer.kind, 'holder', JSON.stringify(answer))
  return answer.commands
}

/** The id of the one command `listed` gives, which must be an abort of `turnId`. */
async function abortListed(w: World, turnId = 't-1', instanceId = 'i-1', sessionId = 's-1'): Promise<string> {
  const commands = await listed(w, instanceId, sessionId)
  assert.equal(commands.length, 1, JSON.stringify(commands))
  const [command] = commands
  assert.ok(command?.kind === 'abort', JSON.stringify(command))
  assert.equal(command.turnId, turnId)
  return command.id
}

function start(w: World, instanceId: string, commandId: string): Promise<unknown> {
  return w.call(startPath('s-1', commandId), { instanceId })
}

function done(w: World, instanceId: string, commandId: string, result: CommandResult): Promise<unknown> {
  return w.call(donePath('s-1', commandId), { instanceId, result })
}

function send(w: World, instanceId: string, events: readonly SessionEvent[]): Promise<unknown> {
  return w.call(eventsPath('s-1'), { instanceId, events })
}

/** Takes `s-1` over and binds its topic. */
function takenOver(w: World): string {
  w.via().takeover.set('s-1', true, 'test')
  return w.bind('s-1')
}

/** The state of the message `key` and why it is there. */
function where(w: World, key: string): [string | undefined, unknown] {
  const row = w.via().inbound.get(key)
  return [row?.state, row?.reason]
}

/** That the core was handed no result: `delivery.report` logs each it does not take, and an abort's it would not. */
function noReportTaken(w: World): void {
  assert.deepEqual(w.lines('delivery.report-ignored'), [])
}

test('cancel answers true once it queued an abort of the turn running, which the holder’s poll lists with the turn’s id; a second cancel of the same turn queues none; another session’s, of a turn of the same id, is its own', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await w.register(registrationOf('i-2', 102, T, { ...BUSY, sessionId: 's-2' }))
  assert.equal(await cancel(w), true)
  const id = await abortListed(w)
  assert.match(id, /^abort:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  assert.equal(await cancel(w), true)
  assert.equal(await abortListed(w), id, 'the same one')
  assert.equal(await cancel(w, 'p-1', 's-2'), true)
  assert.notEqual(await abortListed(w, 't-1', 'i-2', 's-2'), id, 's-2’s own')
  assert.equal(await abortListed(w), id, 'not listed on s-1')
})

test('cancel answers { ended: true } when the turn named is not the session’s current one: none runs, or another does; nothing is queued', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  assert.deepEqual(await cancel(w), { ended: true }, 'no turn')
  await send(w, 'i-1', [{ kind: 'turn.start', seq: 1, turnId: 't-2', promptId: 'p-2' }])
  assert.deepEqual(await cancel(w), { ended: true }, 'another turn')
  assert.deepEqual(await listed(w), [])
})

test('cancel answers { failed } when the holder cannot be reached: none registered, the session handed over, the holder judged not answering', async (t) => {
  const w = world(t)
  await w.start()
  const failed = async (why: string): Promise<void> => {
    const answer = (await cancel(w)) as { failed?: unknown }
    assert.equal(typeof answer.failed, 'string', `${why}: ${JSON.stringify(answer)}`)
  }
  await failed('nobody registered')
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await w.register(registrationOf('i-2', 102, T - 1, BUSY))
  await w.leave('i-1')
  await failed('handed over')
  await w.register(registrationOf('i-2', 102, T - 1, BUSY))
  w.clock.advance(SILENT_MS - 1)
  assert.equal(await cancel(w), true, 'answering still')
  w.clock.advance(1)
  await failed('not answering')
  assert.equal((await listed(w, 'i-2')).length, 1, 'polls again: answering')
  w.clock.advance(SILENT_MS)
  await failed('not answering, its abort queued before')
})

test('an abort is listed before the core’s commands, while the session waits on the person too, and to nobody while the session is handed over', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await w.register(registrationOf('i-2', 102, T - 1, BUSY))
  const topic = takenOver(w)
  assert.equal(await cancel(w), true)
  await w.via().inbound.claim(w.message('om_1', topic))
  const commands = await listed(w)
  assert.deepEqual(
    commands.map((command) => command.kind),
    ['abort', 'submit'],
  )
  await send(w, 'i-1', [{ kind: 'activity', seq: 1, activity: { status: 'waiting', waitingFor: 'permission' } }])
  assert.deepEqual(
    (await listed(w)).map((command) => command.kind),
    ['abort', 'submit'],
    'waiting on the person: messages listed before stay, the abort is not held up',
  )
  await w.leave('i-1')
  const request: PollRequest = { instanceId: 'i-2', role: 'standby', takeover: true, held: [], running: [] }
  assert.deepEqual(await w.call(pollPath('s-1'), request), { kind: 'register' }, 'handed over: no commands')
})

test('an abort is listed for 30 s from the cancel that queued it, judged as it is listed', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  assert.equal(await cancel(w), true)
  w.clock.advance(LISTED_MS - 1)
  await abortListed(w)
  w.clock.advance(1)
  assert.deepEqual(await listed(w), [])
})

test('an abort nobody picked up in its 30 s gives way to a second press in the same turn, which is listed anew; one confirmed does not', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  assert.equal(await cancel(w), true)
  const first = await abortListed(w)
  w.clock.advance(LISTED_MS)
  assert.deepEqual(await listed(w), [])
  assert.equal(await cancel(w), true)
  const second = await abortListed(w)
  assert.notEqual(second, first)
  assert.deepEqual(await w.call(startPath('s-1', second), { instanceId: 'i-1' }), { decision: 'execute' })
  w.clock.advance(LISTED_MS)
  assert.deepEqual(await listed(w), [], 'polls again: answering')
  assert.equal(await cancel(w), true)
  assert.deepEqual(await listed(w), [], 'the one confirmed is still under way')
})

test('start: the holder’s newest instance is answered execute once, and void after; the abort is listed no more', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await cancel(w)
  const id = await abortListed(w)
  assert.deepEqual(await start(w, 'i-1', id), { decision: 'execute' })
  assert.deepEqual(await listed(w), [], 'confirmed')
  assert.deepEqual(await start(w, 'i-1', id), { decision: 'void' })
  assert.deepEqual(await start(w, 'i-1', 'abort:unknown'), { decision: 'void' }, 'one the adapter does not know')
  await send(w, 'i-1', [{ kind: 'turn.start', seq: 1, turnId: 't-2', promptId: 'p-2' }])
  await cancel(w, 'p-2')
  const next = await abortListed(w, 't-2')
  machine.gone.add(101)
  assert.deepEqual(await start(w, 'i-1', next), { decision: 'void' }, 'its process ended')
})

test('start: anyone but the holder’s newest instance is answered void, with no again, and the abort is dropped, not queued again', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await w.register(registrationOf('i-2', 102, T - 1, BUSY))
  await cancel(w)
  const id = await abortListed(w)
  assert.deepEqual(await start(w, 'i-2', id), { decision: 'void' }, 'a standby')
  assert.deepEqual(await listed(w), [])
  assert.deepEqual(await start(w, 'i-1', id), { decision: 'void' })
  await cancel(w)
  const next = await abortListed(w)
  assert.notEqual(next, id)
  await w.register(registrationOf('i-1b', 101, T, { ...BUSY, loadSeq: 2 }))
  assert.deepEqual(await start(w, 'i-1', next), { decision: 'void' }, 'an older instance of the holder')
  assert.deepEqual(await listed(w, 'i-1b'), [], 'not listed to the newer one')
})

test('another member becoming the holder drops the abort: not listed to it, and its start is void', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await w.register(registrationOf('i-2', 102, T - 1, BUSY))
  await cancel(w)
  const id = await abortListed(w)
  await w.register(registrationOf('i-2', 102, T + 1, { ...BUSY, ...USED }))
  assert.deepEqual(await listed(w, 'i-2'), [])
  assert.deepEqual(await start(w, 'i-2', id), { decision: 'void' })
})

test('the turn running changing drops the abort: turn.complete, turn.start, a registration’s snapshot naming another', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await cancel(w)
  const first = await abortListed(w)
  await send(w, 'i-1', [{ kind: 'turn.complete', seq: 1, turnId: 't-1', reason: 'end_turn' }])
  assert.deepEqual(await listed(w), [], 'turn.complete')
  assert.deepEqual(await start(w, 'i-1', first), { decision: 'void' })
  await send(w, 'i-1', [{ kind: 'turn.start', seq: 2, turnId: 't-2', promptId: 'p-2' }])
  assert.equal(await cancel(w, 'p-2'), true)
  await abortListed(w, 't-2')
  await send(w, 'i-1', [{ kind: 'turn.start', seq: 3, turnId: 't-3', promptId: 'p-3' }])
  assert.deepEqual(await listed(w), [], 'turn.start')
  assert.equal(await cancel(w, 'p-3'), true)
  await abortListed(w, 't-3')
  await w.register(registrationOf('i-1', 101, T, { ...BUSY, seq: 4 }))
  assert.deepEqual(await listed(w), [], 'the snapshot')
})

test('a done of an abort, aborted or stale, is acknowledged and drops it, so a cancel of the same turn queues another; stale is logged, aborted not; the core takes neither', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await cancel(w)
  const first = await abortListed(w)
  await start(w, 'i-1', first)
  assert.deepEqual(await done(w, 'i-1', first, { outcome: 'aborted' }), {})
  assert.deepEqual(w.lines('claude-code.abort-stale'), [])
  await cancel(w)
  const second = await abortListed(w)
  assert.notEqual(second, first)
  await start(w, 'i-1', second)
  assert.deepEqual(await done(w, 'i-1', second, { outcome: 'stale' }), {})
  assert.deepEqual(
    w.lines('claude-code.abort-stale').map((line) => line['detail']),
    [{ commandId: second, turnId: 't-1' }],
  )
  assert.deepEqual(await done(w, 'i-1', 'abort:unknown', { outcome: 'stale' }), {}, 'one it does not know')
  assert.deepEqual(await done(w, 'i-1', 'abort:other', { outcome: 'failed', error: 'x' }), {}, 'neither: not logged')
  assert.deepEqual(
    w.lines('claude-code.abort-stale').map((line) => line['detail']),
    [
      { commandId: second, turnId: 't-1' },
      { commandId: 'abort:unknown', turnId: null },
    ],
  )
  noReportTaken(w)
})

test('reconciling: an abort the holder confirmed stays while its registration lists it unfinished, and goes when it does not, or lists it finished; one not confirmed, or another instance’s registration, changes nothing', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await cancel(w)
  const first = await abortListed(w)
  await w.register(registrationOf('i-1', 101, T, BUSY))
  assert.equal(await abortListed(w), first, 'not confirmed: still listed')
  await start(w, 'i-1', first)
  await w.register(registrationOf('i-1', 101, T, { ...BUSY, unfinished: [{ phase: 'running', id: first }] }))
  await w.register(registrationOf('i-2', 102, T - 1, BUSY))
  await cancel(w)
  assert.deepEqual(await listed(w), [], 'still running: no other queued')
  await w.register(registrationOf('i-1', 101, T, BUSY))
  await cancel(w)
  const second = await abortListed(w)
  assert.notEqual(second, first, 'not listed: dropped, not queued again')
  await start(w, 'i-1', second)
  const finished: Registering = { unfinished: [{ phase: 'finished', id: second, result: { outcome: 'stale' } }] }
  await w.register(registrationOf('i-1', 101, T, { ...BUSY, ...finished }))
  assert.deepEqual(
    w.lines('claude-code.abort-stale').map((line) => line['detail']),
    [{ commandId: second, turnId: 't-1' }],
  )
  await cancel(w)
  const third = await abortListed(w)
  await start(w, 'i-1', third)
  await w.register(
    registrationOf('i-1b', 101, T, { ...BUSY, loadSeq: 2, unfinished: [{ phase: 'running', id: third }] }),
  )
  const late: Registering = {
    unfinished: [
      { phase: 'finished', id: third, result: { outcome: 'stale' } },
      { phase: 'finished', id: 'om_9~1', result: { outcome: 'stale' } },
    ],
  }
  assert.deepEqual(await w.register(registrationOf('i-1', 101, T, { ...BUSY, ...late })), { kind: 'replaced' })
  assert.deepEqual(
    w.lines('claude-code.abort-stale').map((line) => line['detail']),
    [
      { commandId: second, turnId: 't-1' },
      { commandId: third, turnId: null },
    ],
    'a replaced instance’s results are taken: aborts’ alone',
  )
  noReportTaken(w)
})

test('through the core: delivery.cancel is sent, the messages queued are rejected as interrupted, and the turn’s aborted end takes back nothing more', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, BUSY))
  const topic = takenOver(w)
  await w.via().inbound.claim(w.message('om_1', topic))
  assert.deepEqual(await w.via().delivery.cancel('s-1', 'p-1'), { outcome: 'sent' })
  assert.deepEqual(where(w, 'om_1'), ['rejected', { code: 'interrupted' }])
  await w.via().inbound.claim(w.message('om_2', topic))
  const commands = await listed(w)
  assert.deepEqual(
    commands.map((command) => command.kind),
    ['abort', 'submit'],
  )
  const id = String(commands[0]?.id)
  assert.deepEqual(await start(w, 'i-1', id), { decision: 'execute' })
  await send(w, 'i-1', [{ kind: 'turn.complete', seq: 1, turnId: 't-1', reason: 'aborted' }])
  assert.deepEqual(await done(w, 'i-1', id, { outcome: 'aborted' }), {})
  assert.deepEqual(where(w, 'om_2'), ['sent', null])
  noReportTaken(w)
})
