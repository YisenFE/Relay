// The core seam for "中断" (M6 ticket 19, spec §4.3 "M6 的改动": `delivery.cancel`, "回合以中断结束时撤回"; §4.4 "事实
// 变化时": "回合被中断"; §7.5 "中断"): what the core decides in its transaction, each refusal taking nothing back; what
// an accepted cancel takes back before the adapter is asked; the adapter's answers after the commit; and the turn's
// interrupted end, which takes nothing back again for the turn the core interrupted, while Esc in the terminal does as
// before. Real SQLite in a temporary directory, the fake clock, the fake adapter through the kernel's tokens.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type {
  ActivityUpdate,
  AdapterAnswer,
  Cancelled,
  CancelRequest,
  CoreEvent,
  Inbound,
} from '../src/host/contract.ts'
import {
  AGENT,
  coreWorld,
  message,
  readySession,
  registration,
  settle,
  stateIn,
  type World,
  type WorldOptions,
} from './core-world.ts'

/** The turn running in s1. */
const TURN: ActivityUpdate = { state: 'busy', waitingFor: null, promptId: 'p1' }
/** How the turn p1 ends interrupted, as the adapter says it. */
const ABORTED: ActivityUpdate = { ...TURN, state: 'idle', ended: { interrupted: true, reason: 'aborted' } }
/** The messages nobody confirmed in the world `running` makes. */
const UNCONFIRMED = ['om_b', 'om_c']

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** The state of each of `keys`, with its reason. */
function where(w: World, keys: readonly string[]): [string, string, unknown][] {
  return keys.map((key) => [key, row(w, key).state, row(w, key).reason])
}

/** The inbound.state events the outlet got for `key`, as their states. */
function changes(w: World, key: string): string[] {
  return w.commits
    .flat()
    .flatMap((event: CoreEvent) => (event.hook === 'inbound.state' && event.key === key ? [event.state] : []))
}

/** The cancels the fake adapter was asked for. */
function cancels(w: World): CancelRequest[] {
  return w.asked.filter((request): request is CancelRequest => request.op === 'cancel')
}

/** The events of the commits since `from`, but the inbound.state ones. */
function others(w: World, from: number): CoreEvent[] {
  return w.commits
    .slice(from)
    .flat()
    .filter((event) => event.hook !== 'inbound.state')
}

/** Claims `key` in `topic`, and returns where it went. */
async function claim(w: World, key: string, topic: string): Promise<string> {
  const claimed = await w.via.inbound.claim(message(w, key, topic))
  assert.ok(claimed.outcome === 'first', JSON.stringify(claimed))
  return claimed.state
}

/**
 * Session s1 ready, its holder answering, running the turn p1; om_a confirmed (`submitting`), om_b and om_c handed out
 * behind it (`sent`). Returns the world and the topic.
 */
async function running(
  t: Parameters<typeof coreWorld>[0],
  options: WorldOptions = {},
): Promise<{ w: World; topic: string }> {
  const w = await coreWorld(t, options)
  const topic = await readySession(w)
  w.via.sessions.setHolding('s1', 'answering')
  w.via.sessions.setState('s1', TURN)
  for (const key of ['om_a', ...UNCONFIRMED]) {
    assert.equal(await claim(w, key, topic), 'sent', key)
    w.clock.advance(1)
  }
  assert.deepEqual(w.via.delivery.confirm('om_a~1', 'instance-1', true), { decision: 'execute' })
  await settle()
  return { w, topic }
}

/** The world `running` makes, with the fake adapter answering a cancel with `answer`; the rows as it was asked. */
async function answered(
  t: Parameters<typeof coreWorld>[0],
  answer: (request: CancelRequest) => AdapterAnswer,
): Promise<{ w: World; topic: string; asked: [string, string][] }> {
  const asked: [string, string][] = []
  const seen: { w?: World } = {}
  const cancel = (request: CancelRequest): AdapterAnswer => {
    assert.ok(seen.w)
    for (const key of UNCONFIRMED) asked.push([key, String(stateIn(seen.w.db, key))])
    return answer(request)
  }
  const made = await running(t, { cancel })
  seen.w = made.w
  return { ...made, asked }
}

/** om_b and om_c, rejected as the turn was interrupted. */
const TAKEN_BACK = UNCONFIRMED.map((key) => [key, 'rejected', { code: 'interrupted' }])

// --- accepted ------------------------------------------------------------------------------------------------------

test('cancel accepted: sent; what nobody confirmed is rejected "interrupted" and committed before the adapter is asked to cancel the turn; the confirmed one stays', async (t) => {
  const { w, asked } = await answered(t, () => true)
  const from = w.commits.length
  assert.deepEqual(await w.via.delivery.cancel('s1', 'p1'), { outcome: 'sent' })
  assert.deepEqual(asked, [
    ['om_b', 'rejected'],
    ['om_c', 'rejected'],
  ])
  assert.deepEqual(cancels(w), [{ op: 'cancel', sessionId: 's1', promptId: 'p1' }])
  assert.deepEqual(where(w, UNCONFIRMED), TAKEN_BACK)
  assert.equal(row(w, 'om_a').state, 'submitting')
  assert.deepEqual(w.via.delivery.listable('s1'), [])
  const events = w.commits.slice(from).flat()
  assert.deepEqual(
    events.flatMap((event) => (event.hook === 'inbound.state' ? [[event.key, event.state, event.reason]] : [])),
    TAKEN_BACK,
  )
  assert.deepEqual(others(w, from), [], 'no turn ended yet: the core waits for no done')
})

test('cancel accepted: the turn’s interrupted end that follows takes nothing back again, so a message sent after the press stays; turn.completed is raised', async (t) => {
  const { w, topic } = await running(t)
  assert.deepEqual(await w.via.delivery.cancel('s1', 'p1'), { outcome: 'sent' })
  assert.equal(await claim(w, 'om_d', topic), 'sent')
  w.via.sessions.setState('s1', { ...TURN, state: 'waiting', waitingFor: 'permission' })
  const from = w.commits.length
  w.via.sessions.setState('s1', ABORTED)
  assert.equal(row(w, 'om_d').state, 'sent', 'the record holds while the activity names the same turn')
  assert.deepEqual(others(w, from), [
    { hook: 'session.state', sessionId: 's1', state: 'idle', waitingFor: null, promptId: 'p1' },
    { hook: 'turn.completed', sessionId: 's1', promptId: 'p1', ended: ABORTED.ended },
  ])
  assert.equal(w.commits.slice(from).flat().length, 2, 'no inbound.state')
})

test('cancel accepted, then another prompt id is written: the record goes, so the turn p1 ending interrupted later takes back what nobody confirmed', async (t) => {
  const { w, topic } = await running(t)
  assert.deepEqual(await w.via.delivery.cancel('s1', 'p1'), { outcome: 'sent' })
  w.via.sessions.setState('s1', { ...TURN, promptId: 'p2' })
  w.via.sessions.setState('s1', TURN)
  assert.equal(await claim(w, 'om_d', topic), 'sent')
  w.via.sessions.setState('s1', ABORTED)
  assert.deepEqual(row(w, 'om_d').reason, { code: 'interrupted' })
  assert.equal(row(w, 'om_d').state, 'rejected')
})

// --- Esc in the terminal -------------------------------------------------------------------------------------------

test('runNow: the turn is interrupted for the message the terminal has, and nothing is taken back, then or at the turn’s end', async (t) => {
  const { w } = await answered(t, () => true)
  assert.deepEqual(await w.via.delivery.runNow('om_a', 1), { outcome: 'sent' })
  assert.deepEqual(cancels(w), [{ op: 'cancel', sessionId: 's1', promptId: 'p1' }])
  w.via.sessions.setState('s1', ABORTED)
  await settle()
  assert.deepEqual(
    ['om_a', ...UNCONFIRMED].map((key) => row(w, key).state),
    ['submitting', 'sent', 'sent'],
  )
})

test('runNow: ended, with the adapter not asked, for a message the terminal does not have, another attempt of it, and once no turn runs', async (t) => {
  const { w } = await answered(t, () => true)
  assert.deepEqual(await w.via.delivery.runNow('om_b', 1), { outcome: 'ended' })
  assert.deepEqual(await w.via.delivery.runNow('om_a', 2), { outcome: 'ended' })
  w.via.sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: null })
  assert.deepEqual(await w.via.delivery.runNow('om_a', 1), { outcome: 'ended' })
  assert.deepEqual(cancels(w), [])
})

test('Esc: a turn the core did not interrupt ends interrupted: what nobody confirmed is rejected "interrupted", as before', async (t) => {
  const { w } = await running(t)
  w.via.sessions.setState('s1', ABORTED)
  assert.deepEqual(where(w, UNCONFIRMED), TAKEN_BACK)
  assert.deepEqual(cancels(w), [])
})

test('Esc after the core interrupted an earlier turn: the next turn ending interrupted takes back what nobody confirmed', async (t) => {
  const { w, topic } = await running(t)
  await w.via.delivery.cancel('s1', 'p1')
  w.via.sessions.setState('s1', ABORTED)
  w.via.sessions.setState('s1', { ...TURN, promptId: 'p2' })
  assert.equal(await claim(w, 'om_d', topic), 'sent')
  w.via.sessions.setState('s1', { ...ABORTED, promptId: 'p2' })
  assert.deepEqual(where(w, ['om_d']), [['om_d', 'rejected', { code: 'interrupted' }]])
})

// --- not accepted in the transaction: nothing is taken back, the adapter is not asked ------------------------------

/** s1 detaches and attaches again: what its holder said, its activity and whether it answers, went with it. */
function reattached(w: World): void {
  w.via.sessions.setLiveness('s1', 'detached')
  w.via.sessions.setLiveness('s1', 'attached')
}

/** What the core answers when it does not accept the cancel, and how the world `running` made comes to that. */
const NOT_ACCEPTED: readonly [what: string, change: (w: World) => void, promptId: string, answer: Cancelled][] = [
  ['没登记', () => undefined, 'p1', { outcome: 'ended' }],
  [
    '没接管',
    (w) => w.via.takeover.set('s1', false, 'test'),
    'p1',
    { outcome: 'refused', reason: { code: 'not-taken-over' } },
  ],
  ['没绑定', (w) => w.via.bindings.unbind('s1'), 'p1', { outcome: 'refused', reason: { code: 'unbound' } }],
  ['被遗忘', (w) => w.via.sessions.forget('s1'), 'p1', { outcome: 'refused', reason: { code: 'forgotten' } }],
  [
    '活动为空',
    (w) => {
      reattached(w)
      w.via.sessions.setHolding('s1', 'answering')
    },
    'p1',
    { outcome: 'unreachable', reason: 'nobody said yet what session s1 is doing' },
  ],
  ['回合对不上', () => undefined, 'p0', { outcome: 'ended' }],
  [
    '适配插件不在',
    (w) => {
      w.core.adapterChanged(AGENT, false)
    },
    'p1',
    { outcome: 'unreachable', reason: `the adapter of ${AGENT} is not running` },
  ],
  [
    '没报上',
    (w) => {
      w.core.adapterChanged(AGENT, false)
      w.core.adapterChanged(AGENT, true)
    },
    'p1',
    { outcome: 'unreachable', reason: `the adapter of ${AGENT} has not reported session s1 yet` },
  ],
  [
    '交接中',
    (w) => w.via.sessions.setHolding('s1', 'handover'),
    'p1',
    { outcome: 'unreachable', reason: 'the holder of session s1 is not answering (handover)' },
  ],
  [
    '没有响应',
    (w) => w.via.sessions.setHolding('s1', 'silent'),
    'p1',
    { outcome: 'unreachable', reason: 'the holder of session s1 is not answering (silent)' },
  ],
  [
    '没人报过持有者答不答',
    (w) => {
      reattached(w)
      w.via.sessions.setState('s1', TURN)
    },
    'p1',
    { outcome: 'unreachable', reason: 'the holder of session s1 is not answering (not reported)' },
  ],
  [
    '没接管又交接中：先判接管',
    (w) => {
      w.via.sessions.setHolding('s1', 'handover')
      w.via.takeover.set('s1', false, 'test')
    },
    'p1',
    { outcome: 'refused', reason: { code: 'not-taken-over' } },
  ],
  ['回合对不上又交接中：先判回合', (w) => w.via.sessions.setHolding('s1', 'handover'), 'p0', { outcome: 'ended' }],
]

for (const [what, change, promptId, answer] of NOT_ACCEPTED)
  test(`cancel not accepted, ${what}: ${answer.outcome}; nothing is taken back, and the adapter is not asked`, async (t) => {
    const { w } = await running(t)
    change(w)
    const before = where(w, UNCONFIRMED)
    const from = w.commits.length
    const session = what === '没登记' ? 'nobody' : 's1'
    assert.deepEqual(await w.via.delivery.cancel(session, promptId), answer)
    assert.deepEqual(where(w, UNCONFIRMED), before)
    assert.deepEqual(w.commits.slice(from), [], 'nothing committed')
    assert.deepEqual(cancels(w), [])
  })

// --- after the commit: what the adapter answers --------------------------------------------------------------------

test('cancel accepted, and the turn ended before the adapter got it ({ ended: true }): ended; what nobody confirmed stays taken back', async (t) => {
  const { w } = await answered(t, () => ({ ended: true }))
  assert.deepEqual(await w.via.delivery.cancel('s1', 'p1'), { outcome: 'ended' })
  assert.deepEqual(where(w, UNCONFIRMED), TAKEN_BACK)
})

/** What the fake adapter does with a cancel after the commit, and what the core answers then. */
const UNREACHED: readonly [what: string, answer: (request: CancelRequest) => AdapterAnswer, reason: string][] = [
  ['{ failed }', () => ({ failed: 'the holder left' }), 'the holder left'],
  [
    'throws',
    () => {
      throw new Error('the adapter broke')
    },
    'fake-adapter failed in agent.adapter @ root: the adapter broke',
  ],
  ['a launch ticket', () => ({ ticket: 'job-x' }), `the adapter of ${AGENT} answered a cancel with {"ticket":"job-x"}`],
]

for (const [what, answer, reason] of UNREACHED)
  test(`cancel accepted, and the adapter answers ${what}: unreachable, saying why; what nobody confirmed stays taken back`, async (t) => {
    const { w } = await answered(t, answer)
    assert.deepEqual(await w.via.delivery.cancel('s1', 'p1'), { outcome: 'unreachable', reason })
    assert.deepEqual(where(w, UNCONFIRMED), TAKEN_BACK)
  })

test('cancel accepted for a session whose agent no adapter answers: unreachable, saying so; what nobody confirmed stays taken back', async (t) => {
  const w = await coreWorld(t)
  const agent = 'other-agent'
  w.core.adapterChanged(agent, true)
  w.via.sessions.upsert({ ...registration('s9'), agent })
  w.via.sessions.setLiveness('s9', 'attached')
  w.via.takeover.set('s9', true, 'test')
  const topic = (await w.via.bindings.ensure('s9')).threadId
  w.via.sessions.setHolding('s9', 'answering')
  w.via.sessions.setState('s9', TURN)
  assert.equal(await claim(w, 'om_b', topic), 'sent')
  assert.deepEqual(await w.via.delivery.cancel('s9', 'p1'), {
    outcome: 'unreachable',
    reason: `no agent adapter answers for ${agent}`,
  })
  assert.deepEqual(where(w, ['om_b']), [['om_b', 'rejected', { code: 'interrupted' }]])
})

// --- messages still being routed as what nobody confirmed is taken back --------------------------------------------

/** 中断 pressed on the turn p1, accepted. */
async function pressed(w: World): Promise<void> {
  assert.deepEqual(await w.via.delivery.cancel('s1', 'p1'), { outcome: 'sent' })
}

/** Esc in the terminal: the turn p1 ends interrupted. */
function escaped(w: World): void {
  w.via.sessions.setState('s1', ABORTED)
}

for (const [how, interrupt, final] of [
  ['中断 pressed', pressed, { movesSession: false }],
  ['Esc in the terminal', escaped, { movesSession: false }],
  ['中断 pressed, the command then refused by the adapter,', pressed, { refuse: 'no such command' }],
] as const)
  test(`${how} while a slash command sent before it is still being classified: once classified it is rejected "interrupted" as what was behind it, never handed out; one whose route starts after is sent`, async (t) => {
    let answer: ((value: AdapterAnswer) => void) | undefined
    const classify = (): Promise<AdapterAnswer> =>
      new Promise((resolve) => {
        answer = resolve
      })
    const w = await coreWorld(t, { classify })
    const topic = await readySession(w)
    w.via.sessions.setHolding('s1', 'answering')
    w.via.sessions.setState('s1', TURN)
    const slash = w.via.inbound.claim(message(w, 'om_s', topic, { text: '/model' }))
    await settle()
    w.clock.advance(1)
    assert.equal(await claim(w, 'om_m', topic), 'queued', 'behind the slash command being classified')
    await interrupt(w)
    assert.deepEqual(where(w, ['om_m']), [['om_m', 'rejected', { code: 'interrupted' }]])
    assert.equal(row(w, 'om_s').state, 'received')
    assert.ok(answer, 'the slash command is being classified')
    answer(final)
    await slash
    assert.deepEqual(where(w, ['om_s']), [['om_s', 'rejected', { code: 'interrupted' }]])
    assert.equal(row(w, 'om_s').sessionId, 's1')
    assert.deepEqual(changes(w, 'om_s'), ['received', 'rejected'], 'never sent')
    w.via.sessions.setState('s1', { ...TURN, promptId: 'p2' })
    assert.equal(await claim(w, 'om_n', topic), 'sent', 'routed after the interrupt')
  })
