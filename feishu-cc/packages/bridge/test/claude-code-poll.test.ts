// The `claude-code` plugin's long poll and whether the holder answers (M6 ticket 26; brief seam 1; spec §7.2 "长轮询和放手",
// "持有者没有响应", §4.4 "M6 加的行" the first three points): the bridge started through its one entry on the plugin's
// fixture (test/claude-code-world.ts), polls sent over the socket as the mod sends them and held there, the core moved
// as Feishu and the other plugins would, the fake clock moved; what came of it read from the answers and the core.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BACKOFF_CAP_MS, POLL_HOLD_MS, type PollRequest, pollPath } from '@feishu-cc/mod/protocol'
import type { Generation } from '../src/plugins/claude-code/generation.ts'
import { Members } from '../src/plugins/claude-code/members.ts'
import { UNREADABLE } from '../src/plugins/claude-code/process-start.ts'
import { Polls, SILENT_MS } from '../src/plugins/claude-code/poll.ts'
import { registrationOf, type World, world } from './claude-code-world.ts'
import { machine } from './fixtures/machine.ts'
import { FakeClock, until } from './helpers.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** The first check, after the core took the generation as current: the mod's longest backoff, and a second. */
const FIRST = 6000

/** The check after it. */
const EVERY = 2000

/** A poll of `instanceId`, as the holder, taken over, holding nothing, unless `rest` says otherwise. */
function pollOf(instanceId: string, rest: Partial<PollRequest> = {}): PollRequest {
  return { instanceId, role: 'holder', takeover: true, held: [], running: [], ...rest }
}

/** Sends the poll on `sessionId`: its answer, once there is one. */
function poll(w: World, request: PollRequest, sessionId = 's-1'): Promise<unknown> {
  return w.call(pollPath(sessionId), request)
}

/** Waits until the bridge holds `count` polls. */
async function holding(w: World, count: number): Promise<void> {
  await until(() => w.clock.pending(POLL_HOLD_MS) === count)
}

/** Takes `sessionId` over, binds its topic and claims the message `key` there; its first attempt's id. */
async function sent(w: World, key: string, sessionId = 's-1'): Promise<string> {
  w.via().takeover.set(sessionId, true, 'test')
  const claim = await w.via().inbound.claim(w.message(key, w.bind(sessionId)))
  assert.deepEqual(claim, { outcome: 'first', state: 'sent' })
  return `${key}~1`
}

/** The session's holding, as the core holds it. */
function holdingOf(w: World, sessionId = 's-1'): string | null | undefined {
  return w.via().sessions.get(sessionId)?.holding
}

/** A use of the process as it happens: it takes the session (protocol rule 2). */
const USED = { useSeq: 1, fresh: true, observedAt: T }

test('a held poll is looked at again when the core says the commands the session may list changed: a message sent there answers the holder at once', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  w.via().takeover.set('s-1', true, 'test')
  const answer = poll(w, pollOf('i-1'))
  await holding(w, 1)
  assert.equal(await w.adapter('claude-code', { op: 'listableChanged', sessionId: 's-1' }), true)
  assert.equal(w.clock.pending(POLL_HOLD_MS), 1, 'nothing new: still held')
  await w.via().inbound.claim(w.message('om_1', w.bind('s-1')))
  assert.deepEqual(await answer, {
    kind: 'holder',
    takeover: true,
    commands: [{ kind: 'submit', id: 'om_1~1', text: 'om_1' }],
  })
})

test('a held poll is looked at again when the session’s takeover changed: the holder is answered the takeover the bridge holds now', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const answer = poll(w, pollOf('i-1', { takeover: false }))
  await holding(w, 1)
  w.via().takeover.set('s-1', true, 'test')
  assert.deepEqual(await answer, { kind: 'holder', takeover: true, commands: [] })
})

test('held polls are looked at again when a transaction changed the members: a registration taking the session, a leave, the check dropping a process that ended', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T - 1))
  await w.register(registrationOf('i-3', 103, T - 2))
  const first = poll(w, pollOf('i-1', { takeover: false }))
  const second = poll(w, pollOf('i-2', { role: 'standby', takeover: false }))
  await holding(w, 2)
  await w.register(registrationOf('i-2', 102, T + 1, USED))
  assert.deepEqual(await first, { kind: 'standby', holderPid: 102, takeover: false }, 'no longer the holder')
  assert.deepEqual(await second, { kind: 'holder', takeover: false, commands: [] }, 'the holder now')
  const third = poll(w, pollOf('i-3', { role: 'standby', takeover: false }))
  await holding(w, 1)
  await w.leave('i-1')
  assert.equal(w.clock.pending(POLL_HOLD_MS), 1, 'a member that was not the holder left: nothing to say')
  await w.leave('i-2')
  assert.deepEqual(await third, { kind: 'register' }, 'the member chosen once the holder left')
  await w.register(registrationOf('i-4', 104, T - 1, { sessionId: 's-2' }))
  await w.register(registrationOf('i-5', 105, T, { sessionId: 's-2' }))
  const fourth = poll(w, pollOf('i-4', { role: 'standby', takeover: false }), 's-2')
  await holding(w, 1)
  w.clock.advance(FIRST)
  machine.gone.add(105)
  w.clock.advance(EVERY - 1)
  assert.equal(w.clock.pending(POLL_HOLD_MS), 1, 'not checked yet')
  w.clock.advance(1)
  assert.deepEqual(await fourth, { kind: 'register' }, 'the holder’s process ended: chosen')
})

test('answered at once: the member chosen and not registered, an instance the bridge does not know on the session, and one replaced, are not held', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T - 1))
  await w.leave('i-1')
  assert.deepEqual(await poll(w, pollOf('i-2', { role: 'standby' })), { kind: 'register' }, 'chosen')
  assert.deepEqual(await poll(w, pollOf('i-9')), { kind: 'register' }, 'unknown')
  assert.deepEqual(await poll(w, pollOf('i-2', { role: 'standby' }), 's-2'), { kind: 'register' }, 'not on s-2')
  await w.register(registrationOf('i-2b', 102, T - 1, { loadSeq: 2 }))
  assert.deepEqual(await poll(w, pollOf('i-2', { role: 'standby' })), { kind: 'replaced' })
  assert.equal(w.clock.pending(POLL_HOLD_MS), 0)
})

test('the holder’s poll is answered at once when a command it may list is not among what it holds, a slash command by its name and arguments; holding them all, it is held', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const id = await sent(w, 'om_1')
  const slash = await w.via().inbound.claim({ ...w.message('om_2', 'omt_s-1'), text: '/compact  keep the plan ' })
  assert.deepEqual(slash, { outcome: 'first', state: 'sent' })
  const commands = [
    { kind: 'submit', id, text: 'om_1' },
    { kind: 'slash', id: 'om_2~1', name: 'compact', args: 'keep the plan' },
  ]
  assert.deepEqual(await poll(w, pollOf('i-1', { held: [id] })), { kind: 'holder', takeover: true, commands })
  const answer = poll(w, pollOf('i-1', { held: [id, 'om_2~1'] }))
  await holding(w, 1)
  w.clock.advance(POLL_HOLD_MS - 1)
  assert.equal(w.clock.pending(POLL_HOLD_MS), 1)
  w.clock.advance(1)
  assert.deepEqual(await answer, { kind: 'holder', takeover: true, commands }, 'at 25 s, not empty')
})

test('released, a held poll is answered what it would be answered at 25 s: the holder its takeover and the commands it may list, never none; a standby the holder’s pid', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T - 1))
  const id = await sent(w, 'om_1')
  const holder = poll(w, pollOf('i-1', { held: [id] }))
  const standby = poll(w, pollOf('i-2', { role: 'standby' }))
  await holding(w, 2)
  await w.reload({ dirs: ['~/.claude', '~/other'] })
  assert.deepEqual(await holder, {
    kind: 'holder',
    takeover: true,
    commands: [{ kind: 'submit', id, text: 'om_1' }],
  })
  assert.deepEqual(await standby, { kind: 'standby', holderPid: 101, takeover: true })
  assert.deepEqual(await poll(w, pollOf('i-1', { held: [id] })), { kind: 'register' }, 'the new generation: chosen')
})

test('the holder is told the link of its session’s topic: with its registration, and at once as the session gets a topic; told of it, its poll is held', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const held = w.request(pollPath('s-1'), pollOf('i-1', { takeover: false }))
  await holding(w, 1)
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  const threadId = w.bind('s-2')
  w.via().bindings.rebind(threadId, 's-1')
  const topicUrl = `https://applink.feishu.cn/client/thread/open?open_chat_id=oc_chat&open_thread_id=${threadId}`
  assert.deepEqual((await held).body, { kind: 'holder', takeover: false, topicUrl, commands: [] })
  const next = w.request(pollPath('s-1'), pollOf('i-1', { takeover: false, topicUrl }))
  await holding(w, 1)
  assert.deepEqual((await w.request('/sessions', registrationOf('i-1', 101, T))).body, {
    kind: 'holder',
    takeover: false,
    topicUrl,
    usedAt: T,
  })
  w.clock.advance(POLL_HOLD_MS)
  await next
})

test('a held poll whose answer cannot be worked out when its time is up is answered with an error, and held no more', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const answer = w.request(pollPath('s-1'), pollOf('i-1', { takeover: false }))
  await holding(w, 1)
  machine.breaks.add(101)
  w.clock.advance(POLL_HOLD_MS)
  assert.equal((await answer).status, 500)
  assert.equal(w.clock.pending(POLL_HOLD_MS), 0)
})

test('holding: answering once a registration is taken; handover while the member chosen has not registered; answering again once it has', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  assert.equal(holdingOf(w), 'answering')
  await w.register(registrationOf('i-2', 102, T - 1))
  assert.equal(holdingOf(w), 'answering', 'a standby registered: the holder is as it was')
  await w.leave('i-1')
  assert.equal(holdingOf(w), 'handover')
  await w.register(registrationOf('i-2', 102, T - 1))
  assert.equal(holdingOf(w), 'answering')
  await w.leave('i-2')
  assert.equal(holdingOf(w), 'answering', 'no member chosen: nothing reported')
})

test('a poll that comes with its release signal aborted already, as one does while the bridge stops, is answered at once', async () => {
  const clock = new FakeClock()
  const members = {
    store: () => ({ places: [] }),
    standing: () => 'standby',
    holderPid: () => undefined,
  } as unknown as Members
  const generation = {
    parts: { clock },
    change: (fn: (members: Members) => unknown) => {
      fn(members)
      polls.settle(members)()
    },
  } as unknown as Generation
  const polls = new Polls(generation)
  const request: PollRequest = { instanceId: 'i-1', role: 'standby', takeover: false, held: [], running: [] }
  const answer = polls.arrive('s-1', request, AbortSignal.abort())
  assert.deepEqual(await Promise.race([answer, Promise.resolve('held')]), { kind: 'standby' })
  assert.equal(clock.pending(POLL_HOLD_MS), 0)
})

test('holding: silent once the holder has had no poll held and none answered for 10 s, from the answer to its last; answering at its next poll or registration', async (t) => {
  const w = world(t)
  await w.start()
  assert.equal(SILENT_MS, 2 * BACKOFF_CAP_MS, 'twice the mod’s longest backoff')
  await w.register(registrationOf('i-1', 101, T))
  w.clock.advance(FIRST + EVERY)
  assert.equal(holdingOf(w), 'answering', 'checked 8 s after the registration was answered')
  w.clock.advance(EVERY)
  assert.equal(holdingOf(w), 'silent', 'checked 10 s after')
  const held = poll(w, pollOf('i-1', { takeover: false }))
  await holding(w, 1)
  assert.equal(holdingOf(w), 'answering')
  w.clock.advance(EVERY * 6)
  assert.equal(holdingOf(w), 'answering', 'a poll held 12 s: it answers')
  w.clock.advance(POLL_HOLD_MS - EVERY * 6)
  await held
  w.clock.advance(9000)
  assert.equal(holdingOf(w), 'answering', 'checked 9 s after its poll was answered (at 25 s)')
  w.clock.advance(EVERY)
  assert.equal(holdingOf(w), 'silent', 'checked 11 s after')
  await w.register(registrationOf('i-1', 101, T))
  assert.equal(holdingOf(w), 'answering')
})

test('holding: a standby’s poll answered twice, by a check and by the check a resume its commit starts runs at once, counts once: chosen, it registers and polls, and answers past 10 s', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await sent(w, 'om_1')
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  await w.register(registrationOf('i-3', 103, T - 1, { sessionId: 's-2' }))
  const standby = poll(w, pollOf('i-3', { role: 'standby', takeover: false }), 's-2')
  await holding(w, 1)
  w.clock.advance(FIRST)
  machine.gone.add(101)
  machine.gone.add(102)
  await w.walk(EVERY)
  assert.deepEqual(await standby, { kind: 'register' }, 'the holder’s process ended: chosen')
  assert.equal(w.via().inbound.get('om_1')?.waitingFor, 'resume', 's-1 detached in the same check: its resume started')
  await w.register(registrationOf('i-3', 103, T - 1, { sessionId: 's-2' }))
  const held = poll(w, pollOf('i-3', { takeover: false }), 's-2')
  await holding(w, 1)
  await w.walk(SILENT_MS + EVERY)
  assert.equal(holdingOf(w, 's-2'), 'answering', 'its poll is held: it answers')
  await w.walk(POLL_HOLD_MS)
  await held
})

test('holding: setup() reports handover for the stored holder, which becomes answering once it registers', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.restart()
  assert.equal(holdingOf(w), 'handover')
  w.via().takeover.set('s-1', true, 'test')
  await w.via().inbound.claim(w.message('om_1', w.bind('s-1')))
  assert.deepEqual(
    [w.via().inbound.get('om_1')?.state, w.via().inbound.get('om_1')?.waitingFor],
    ['queued', 'handover'],
  )
  await w.register(registrationOf('i-1', 101, T))
  assert.equal(holdingOf(w), 'answering')
  assert.equal(w.via().inbound.get('om_1')?.state, 'sent')
})

test('released, a held poll is judged from the members as they stand, changing nothing: a process that ended counts as gone but is not dropped, and nobody is told it ended', async () => {
  const clock = new FakeClock()
  const gone = new Set<number>()
  const ended: string[] = []
  const members = new Members({
    now: () => clock.now(),
    startOf: (pid) => (gone.has(pid) ? undefined : 'started'),
    sessionOf: () => UNREADABLE,
    ended: (instanceIds) => {
      ended.push(...instanceIds)
    },
  })
  for (const [instanceId, pid, usedAt] of [
    ['i-1', 101, T],
    ['i-2', 102, T - 1],
  ] as const) {
    const read = registrationOf(instanceId, pid, usedAt)
    members.arrive(read)
    members.join(read)
  }
  const generation = {
    parts: { clock, ctx: { use: () => ({ setHolding: () => undefined }) } },
    change: (fn: (on: Members) => unknown) => {
      fn(members)
      polls.settle(members)()
    },
    peek: (fn: (on: Members) => unknown) => fn(members),
  } as unknown as Generation
  const polls = new Polls(generation)
  const release = new AbortController()
  const answer = polls.arrive('s-1', pollOf('i-2', { role: 'standby' }), release.signal)
  assert.equal(clock.pending(POLL_HOLD_MS), 1, 'held')
  const before = JSON.stringify(members.store())
  gone.add(101)
  release.abort()
  assert.deepEqual(await answer, { kind: 'register' }, 'the holder’s process ended: the standby is the member chosen')
  assert.deepEqual(ended, [], 'nobody told')
  assert.equal(JSON.stringify(members.store()), before, 'the member whose process ended is still there')
})
