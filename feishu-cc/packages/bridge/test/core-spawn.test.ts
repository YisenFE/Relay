// The core seam for opening a session from a form (ticket 37, spec §4.4 "开会话路径", §4.3 `inbound.claimSpawn`,
// `sessions.upsert`, `spawn`): the form's first message registered, the session started through the fake adapter with
// no message, recognised by its launch ticket when it registers, its topic made outside the registration's transaction
// through the fake port, and the message decided again once bound; what fails on the way, the 2 minutes on the fake
// clock, a registration that comes late or early, "重新发送", and what the start goes on with. Every change is asserted
// on the core's event outlet too.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Threads } from '../src/core/parts.ts'
import { sessionName } from '../src/core/spawn.ts'
import { WAITS } from '../src/core/waits.ts'
import type {
  AdapterAnswer,
  CoreEvent,
  Inbound,
  InboundContext,
  Registration,
  Spawn,
  SpawnForm,
  Thread,
} from '../src/host/contract.ts'
import { host } from '../src/host/contract.ts'
import { AGENT, coreWorld, fakeThreads, registration, settle, type World, type WorldOptions } from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

const SPAWN_MS = WAITS.spawn.limitMs
const KEY = 'spawn:om_form'

/** The name attempt `attempt` of the message `key` opens its session with, saying `text`. */
function named(key: string, attempt: number, text = 'hello'): string {
  return sessionName({ key, attempt, text })
}

function form(more: Partial<SpawnForm> = {}): SpawnForm {
  return { cardId: 'om_form', messageId: null, path: 'new', agent: AGENT, cwd: '/home/u/work', text: 'hello', ...more }
}

function row(w: World, key = KEY): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

function spawnOf(w: World, key = KEY): Spawn {
  const found = row(w, key).spawn
  assert.ok(found, `row ${key} has no spawn`)
  return found
}

/** The inbound.state events the outlet got for `key`, as [state, attempt, reason]. */
function changes(w: World, key = KEY): [string, number, unknown][] {
  return w.commits
    .flat()
    .flatMap((event: CoreEvent) =>
      event.hook === 'inbound.state' && event.key === key ? [[event.state, event.attempt, event.reason]] : [],
    )
}

/** The events of `hook` the outlet got, in order. */
function events<H extends CoreEvent['hook']>(w: World, hook: H): Extract<CoreEvent, { hook: H }>[] {
  return w.commits.flat().filter((event): event is Extract<CoreEvent, { hook: H }> => event.hook === hook)
}

/** The ticket the fake adapter gives by default for the `nth` session it was asked to start. */
function ticketOf(w: World, nth = 0): string {
  const launch = w.launches[nth]
  assert.ok(launch, `no launch ${String(nth)}`)
  return `job-${launch.name}`
}

/** A background session registering with `ticket`, and with `name` when given (spec §7.8: read from its job's record). */
function bg(sessionId: string, ticket: string | null, name: string | null = null): Registration {
  return { ...registration(sessionId), kind: 'bg', ticket, name }
}

/**
 * A launch the fake adapter answers only when the test says: `answer` resolves the latest one asked. One never answered
 * holds its call until the kernel's drain aborts it as the world closes: such a world gives a short drain.
 */
function heldLaunch(): { spawn: NonNullable<WorldOptions['spawn']>; answer: (answer: AdapterAnswer) => void } {
  const held: { answer: (answer: AdapterAnswer) => void } = {
    answer: () => assert.fail('the adapter was not asked'),
  }
  return {
    spawn: () =>
      new Promise((resolve) => {
        held.answer = resolve
      }),
    answer: (answer) => {
      held.answer(answer)
    },
  }
}

/** The new session registers with `ticket` (and `name`) and says it is attached, in one transaction of the adapter's. */
function arrives(w: World, sessionId: string, ticket: string | null, name: string | null = null): void {
  w.via.transaction.transaction(() => {
    w.via.sessions.upsert(bg(sessionId, ticket, name))
    w.via.sessions.setLiveness(sessionId, 'attached')
  })
}

/** A topic port whose calls wait until the test answers each, in the order they came. */
function heldThreads(): { threads: Threads; calls: { sessionId: string; answer: (thread: Error | Thread) => void }[] } {
  const calls: { sessionId: string; answer: (thread: Error | Thread) => void }[] = []
  const threads: Threads = {
    create: (sessionId) =>
      new Promise<Thread>((resolve, reject) => {
        calls.push({
          sessionId,
          answer: (thread) => {
            if (thread instanceof Error) reject(thread)
            else resolve(thread)
          },
        })
      }),
  }
  return { threads, calls }
}

function topicOf(sessionId: string): Thread {
  return { chatId: 'oc_chat', rootMessageId: `om_root_${sessionId}`, threadId: `omt_${sessionId}` }
}

/** A world whose form om_form was claimed and launched: its message `queued`, waiting for its session. */
async function launched(t: Hooks, options: WorldOptions = {}): Promise<World> {
  const w = await coreWorld(t, options)
  assert.deepEqual(await w.via.inbound.claimSpawn(form()), { outcome: 'started', state: 'queued' })
  await settle()
  return w
}

// --- registering and starting -----------------------------------------------------------------------------------

test('claimSpawn registers spawn:<card>, path new; the adapter starts a session with no message; its ticket recorded, queued', async (t) => {
  const w = await coreWorld(t)
  const start = w.clock.now()
  assert.deepEqual(await w.via.inbound.claimSpawn(form()), { outcome: 'started', state: 'queued' })
  assert.deepEqual(w.claims, [{ detail: { key: KEY, path: 'new', state: 'queued' }, content: { text: 'hello' } }])
  await settle()
  const name = named(KEY, 1)
  assert.match(name, /^hello [0-9a-f]{8}$/)
  assert.deepEqual(w.launches, [{ op: 'spawn', cwd: '/home/u/work', name }])
  const r = row(w)
  assert.deepEqual(
    [r.state, r.path, r.kind, r.attempt, r.sessionId, r.text, r.sendText, r.waitingFor, r.waitingSince, r.createTime],
    ['queued', 'new', 'prompt', 1, null, 'hello', 'hello', 'spawn', start, start],
  )
  assert.deepEqual(r.spawn, {
    agent: AGENT,
    cwd: '/home/u/work',
    progress: 'launched',
    name,
    startedAt: start,
    ticket: `job-${name}`,
  })
  assert.equal(w.db.prepare('SELECT origin_card FROM inbound WHERE key = ?').get(KEY)?.['origin_card'], 'om_form')
  assert.deepEqual(changes(w), [
    ['received', 1, null],
    ['queued', 1, null],
  ])
  assert.deepEqual(w.asked, [], 'no session was asked anything')
})

test('a watch form records path watch; a first message starting with / is a slash command', async (t) => {
  const w = await coreWorld(t)
  await w.via.inbound.claimSpawn(form({ path: 'watch', text: '/compact' }))
  await settle()
  assert.deepEqual([row(w).path, row(w).kind, row(w).state], ['watch', 'slash', 'queued'])
})

test('awaiting_pick, "新建会话" submitted: the selector’s message keeps its key, attempt and place, and opens a session', async (t) => {
  const w = await coreWorld(t)
  const created = w.clock.now() - 5000
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text, waiting_since, waiting_for)
       VALUES ('om_pick', 'prompt', 'live', 'awaiting_pick', 1, ?, 'hi', ?, 'pick')`,
    )
    .run(created, created)
  const claimed = await w.via.inbound.claimSpawn(form({ messageId: 'om_pick', text: 'hi there' }))
  assert.deepEqual(claimed, { outcome: 'started', state: 'queued' })
  await settle()
  const r = row(w, 'om_pick')
  assert.deepEqual(
    [r.state, r.path, r.attempt, r.createTime, r.text, r.waitingFor],
    ['queued', 'new', 1, created, 'hi there', 'spawn'],
  )
  assert.deepEqual(w.launches, [{ op: 'spawn', cwd: '/home/u/work', name: named('om_pick', 1, 'hi there') }])
  assert.equal(w.via.inbound.get(KEY), undefined, 'no spawn:<card> row')
  assert.deepEqual(changes(w, 'om_pick'), [
    ['received', 1, null],
    ['queued', 1, null],
  ])
  w.clock.advance(WAITS.pick.limitMs)
  assert.equal(row(w, 'om_pick').reason?.code, 'timed-out', 'the pick’s 24 hours no longer count; the 2 minutes did')
  assert.deepEqual(row(w, 'om_pick').reason, { code: 'timed-out', waitingFor: 'spawn' })
})

test('a form from a selector whose message is gone, or no longer waiting for a pick: changed, nothing started', async (t) => {
  const w = await coreWorld(t)
  assert.deepEqual(await w.via.inbound.claimSpawn(form({ messageId: 'om_gone' })), { outcome: 'changed' })
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text)
       VALUES ('om_picked', 'prompt', 'pick', 'discarded', 1, ?, 'hi')`,
    )
    .run(w.clock.now())
  assert.deepEqual(await w.via.inbound.claimSpawn(form({ messageId: 'om_picked' })), { outcome: 'changed' })
  await settle()
  assert.deepEqual([w.launches, w.commits], [[], []])
})

test('the same form again while its message has not failed: "已经提交过", no second session', async (t) => {
  const w = await launched(t)
  assert.deepEqual(await w.via.inbound.claimSpawn(form({ text: 'other' })), { outcome: 'submitted', state: 'queued' })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  assert.deepEqual(await w.via.inbound.claimSpawn(form()), { outcome: 'submitted', state: 'sent' })
  await settle()
  assert.equal(w.launches.length, 1)
  assert.deepEqual([row(w).attempt, row(w).text], [1, 'hello'])
})

test('the same form again once its message failed: a new attempt, the form as now submitted, another session started', async (t) => {
  let trusted = false
  const retried = await coreWorld(t, {
    spawn: (request) => (trusted ? { ticket: `job-${request.name}` } : { failed: 'Workspace not trusted' }),
  })
  await retried.via.inbound.claimSpawn(form())
  await settle()
  assert.equal(row(retried).state, 'failed')
  trusted = true
  const claimed = await retried.via.inbound.claimSpawn(form({ cwd: '/home/u/other', text: 'again' }))
  assert.deepEqual(claimed, { outcome: 'started', state: 'queued' })
  await settle()
  const name = named(KEY, 2, 'again')
  assert.notEqual(name, named(KEY, 1), 'each attempt names its own session')
  assert.deepEqual(retried.launches.at(-1), { op: 'spawn', cwd: '/home/u/other', name })
  const r = row(retried)
  assert.deepEqual(
    [r.state, r.attempt, r.text, r.reason, r.spawn?.cwd, r.spawn?.ticket],
    ['queued', 2, 'again', null, '/home/u/other', `job-${name}`],
  )
  assert.deepEqual(changes(retried).slice(-2), [
    ['received', 2, null],
    ['queued', 2, null],
  ])
})

test('the first message rewritten, with no session in the context, and vetoed: rejected, no session started', async (t) => {
  const contexts: InboundContext[] = []
  const interceptor = host.plugin({
    name: 'interceptor',
    version: '1.0.0',
    'inbound.rewrite': (draft, context) => {
      contexts.push(context)
      return { text: `${draft.text}!` }
    },
    'inbound.veto': (draft) => (draft.text.includes('rm -rf') ? 'not that' : undefined),
  })
  const w = await coreWorld(t, { plugins: [interceptor] })
  await w.via.inbound.claimSpawn(form())
  await settle()
  assert.equal(row(w).sendText, 'hello!')
  assert.deepEqual(contexts, [{ key: KEY, sessionId: null, kind: 'prompt' }])
  const vetoed = await w.via.inbound.claimSpawn(form({ cardId: 'om_form2', text: 'rm -rf /' }))
  await settle()
  assert.deepEqual(vetoed, { outcome: 'started', state: 'rejected' })
  assert.deepEqual(row(w, 'spawn:om_form2').reason, { code: 'vetoed', text: 'not that' })
  assert.equal(row(w, 'spawn:om_form2').spawn?.progress, 'pending')
  assert.equal(w.launches.length, 1, 'only the first form started a session')
  assert.deepEqual(changes(w, 'spawn:om_form2'), [
    ['received', 1, null],
    ['rejected', 1, { code: 'vetoed', text: 'not that' }],
  ])
})

test('queued, the launch fails at once: failed, with the adapter’s reason', async (t) => {
  const w = await launched(t, { spawn: () => ({ failed: 'Workspace not trusted' }) })
  assert.deepEqual([row(w).state, row(w).reason], ['failed', { code: 'spawn-failed', text: 'Workspace not trusted' }])
  assert.equal(row(w).waitingFor, null)
  assert.deepEqual(changes(w).at(-1), ['failed', 1, { code: 'spawn-failed', text: 'Workspace not trusted' }])
})

test('a launch no adapter answers, whose adapter throws, or that gives no ticket fails at once, saying so', async (t) => {
  const cases: [NonNullable<WorldOptions['spawn']>, string, string][] = [
    [() => true, AGENT, `the adapter of ${AGENT} gave no launch ticket`],
    [() => ({ ended: true }), AGENT, `the adapter of ${AGENT} gave no launch ticket`],
    [
      () => {
        throw new Error('claude not found')
      },
      AGENT,
      'fake-adapter failed in agent.adapter @ root: claude not found',
    ],
    [() => true, 'other-agent', 'no agent adapter answers for other-agent'],
  ]
  for (const [spawn, agent, reason] of cases) {
    const w = await coreWorld(t, { spawn })
    await w.via.inbound.claimSpawn(form({ agent }))
    await settle()
    assert.deepEqual(row(w).reason, { code: 'spawn-failed', text: reason })
  }
})

// --- the two steps ------------------------------------------------------------------------------------------------

test('the session registers with the ticket: in that transaction it arrives and is taken over; the topic is made after; sent, listed', async (t) => {
  const held = heldThreads()
  const w = await launched(t, { threads: held.threads })
  const ticket = ticketOf(w)
  w.via.transaction.transaction(() => {
    w.via.sessions.upsert(bg('snew', ticket))
    assert.deepEqual(
      [row(w).sessionId, spawnOf(w).progress],
      ['snew', 'arrived'],
      'inside the registration’s transaction',
    )
    assert.equal(w.via.takeover.get('snew')?.enabled, true)
    assert.equal(held.calls.length, 0, 'no topic is made inside the transaction')
    w.via.sessions.setLiveness('snew', 'attached')
  })
  assert.deepEqual(w.via.takeover.get('snew'), {
    sessionId: 'snew',
    enabled: true,
    since: w.clock.now(),
    source: 'spawn',
  })
  await settle()
  assert.deepEqual(
    held.calls.map((call) => call.sessionId),
    ['snew'],
  )
  assert.deepEqual([row(w).state, w.via.bindings.get('snew')], ['queued', undefined])
  held.calls[0]?.answer(topicOf('snew'))
  await settle()
  assert.deepEqual(w.via.bindings.get('snew'), { sessionId: 'snew', ...topicOf('snew') })
  assert.deepEqual([row(w).state, spawnOf(w).progress, row(w).waitingFor], ['sent', 'bound', null])
  assert.deepEqual(w.via.delivery.listable('snew'), [
    { id: `${KEY}~1`, key: KEY, attempt: 1, kind: 'prompt', text: 'hello' },
  ])
  assert.deepEqual(w.asked, [{ op: 'listableChanged', sessionId: 'snew' }])
  assert.deepEqual(changes(w), [
    ['received', 1, null],
    ['queued', 1, null],
    ['sent', 1, null],
  ])
  assert.deepEqual(
    events(w, 'takeover.changed').map((event) => [event.sessionId, event.takeover.source]),
    [['snew', 'spawn']],
  )
  assert.deepEqual(
    events(w, 'binding.changed').map((event) => event.sessionId),
    ['snew'],
  )
  assert.deepEqual(w.via.delivery.confirm(`${KEY}~1`, 'instance-1', true), { decision: 'execute' })
})

test('bound before the adapter reports the session: it waits for the report, then is sent', async (t) => {
  const w = await launched(t)
  w.via.sessions.upsert(bg('snew', ticketOf(w)))
  await settle()
  assert.deepEqual([row(w).state, row(w).waitingFor, spawnOf(w).progress], ['queued', 'report', 'bound'])
  w.via.sessions.setLiveness('snew', 'attached')
  assert.equal(row(w).state, 'sent')
})

test('before its binding the message is never rejected for want of a topic; taken over no more meanwhile, it is rejected', async (t) => {
  const held = heldThreads()
  const w = await launched(t, { threads: held.threads })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  w.via.sessions.setLiveness('snew', 'detached')
  w.via.sessions.setLiveness('snew', 'attached')
  w.via.bindings.unbind('snew')
  assert.deepEqual([row(w).state, row(w).waitingFor], ['queued', 'spawn'], 'no "no topic" check before the binding')
  w.via.takeover.set('snew', false, 'test')
  assert.deepEqual([row(w).state, row(w).reason], ['rejected', { code: 'not-taken-over' }])
  held.calls[0]?.answer(topicOf('snew'))
  await settle()
  assert.ok(w.via.bindings.get('snew'), 'the topic is still bound')
  assert.deepEqual([row(w).state, spawnOf(w).progress], ['rejected', 'bound'])
  assert.deepEqual(changes(w).at(-1), ['rejected', 1, { code: 'not-taken-over' }])
})

test('queued, the topic fails: failed, saying why; the session registered and taken over, no binding written', async (t) => {
  const failing: Threads = { create: () => Promise.reject(new Error('feishu said 99991400')) }
  const w = await launched(t, { threads: failing })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  assert.deepEqual([row(w).state, row(w).reason], ['failed', { code: 'topic-failed', text: 'feishu said 99991400' }])
  assert.deepEqual([w.via.sessions.get('snew')?.sessionId, w.via.bindings.get('snew')], ['snew', undefined])
  assert.equal(spawnOf(w).progress, 'arrived', 'the start makes the topic again')
  assert.deepEqual(events(w, 'binding.changed'), [])
  assert.deepEqual(changes(w).at(-1), ['failed', 1, { code: 'topic-failed', text: 'feishu said 99991400' }])
  assert.ok(w.logs.some((line) => line.event === 'spawn.topic-failed'))
})

test('a registration again with the same ticket recognises nothing: a takeover turned off stays off', async (t) => {
  const w = await launched(t)
  arrives(w, 'snew', ticketOf(w))
  await settle()
  w.via.takeover.set('snew', false, 'test')
  w.via.sessions.upsert(bg('snew', ticketOf(w)))
  await settle()
  assert.equal(w.via.takeover.get('snew')?.enabled, false)
  assert.equal(events(w, 'binding.changed').length, 1)
})

test('a launch ticket is recognised exactly as the adapter gave it, an empty one too', async (t) => {
  const w = await launched(t, { spawn: () => ({ ticket: '' }) })
  assert.equal(spawnOf(w).ticket, '')
  arrives(w, 'snew', '')
  await settle()
  assert.deepEqual([row(w).state, row(w).sessionId, spawnOf(w).progress], ['sent', 'snew', 'bound'])
})

test('a registration whose ticket no message waits for registers the session only', async (t) => {
  const w = await launched(t)
  w.via.sessions.upsert(bg('sother', 'job-unknown'))
  w.via.sessions.upsert(bg('sterm', null))
  await settle()
  assert.deepEqual([w.via.takeover.list(), w.via.bindings.get('sother'), row(w).state], [[], undefined, 'queued'])
})

test('a background session registering with the name it was started with and no ticket is recognised as by its ticket', async (t) => {
  const w = await launched(t)
  w.via.transaction.transaction(() => {
    w.via.sessions.upsert(bg('snew', null, spawnOf(w).name))
    w.via.sessions.setLiveness('snew', 'attached')
  })
  await settle()
  assert.deepEqual([row(w).state, row(w).sessionId, spawnOf(w).progress], ['sent', 'snew', 'bound'])
  assert.equal(w.via.takeover.get('snew')?.enabled, true)
  assert.deepEqual(
    events(w, 'takeover.changed').map((event) => [event.sessionId, event.takeover.source]),
    [['snew', 'spawn']],
  )
})

test('a registration whose name and ticket are both no waiting message’s recognises nothing; a name once its session is recorded, neither', async (t) => {
  const w = await launched(t)
  const name = spawnOf(w).name
  w.via.sessions.upsert(bg('sother', 'job-unknown', 'feishu-00000000'))
  w.via.sessions.upsert({ ...registration('sterm'), name: 'my session' })
  await settle()
  assert.deepEqual([w.via.takeover.list(), row(w).sessionId, row(w).state], [[], null, 'queued'])
  arrives(w, 'snew', ticketOf(w))
  await settle()
  w.via.takeover.set('snew', false, 'test')
  w.via.sessions.upsert(bg('sagain', null, name))
  await settle()
  assert.deepEqual(
    [row(w).sessionId, w.via.takeover.get('sagain'), w.via.takeover.get('snew')?.enabled],
    ['snew', undefined, false],
  )
})

test('the session registers by name before the adapter’s answer: it arrives at once; the answer then leaves its progress, and a failure its state', async (t) => {
  const held = heldThreads()
  const launch = heldLaunch()
  const w = await launched(t, { threads: held.threads, spawn: launch.spawn })
  assert.equal(spawnOf(w).progress, 'launching')
  arrives(w, 'snew', 'job-early', spawnOf(w).name)
  await settle()
  assert.deepEqual([row(w).sessionId, spawnOf(w).progress], ['snew', 'arrived'])
  launch.answer({ ticket: 'job-early' })
  await settle()
  assert.deepEqual([spawnOf(w).progress, spawnOf(w).ticket], ['arrived', null], 'not set back to launched')
  held.calls[0]?.answer(topicOf('snew'))
  await settle()
  assert.deepEqual([row(w).state, spawnOf(w).progress], ['sent', 'bound'])
  const failing = heldLaunch()
  const other = await launched(t, { threads: heldThreads().threads, spawn: failing.spawn })
  arrives(other, 'snew', 'job-early', spawnOf(other).name)
  await settle()
  failing.answer({ failed: 'claude exited 1' })
  await settle()
  assert.deepEqual([row(other).state, row(other).waitingFor, spawnOf(other).progress], ['queued', 'spawn', 'arrived'])
})

// --- the 2 minutes ------------------------------------------------------------------------------------------------

test('queued, 2 minutes on the fake clock and the session has not registered: failed', async (t) => {
  const w = await launched(t)
  w.clock.advance(SPAWN_MS - 1)
  assert.equal(row(w).state, 'queued')
  w.clock.advance(1)
  assert.deepEqual([row(w).state, row(w).reason], ['failed', { code: 'timed-out', waitingFor: 'spawn' }])
  assert.deepEqual(changes(w).at(-1), ['failed', 1, { code: 'timed-out', waitingFor: 'spawn' }])
})

test('a topic still being made at 2 minutes: failed; the topic made after is bound all the same, the message stays failed', async (t) => {
  const held = heldThreads()
  const w = await launched(t, { threads: held.threads })
  w.clock.advance(SPAWN_MS / 2)
  arrives(w, 'snew', ticketOf(w))
  await settle()
  w.clock.advance(SPAWN_MS / 2)
  assert.deepEqual([row(w).state, row(w).reason], ['failed', { code: 'timed-out', waitingFor: 'spawn' }])
  held.calls[0]?.answer(topicOf('snew'))
  await settle()
  assert.ok(w.via.bindings.get('snew'))
  assert.deepEqual([row(w).state, spawnOf(w).progress], ['failed', 'bound'])
  assert.deepEqual(w.via.delivery.listable('snew'), [])
})

test('a launch answered after 2 minutes: the ticket is still recorded, and a failure then changes nothing', async (t) => {
  const answers: ((answer: { ticket: string } | { failed: string }) => void)[] = []
  const spawn: NonNullable<WorldOptions['spawn']> = () =>
    new Promise((resolve) => {
      answers.push(resolve)
    })
  const w = await launched(t, { spawn })
  w.clock.advance(SPAWN_MS)
  assert.equal(row(w).state, 'failed')
  answers[0]?.({ ticket: 'job-late' })
  await settle()
  assert.deepEqual([row(w).state, spawnOf(w).progress, spawnOf(w).ticket], ['failed', 'launched', 'job-late'])
  await w.via.inbound.claimSpawn(form({ cardId: 'om_form2' }))
  await settle()
  w.clock.advance(SPAWN_MS)
  answers[1]?.({ failed: 'too late' })
  await settle()
  assert.deepEqual(row(w, 'spawn:om_form2').reason, { code: 'timed-out', waitingFor: 'spawn' })
})

test('a launch answered after the message took a new attempt changes nothing; the new attempt’s answer is recorded', async (t) => {
  const answers: ((answer: { ticket: string }) => void)[] = []
  const w = await launched(t, {
    spawn: () =>
      new Promise((resolve) => {
        answers.push(resolve)
      }),
  })
  w.clock.advance(SPAWN_MS)
  assert.deepEqual(await w.via.delivery.resend(KEY, 1), { outcome: 'done', state: 'queued' })
  await settle()
  answers[0]?.({ ticket: 'job-old' })
  await settle()
  assert.deepEqual([spawnOf(w).progress, spawnOf(w).ticket], ['launching', null])
  answers[1]?.({ ticket: 'job-new' })
  await settle()
  assert.deepEqual([spawnOf(w).progress, spawnOf(w).ticket], ['launched', 'job-new'])
})

test('a topic made after the message failed and took a new attempt leaves the new attempt alone', async (t) => {
  const held = heldThreads()
  const w = await launched(t, { threads: held.threads })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  w.clock.advance(SPAWN_MS)
  assert.deepEqual(await w.via.inbound.claimSpawn(form()), { outcome: 'started', state: 'queued' })
  await settle()
  held.calls[0]?.answer(topicOf('snew'))
  await settle()
  assert.ok(w.via.bindings.get('snew'), 'the old session is bound')
  assert.deepEqual(
    [row(w).attempt, row(w).sessionId, row(w).state, spawnOf(w).progress],
    [2, null, 'queued', 'launched'],
  )
})

// --- a late registration ------------------------------------------------------------------------------------------

test('failed, then the session registers with its ticket: bound and taken over all the same; "重新发送" sends into it, no new session', async (t) => {
  const w = await launched(t)
  w.clock.advance(SPAWN_MS)
  assert.equal(row(w).state, 'failed')
  arrives(w, 'snew', ticketOf(w))
  await settle()
  assert.deepEqual([w.via.takeover.get('snew')?.enabled, w.via.bindings.get('snew')?.threadId], [true, 'omt_snew'])
  assert.deepEqual([row(w).state, row(w).sessionId, spawnOf(w).progress], ['failed', 'snew', 'bound'])
  assert.deepEqual(await w.via.delivery.resend(KEY, 1), { outcome: 'done', state: 'sent' })
  assert.equal(w.launches.length, 1, 'no new session')
  assert.deepEqual(
    w.via.delivery.listable('snew').map((item) => item.id),
    [`${KEY}~2`],
  )
  assert.deepEqual(changes(w).slice(-2), [
    ['received', 2, null],
    ['sent', 2, null],
  ])
})

test('"重新发送" on a message whose session never registered starts another; the earlier ticket and name are no longer recognised', async (t) => {
  const w = await launched(t)
  w.clock.advance(SPAWN_MS)
  const first = ticketOf(w)
  assert.deepEqual(await w.via.inbound.claimSpawn(form()), { outcome: 'started', state: 'queued' })
  await settle()
  assert.deepEqual(
    w.launches.map((launch) => launch.name),
    [named(KEY, 1), named(KEY, 2)],
  )
  w.clock.advance(SPAWN_MS)
  assert.deepEqual(await w.via.delivery.resend(KEY, 2), { outcome: 'done', state: 'queued' })
  await settle()
  assert.deepEqual([row(w).attempt, spawnOf(w).name, spawnOf(w).ticket], [3, named(KEY, 3), `job-${named(KEY, 3)}`])
  w.via.sessions.upsert(bg('sold', first, named(KEY, 1)))
  w.via.sessions.upsert(bg('sold2', null, named(KEY, 2)))
  await settle()
  assert.deepEqual([w.via.takeover.list(), row(w).sessionId], [[], null])
  arrives(w, 'snew', ticketOf(w, 2))
  await settle()
  assert.deepEqual([row(w).state, row(w).sessionId], ['sent', 'snew'])
})

test('that others read the form’s card is kept over the launch, its failure and "重新发送"; a form of one’s own says nothing of it', async (t) => {
  const w = await coreWorld(t)
  await w.via.inbound.claimSpawn(form({ shared: true }))
  await settle()
  assert.equal(spawnOf(w).shared, true)
  w.clock.advance(SPAWN_MS)
  assert.deepEqual([row(w).state, spawnOf(w).shared], ['failed', true])
  assert.deepEqual(await w.via.delivery.resend(KEY, 1), { outcome: 'done', state: 'queued' })
  await settle()
  assert.deepEqual([spawnOf(w).name, spawnOf(w).shared], [named(KEY, 2), true])
  await w.via.inbound.claimSpawn(form({ cardId: 'om_form2' }))
  assert.equal(w.via.inbound.get('spawn:om_form2')?.spawn?.shared, undefined)
})

test('the earlier session registering while "重新发送" is in interception is not recognised', async (t) => {
  const gate: { hold?: Promise<void> } = {}
  let release: () => void = () => assert.fail('nothing held')
  const holding = host.plugin({
    name: 'holding',
    version: '1.0.0',
    'inbound.rewrite': async (draft) => {
      await gate.hold
      return draft
    },
  })
  const w = await launched(t, { plugins: [holding] })
  w.clock.advance(SPAWN_MS)
  gate.hold = new Promise((resolve) => {
    release = resolve
  })
  const resending = w.via.delivery.resend(KEY, 1)
  await settle()
  assert.deepEqual([row(w).state, spawnOf(w).progress, spawnOf(w).ticket], ['received', 'pending', null])
  w.via.sessions.upsert(bg('sold', ticketOf(w)))
  release()
  assert.deepEqual(await resending, { outcome: 'done', state: 'queued' })
  await settle()
  assert.deepEqual([w.via.takeover.get('sold'), row(w).sessionId, spawnOf(w).progress], [undefined, null, 'launched'])
  assert.equal(w.launches.length, 2)
})

test('"重新发送" after the topic failed: it waits for its session again while the topic is made, then is sent', async (t) => {
  const held = heldThreads()
  const w = await launched(t, { threads: held.threads })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  held.calls[0]?.answer(new Error('network down'))
  await settle()
  assert.equal(row(w).state, 'failed')
  w.clock.advance(1000)
  assert.deepEqual(await w.via.delivery.resend(KEY, 1), { outcome: 'done', state: 'queued' })
  assert.deepEqual([row(w).waitingFor, row(w).waitingSince], ['spawn', w.clock.now()])
  await settle()
  assert.equal(w.launches.length, 1, 'no new session')
  held.calls[1]?.answer(topicOf('snew'))
  await settle()
  assert.deepEqual([row(w).state, row(w).attempt], ['sent', 2])
})

test('"重新发送" after the topic failed, its takeover turned off while interception runs: rejected, not left waiting for the topic', async (t) => {
  const held = heldThreads()
  const gate: { hold?: Promise<void> } = {}
  let release: () => void = () => assert.fail('nothing held')
  const holding = host.plugin({
    name: 'holding',
    version: '1.0.0',
    'inbound.rewrite': async (draft) => {
      await gate.hold
      return draft
    },
  })
  const w = await launched(t, { threads: held.threads, plugins: [holding] })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  held.calls[0]?.answer(new Error('network down'))
  await settle()
  assert.equal(row(w).state, 'failed')
  gate.hold = new Promise((resolve) => {
    release = resolve
  })
  const resending = w.via.delivery.resend(KEY, 1)
  await settle()
  w.via.takeover.set('snew', false, 'test')
  release()
  assert.deepEqual(await resending, { outcome: 'done', state: 'rejected' })
  assert.deepEqual(row(w).reason, { code: 'not-taken-over' })
})

// --- the start ----------------------------------------------------------------------------------------------------

test('restart while the session has not registered: the 2 minutes go on from the stored start, nothing asked again', async (t) => {
  const w = await launched(t)
  w.clock.advance(60_000)
  const again = await w.reopen()
  await again.core.recover()
  await settle()
  assert.deepEqual(again.launches, [])
  again.clock.advance(SPAWN_MS - 60_000 - 1)
  assert.equal(row(again).state, 'queued')
  again.clock.advance(1)
  assert.deepEqual([row(again).state, row(again).reason], ['failed', { code: 'timed-out', waitingFor: 'spawn' }])
  assert.deepEqual(changes(again), [['failed', 1, { code: 'timed-out', waitingFor: 'spawn' }]])
})

test('restart after the session arrived and before its topic was made: the start makes the topic, one binding', async (t) => {
  const held = heldThreads()
  const w = await launched(t, { threads: held.threads })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  assert.equal(held.calls.length, 1)
  const made: string[] = []
  const threads: Threads = {
    create: (sessionId) => {
      made.push(sessionId)
      return fakeThreads.create(sessionId)
    },
  }
  const again = await w.reopen({ threads })
  await again.core.recover()
  await settle()
  assert.deepEqual(made, ['snew'])
  assert.deepEqual(again.via.bindings.get('snew')?.threadId, 'omt_snew')
  assert.deepEqual([row(again).state, row(again).waitingFor, spawnOf(again).progress], ['queued', 'report', 'bound'])
  again.via.sessions.setLiveness('snew', 'attached')
  assert.equal(row(again).state, 'sent')
  assert.equal(events(again, 'binding.changed').length, 1)
  const third = await again.reopen({ threads })
  await third.core.recover()
  await settle()
  assert.deepEqual(made, ['snew'], 'a bound message makes no topic again')
})

test('restart after the binding was written and before the message was marked bound: the binding is used, none made', async (t) => {
  const held = heldThreads()
  const w = await launched(t, { threads: held.threads })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  w.db
    .prepare(
      `INSERT INTO bindings (session_id, chat_id, root_message_id, thread_id) VALUES ('snew', 'oc', 'om_r', 'omt_x')`,
    )
    .run()
  const again = await w.reopen({ threads: { create: () => assert.fail('no topic is made') } })
  await again.core.recover()
  again.via.sessions.setLiveness('snew', 'attached')
  await settle()
  assert.deepEqual([row(again).state, spawnOf(again).progress], ['sent', 'bound'])
})

test('restart with a form’s message left received: the start opens its session, once', async (t) => {
  const w = await coreWorld(t)
  w.db
    .prepare(
      `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text, spawn)
       VALUES (?, 'prompt', 'new', 'received', 1, ?, 'hello', ?)`,
    )
    .run(
      KEY,
      w.clock.now(),
      JSON.stringify({ agent: AGENT, cwd: '/w', progress: 'pending', name: null, startedAt: null, ticket: null }),
    )
  const again = await w.reopen()
  await again.core.recover()
  await settle()
  assert.deepEqual(again.launches, [{ op: 'spawn', cwd: '/w', name: named(KEY, 1) }])
  assert.deepEqual([row(again).state, spawnOf(again).progress], ['queued', 'launched'])
})

// --- the spawn service --------------------------------------------------------------------------------------------

test('the spawn service starts a session through the adapter, and resumes one; a resume of a session not registered, or one answered with a ticket, failed', async (t) => {
  const w = await coreWorld(t, { resume: () => ({ ticket: 'job-x' }) })
  assert.deepEqual(await w.via.spawn.newSession({ agent: AGENT, cwd: '/w', name: 'feishu-x' }), {
    outcome: 'launched',
    ticket: 'job-feishu-x',
  })
  assert.deepEqual(await w.via.spawn.newSession({ agent: 'nobody', cwd: '/w', name: 'feishu-y' }), {
    outcome: 'failed',
    reason: 'no agent adapter answers for nobody',
  })
  assert.deepEqual(await w.via.spawn.resume('s1'), { outcome: 'failed', reason: 'session s1 is not registered' })
  w.via.sessions.upsert(registration('s1'))
  assert.deepEqual(await w.via.spawn.resume('s1'), {
    outcome: 'failed',
    reason: `the adapter of ${AGENT} answered a resume with {"ticket":"job-x"}`,
  })
  assert.deepEqual(w.launches, [{ op: 'spawn', cwd: '/w', name: 'feishu-x' }])
})

test('a spawn the store refuses to record once the adapter answers is logged, not thrown', async (t) => {
  let answer: () => void = () => assert.fail('the adapter was not asked')
  const w = await launched(t, {
    spawn: () =>
      new Promise((resolve) => {
        answer = () => {
          resolve({ ticket: 'job-1' })
        }
      }),
  })
  w.db.exec('DROP TABLE inbound')
  answer()
  await settle()
  assert.ok(w.logs.some((line) => line.event === 'spawn.launch-unrecorded'))
})

// --- what the spec's paragraph claims besides -----------------------------------------------------------------------

test('a registration in a transaction of the adapter’s that rolls back recognises nothing and makes no topic', async (t) => {
  const held = heldThreads()
  const w = await launched(t, { threads: held.threads })
  assert.throws(() =>
    w.via.transaction.transaction(() => {
      w.via.sessions.upsert(bg('snew', ticketOf(w)))
      throw new Error('the adapter changed its mind')
    }),
  )
  await settle()
  assert.deepEqual([row(w).sessionId, spawnOf(w).progress, w.via.takeover.get('snew')], [null, 'launched', undefined])
  assert.equal(held.calls.length, 0)
  arrives(w, 'snew', ticketOf(w))
  await settle()
  assert.deepEqual([row(w).sessionId, held.calls.length], ['snew', 1])
})

test('a registration by name in a transaction that rolls back recognises nothing; its answer coming after, neither', async (t) => {
  const launch = heldLaunch()
  const w = await launched(t, { spawn: launch.spawn })
  assert.throws(() =>
    w.via.transaction.transaction(() => {
      w.via.sessions.upsert(bg('snew', 'job-early', spawnOf(w).name))
      throw new Error('rolled back')
    }),
  )
  launch.answer({ ticket: 'job-early' })
  await settle()
  assert.deepEqual([row(w).sessionId, spawnOf(w).progress, w.via.takeover.get('snew')], [null, 'launched', undefined])
})

test('discarded ("不发了") while waiting, then the session registers: bound and taken over, the message stays discarded', async (t) => {
  const w = await launched(t)
  assert.deepEqual(w.via.delivery.discard(KEY, 1), { outcome: 'done', state: 'discarded' })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  assert.deepEqual([w.via.takeover.get('snew')?.enabled, w.via.bindings.get('snew')?.threadId], [true, 'omt_snew'])
  assert.deepEqual([row(w).state, spawnOf(w).progress], ['discarded', 'bound'])
  assert.deepEqual(w.via.delivery.listable('snew'), [])
})

test('before its binding, the session blocked or forgotten takes the message back, as any of its messages', async (t) => {
  const held = heldThreads()
  const blocked = await launched(t, { threads: held.threads })
  arrives(blocked, 'snew', ticketOf(blocked))
  await settle()
  blocked.via.sessions.setLiveness('snew', 'blocked')
  assert.deepEqual([row(blocked).state, row(blocked).reason], ['rejected', { code: 'blocked' }])
  const forgotten = await launched(t, { threads: heldThreads().threads })
  arrives(forgotten, 'snew', ticketOf(forgotten))
  await settle()
  forgotten.via.sessions.forget('snew')
  assert.deepEqual([row(forgotten).state, row(forgotten).reason], ['failed', { code: 'forgotten' }])
  assert.deepEqual(changes(forgotten).at(-1), ['failed', 1, { code: 'forgotten' }])
})

test('restart while the session has not registered: it registers after the start and is still recognised, from the store', async (t) => {
  const w = await launched(t)
  const ticket = ticketOf(w)
  const again = await w.reopen()
  await again.core.recover()
  arrives(again, 'snew', ticket)
  await settle()
  assert.deepEqual([row(again).state, row(again).sessionId, spawnOf(again).progress], ['sent', 'snew', 'bound'])
  assert.equal(again.via.takeover.get('snew')?.enabled, true)
})

test('restart after the adapter was asked and before its ticket was recorded: the registration by name recognises the message; bound, sent', async (t) => {
  const w = await launched(t, { spawn: heldLaunch().spawn, drainTimeoutMs: 10 })
  assert.deepEqual([spawnOf(w).progress, spawnOf(w).ticket], ['launching', null])
  const name = spawnOf(w).name
  const again = await w.reopen()
  await again.core.recover()
  await settle()
  assert.deepEqual(again.launches, [], 'nothing asked again')
  arrives(again, 'snew', 'job-snew', name)
  await settle()
  assert.deepEqual([row(again).state, row(again).sessionId, spawnOf(again).progress], ['sent', 'snew', 'bound'])
  assert.equal(again.via.takeover.get('snew')?.enabled, true)
  assert.deepEqual(again.via.bindings.get('snew')?.threadId, 'omt_snew')
  assert.deepEqual(
    again.via.delivery.listable('snew').map((item) => item.id),
    [`${KEY}~1`],
  )
})

test('an early registration with no name yet, then a restart: the registration after it, by name, recognises the message', async (t) => {
  const w = await launched(t, { spawn: heldLaunch().spawn, drainTimeoutMs: 10 })
  const name = spawnOf(w).name
  arrives(w, 'snew', 'job-snew')
  await settle()
  assert.deepEqual([row(w).sessionId, w.via.takeover.get('snew')], [null, undefined], 'its ticket is not known yet')
  const again = await w.reopen()
  await again.core.recover()
  arrives(again, 'snew', 'job-snew', name)
  await settle()
  assert.deepEqual([row(again).state, row(again).sessionId, spawnOf(again).progress], ['sent', 'snew', 'bound'])
  assert.equal(again.via.takeover.get('snew')?.enabled, true)
})

test('restart with a topic still to make and a port that hangs: the start does not wait for it', async (t) => {
  const w = await launched(t, { threads: heldThreads().threads })
  arrives(w, 'snew', ticketOf(w))
  await settle()
  const held = heldThreads()
  const again = await w.reopen({ threads: held.threads })
  await again.core.recover()
  await settle()
  assert.deepEqual(
    held.calls.map((call) => call.sessionId),
    ['snew'],
  )
  assert.deepEqual([row(again).state, spawnOf(again).progress], ['queued', 'arrived'])
})

test('a new session is named by the start of what was said, on one line, never as an option of the command', () => {
  const code = named(KEY, 1).slice(-8)
  assert.equal(
    named(KEY, 1, '修一下登录页的\n白屏问题，顺便看看为什么线上没有报警'),
    `修一下登录页的 白屏问题，顺便看看为什么 ${code}`,
  )
  assert.equal(named(KEY, 1, '--help 是什么'), `help 是什么 ${code}`)
  assert.equal(named(KEY, 1, ' '), `feishu ${code}`)
})
