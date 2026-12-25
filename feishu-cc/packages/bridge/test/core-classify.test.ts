// The core seam for classifying a slash command as it is routed (M6 ticket 18, spec §4.4 "路由（消息）" the paragraph
// after the table, §6.2 `classify`): once past interception and before the transaction that writes where it goes, the
// core asks the adapter of the session's agent (of the agent to open, on the open-session path) through
// `agent.adapter`; a refusal turns it away with the adapter's words and no "重新发送", a session move marks the row
// (`inbound.move = 'pending'`), and a call that throws, runs past its 10 seconds on the fake clock, is aborted or finds
// no handler turns it away with "重新发送". A prompt is never asked about, an offline one is discarded unasked, and
// "重新发送" asks again.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DISPATCH_LIMIT_MS } from '../src/host/dispatch.ts'
import {
  type AdapterAnswer,
  type AdapterRequest,
  type Claimed,
  host,
  type Inbound,
  type SpawnForm,
} from '../src/host/contract.ts'
import {
  AGENT,
  CONNECTED_AT,
  coreWorld,
  message,
  readySession,
  registration,
  settle,
  type World,
  type WorldOptions,
} from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

/** The agent kind of the second adapter, which a test disables. */
const OTHER = 'other-agent'

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** The row's `inbound.move`, read straight from the store (spec §4.2). */
function moveOf(w: World, key: string): unknown {
  return w.db.prepare('SELECT move FROM inbound WHERE key = ?').get(key)?.['move']
}

/** A world whose fake adapter classifies as `classify` says, with a session ready; returns it and the topic. */
async function ready(t: Hooks, classify: WorldOptions['classify'], more: WorldOptions = {}) {
  const w = await coreWorld(t, { ...(classify === undefined ? {} : { classify }), ...more })
  const topic = await readySession(w)
  return { w, topic }
}

/** A slash command `text` in `topic`, claimed as `key`; resolves to where it stands. */
async function slash(w: World, topic: string, key: string, text: string): Promise<string> {
  return stateOf(await w.via.inbound.claim(message(w, key, topic, { text })))
}

/** Where a claimed message stands; fails for one the allowlist refused. */
function stateOf(claimed: Claimed): string {
  assert.ok('state' in claimed, 'refused')
  return claimed.state
}

test('a slash command the adapter refuses is rejected with its words, agent-refused, and "重新发送" is not offered for it', async (t) => {
  const { w, topic } = await ready(t, () => ({ refuse: '不能从飞书发 /resume' }))
  assert.equal(await slash(w, topic, 'om_1', '/resume abc'), 'rejected')
  assert.deepEqual(w.classified, [{ op: 'classify', sessionId: 's1', text: '/resume abc' }])
  assert.deepEqual(row(w, 'om_1').reason, { code: 'agent-refused', text: '不能从飞书发 /resume' })
  assert.equal(moveOf(w, 'om_1'), null)
  assert.ok(!w.trail.includes('told s1'), 'not handed out')
  assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'changed' })
  assert.deepEqual([row(w, 'om_1').state, row(w, 'om_1').attempt], ['rejected', 1])
  assert.deepEqual(w.classified.length, 1, 'not asked again')
})

test('a slash command the adapter says moves the session is marked move = pending and goes on as decided; one that does not, no move', async (t) => {
  const { w, topic } = await ready(t, (request) => ({ movesSession: request.text.startsWith('/clear') }))
  assert.equal(await slash(w, topic, 'om_clear', '/clear'), 'sent')
  assert.equal(moveOf(w, 'om_clear'), 'pending')
  assert.equal(await slash(w, topic, 'om_model', '/model'), 'queued', 'behind the move (ticket 20)')
  assert.equal(moveOf(w, 'om_model'), null)
  assert.deepEqual(
    w.classified.map((asked) => asked.text),
    ['/clear', '/model'],
  )
  assert.deepEqual(
    w.via.delivery.queue('s1').map((queued) => queued.key),
    ['om_clear', 'om_model'],
  )
})

test('a slash command is classified by the text interception left it, and a vetoed one is never asked about', async (t) => {
  const interceptor = host.plugin({
    name: 'interceptor',
    version: '1.0.0',
    'inbound.rewrite': (draft: { text: string }) => ({ text: `${draft.text} now` }),
    'inbound.veto': (draft: { text: string }) => (draft.text.startsWith('/no') ? 'not this one' : undefined),
  })
  const { w, topic } = await ready(t, undefined, { plugins: [interceptor] })
  assert.equal(await slash(w, topic, 'om_1', '/compact'), 'sent')
  assert.equal(await slash(w, topic, 'om_2', '/no'), 'rejected')
  assert.deepEqual(w.classified, [{ op: 'classify', sessionId: 's1', text: '/compact now' }])
})

test('a prompt is never classified; a slash command sent while offline is discarded unasked', async (t) => {
  const { w, topic } = await ready(t, undefined)
  assert.equal(stateOf(await w.via.inbound.claim(message(w, 'om_hi', topic, { text: 'hello /clear' }))), 'sent')
  const offline = message(w, 'om_off', topic, { text: '/clear', createTime: CONNECTED_AT })
  assert.equal(stateOf(await w.via.inbound.claim(offline)), 'discarded')
  assert.deepEqual(w.classified, [])
  assert.deepEqual([moveOf(w, 'om_hi'), moveOf(w, 'om_off')], [null, null])
})

/** How a classification fails, and the kernel's code it fails with. */
const FAILURES = {
  throws: { classify: () => Promise.reject(new Error('the adapter broke')), code: 'HANDLER' },
  'times out': { classify: () => new Promise<AdapterAnswer>(() => undefined), code: 'TIMEOUT' },
} as const

for (const [failure, { classify, code }] of Object.entries(FAILURES)) {
  test(`classify ${failure}: the slash command is rejected, intercept-failed naming agent.adapter, and "重新发送" asks again`, async (t) => {
    let failing = true
    const { w, topic } = await ready(t, (request) =>
      failing ? classify() : { movesSession: request.text === '/clear' },
    )
    const claimed = slash(w, topic, 'om_1', '/clear')
    await settle()
    w.clock.advance(DISPATCH_LIMIT_MS)
    assert.equal(await claimed, 'rejected')
    const { reason } = row(w, 'om_1')
    assert.ok(reason?.code === 'intercept-failed', JSON.stringify(reason))
    assert.equal(reason.hook, 'agent.adapter')
    assert.match(reason.text, new RegExp(`^插件 fake-adapter 处理 agent.adapter 时.*（${code}）：`))
    assert.deepEqual(
      w.logs.filter((line) => line.event === 'inbound.classify-failed').map((line) => line.extra?.detail),
      [{ key: 'om_1', agent: AGENT }],
    )
    assert.equal(moveOf(w, 'om_1'), null)
    failing = false
    assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'done', state: 'sent' })
    assert.equal(w.classified.length, 2)
    assert.equal(moveOf(w, 'om_1'), 'pending')
  })
}

for (const [answer, said] of [
  [{ failed: 'confused' }, '{"failed":"confused"}'],
  [true, 'true'],
] as const)
  test(`classify answered with anything but a refusal or a session move (${said}): rejected, intercept-failed, saying what it answered`, async (t) => {
    const { w, topic } = await ready(t, () => answer)
    assert.equal(await slash(w, topic, 'om_1', '/clear'), 'rejected')
    assert.deepEqual(row(w, 'om_1').reason, {
      code: 'intercept-failed',
      hook: 'agent.adapter',
      text: `agent.adapter 的 classify 答的不是 refuse 或 movesSession：${said}`,
    })
  })

/** An adapter of OTHER that classifies as `classify` says: the one a test disables. */
function otherAdapter(classify: () => AdapterAnswer | Promise<AdapterAnswer>) {
  return host.plugin({
    name: 'other-adapter',
    version: '1.0.0',
    'agent.adapter': {
      [OTHER]: (request: AdapterRequest): AdapterAnswer | Promise<AdapterAnswer> =>
        request.op === 'classify' ? classify() : true,
    },
  })
}

/** Registers `sessionId` for OTHER, attached, taken over and bound; returns its topic. */
async function otherSession(w: World, sessionId: string): Promise<string> {
  w.via.sessions.upsert({ ...registration(sessionId), agent: OTHER })
  w.via.sessions.setLiveness(sessionId, 'attached')
  w.via.takeover.set(sessionId, true, 'test')
  w.core.adapterChanged(OTHER, true)
  return (await w.via.bindings.ensure(sessionId)).threadId
}

test('classify aborted, as its adapter is disabled past a drain of 0: rejected, intercept-failed (ABORTED)', async (t) => {
  const w = await coreWorld(t, { plugins: [otherAdapter(() => new Promise(() => undefined))], drainTimeoutMs: 0 })
  const topic = await otherSession(w, 's2')
  const claimed = slash(w, topic, 'om_1', '/clear')
  await settle()
  await w.kernel.disable('other-adapter')
  assert.equal(await claimed, 'rejected')
  const { reason } = row(w, 'om_1')
  assert.ok(reason?.code === 'intercept-failed', JSON.stringify(reason))
  assert.match(reason.text, /^插件 other-adapter 处理 agent.adapter 时被中止（ABORTED）：/)
})

test('no handler answers classify, its adapter disabled: rejected, agent-absent; once it is back, "重新发送" asks again and goes on', async (t) => {
  const w = await coreWorld(t, { plugins: [otherAdapter(() => ({ movesSession: true }))] })
  const topic = await otherSession(w, 's2')
  await w.kernel.disable('other-adapter')
  assert.equal(await slash(w, topic, 'om_1', '/clear'), 'rejected')
  assert.deepEqual(row(w, 'om_1').reason, { code: 'agent-absent' })
  assert.equal(moveOf(w, 'om_1'), null)
  await w.kernel.enable('other-adapter')
  assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'done', state: 'sent' })
  assert.equal(moveOf(w, 'om_1'), 'pending')
})

test('"重新发送" asks again and writes move again: pending on the first attempt, none on the second', async (t) => {
  const answers: AdapterAnswer[] = [{ movesSession: true }, { movesSession: false }]
  const { w, topic } = await ready(t, () => answers.shift() ?? assert.fail('asked a third time'))
  w.via.sessions.setLiveness('s1', 'blocked')
  assert.equal(await slash(w, topic, 'om_1', '/clear'), 'rejected')
  assert.deepEqual([row(w, 'om_1').reason, moveOf(w, 'om_1')], [{ code: 'blocked' }, 'pending'])
  w.via.sessions.setLiveness('s1', 'attached')
  assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'done', state: 'sent' })
  assert.deepEqual([row(w, 'om_1').attempt, moveOf(w, 'om_1')], [2, null])
  assert.equal(w.classified.length, 2)
})

function form(text: string): SpawnForm {
  return { cardId: 'om_form', messageId: null, path: 'new', agent: AGENT, cwd: '/home/u/work', text }
}

test('a form’s first message that is a slash command is classified by the agent to open, with no session: a move is marked, a refusal starts nothing', async (t) => {
  const moving = await coreWorld(t, { classify: () => ({ movesSession: true }) })
  await moving.via.inbound.claimSpawn(form('/clear'))
  assert.deepEqual(moving.classified, [{ op: 'classify', sessionId: null, text: '/clear' }])
  assert.deepEqual([row(moving, 'spawn:om_form').state, moveOf(moving, 'spawn:om_form')], ['queued', 'pending'])
  assert.equal(moving.launches.length, 1)
  const refusing = await coreWorld(t, { classify: () => ({ refuse: 'no' }) })
  await refusing.via.inbound.claimSpawn(form('/resume x'))
  assert.deepEqual(row(refusing, 'spawn:om_form').reason, { code: 'agent-refused', text: 'no' })
  assert.deepEqual(refusing.launches, [])
})
