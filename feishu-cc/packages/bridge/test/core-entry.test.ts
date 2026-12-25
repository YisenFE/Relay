// The core seam for the entry (ticket 33, spec §4.4 "入口" steps 1 to 3 and the routing of a topic's message): the
// allowlist, the idempotency key, repeated clicks, the path (its two rules M5 ticket 30's), the kind, the routing
// skeleton through interception, and the decision entry. Each call goes through the kernel tokens, as the fake adapter plugin makes it. The decision's rows
// are ticket 35's (test/core-decide.test.ts, test/core-waits.test.ts).

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { type Decide, decide, type Facts, type Moment } from '../src/core/decide.ts'
import { AGE_LIMIT_MS, CLICK_REPEAT_MS, CONNECT_MARGIN_MS, kindOf, pathOf } from '../src/core/inbound.ts'
import { type CardAction, type CardAnswer, host, type Json } from '../src/host/contract.ts'
import { AGENT, CONNECTED_AT, coreWorld, message, readySession, registration, SENDER, states } from './core-world.ts'

const START = Date.UTC(2026, 11, 9, 8, 0, 0)

test('a message in the topic of a bound, taken over, attached session: first seen, sent, the adapter told, listed by key and attempt', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const claimed = await w.via.inbound.claim(message(w, 'om_1', topic))
  assert.deepEqual(claimed, { outcome: 'first', state: 'sent' })
  assert.deepEqual(w.asked, [{ op: 'listableChanged', sessionId: 's1' }])
  assert.deepEqual(w.via.delivery.listable('s1'), [
    { id: 'om_1~1', key: 'om_1', attempt: 1, kind: 'prompt', text: 'text of om_1' },
  ])
  const row = w.via.inbound.get('om_1')
  assert.equal(row?.sessionId, 's1')
  assert.equal(row.threadId, topic)
  assert.equal(row.path, 'live')
  assert.equal(row.createTime, START)
  assert.deepEqual(w.via.inbound.list('s1', 'sent'), [row])
  assert.deepEqual(w.via.inbound.list('s1', 'queued'), [])
})

test('each message taken in is logged once, after its routing, with its text as content; a repeat and a refusal are not', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await w.via.inbound.claim(message(w, 'om_1', topic))
  await w.via.inbound.claim(message(w, 'om_2', topic, { sender: 'ou_stranger' }))
  assert.deepEqual(w.claims, [
    { detail: { key: 'om_1', threadId: topic, state: 'sent' }, content: { text: 'text of om_1' } },
  ])
})

test('listable gives the session’s sent messages by create_time, and by message id when the times are equal', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_c', topic, { createTime: START + 10 }))
  await w.via.inbound.claim(message(w, 'om_b', topic, { createTime: START }))
  await w.via.inbound.claim(message(w, 'om_a', topic, { createTime: START + 10 }))
  const other = await readySession(w, 's2')
  await w.via.inbound.claim(message(w, 'om_0', other, { createTime: START - 10 }))
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.id),
    ['om_b~1', 'om_a~1', 'om_c~1'],
  )
  assert.deepEqual(
    w.via.delivery.listable('s2').map((listed) => listed.id),
    ['om_0~1'],
  )
})

test('the same message id claimed again: not first seen, where it stands now, no second row and no event', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  const commits = w.commits.length
  const again = await w.via.inbound.claim(message(w, 'om_1', topic, { text: 'pushed again', createTime: START + 99 }))
  assert.deepEqual(again, { outcome: 'seen', state: 'sent' })
  assert.equal(w.db.prepare('SELECT count(*) AS n FROM inbound').get()?.['n'], 1)
  assert.equal(w.via.inbound.get('om_1')?.text, 'text of om_1', 'the row is as first registered')
  assert.equal(w.commits.length, commits)
  assert.equal(w.asked.length, 1)
})

test('a sender not on security.allowlist is only logged: nothing is registered, and the allowlist in effect is read each time', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const commits = w.commits.length
  const refused = await w.via.inbound.claim(message(w, 'om_1', topic, { sender: 'ou_stranger' }))
  assert.deepEqual(refused, { outcome: 'refused' })
  assert.equal(w.via.inbound.get('om_1'), undefined)
  assert.equal(w.commits.length, commits)
  assert.deepEqual(w.logs, [
    { level: 'info', event: 'inbound.refused', extra: { detail: { messageId: 'om_1', sender: 'ou_stranger' } } },
  ])
  w.config = { ...w.config, security: { allowlist: ['ou_stranger'], dirs: ['/'] } }
  assert.equal((await w.via.inbound.claim(message(w, 'om_1', topic, { sender: 'ou_stranger' }))).outcome, 'first')
})

/** What the handler of `takeover.on` answers to a click on the button of `value`: a toast that names it. */
function answer(value: Json): CardAnswer {
  return { toast: { kind: 'success', text: `took over ${JSON.stringify(value)}` } }
}

/** A plugin that handles the card actions `takeover.on`, recording each click and answering what it was given. */
function cardsPlugin(clicks: CardAction[]) {
  return host.plugin({
    name: 'cards',
    version: '1.0.0',
    'card.action': {
      'takeover.on': (action: CardAction) => {
        clicks.push(action)
        return answer(action.value)
      },
    },
  })
}

function click(more: Partial<CardAction> = {}): CardAction {
  return { operator: SENDER, cardId: 'om_card', action: 'takeover.on', value: { session: 's1' }, ...more }
}

test('a card click by an operator not on the allowlist answers unauthorized and does not call card.action', async (t) => {
  const clicks: CardAction[] = []
  const w = await coreWorld(t, { plugins: [cardsPlugin(clicks)] })
  assert.deepEqual(await w.via.inbound.click(click({ operator: 'ou_stranger' })), { outcome: 'unauthorized' })
  assert.deepEqual(clicks, [])
  assert.deepEqual(w.logs, [
    {
      level: 'info',
      event: 'inbound.click-refused',
      extra: { detail: { cardId: 'om_card', operator: 'ou_stranger' } },
    },
  ])
})

test('the same button of the same card twice within 10 s calls card.action once; after 10 s it is called again', async (t) => {
  const clicks: CardAction[] = []
  const w = await coreWorld(t, { plugins: [cardsPlugin(clicks)] })
  assert.deepEqual(await w.via.inbound.click(click()), { outcome: 'handled', result: answer({ session: 's1' }) })
  w.clock.advance(CLICK_REPEAT_MS - 1)
  assert.deepEqual(await w.via.inbound.click(click()), { outcome: 'duplicate' })
  assert.equal(clicks.length, 1)
  assert.equal((await w.via.inbound.click(click({ value: { session: 's2' } }))).outcome, 'handled', 'another button')
  assert.equal((await w.via.inbound.click(click({ cardId: 'om_other' }))).outcome, 'handled', 'another card')
  w.clock.advance(1)
  assert.equal((await w.via.inbound.click(click())).outcome, 'handled', '10 s after the click handled')
  assert.equal(clicks.length, 4)
})

test('a message created 2 s after its connection came up is live; one a millisecond sooner is catchup, before-connect, and discarded: in a bound topic its session kept, for its notice; in the main chat with none; its log line says why and how old it was', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const connectedAt = START - 5000
  const on = (key: string, threadId: string | null, createTime: number) =>
    w.via.inbound.claim(message(w, key, threadId, { connectedAt, createTime }))
  assert.deepEqual(await on('om_early', topic, connectedAt + CONNECT_MARGIN_MS - 1), {
    outcome: 'first',
    state: 'discarded',
  })
  assert.equal(w.via.inbound.get('om_early')?.path, 'catchup')
  assert.equal(
    w.via.inbound.get('om_early')?.sessionId,
    's1',
    'its topic is bound: the session is kept, for its notice',
  )
  assert.deepEqual(await on('om_early_main', null, connectedAt + CONNECT_MARGIN_MS - 1), {
    outcome: 'first',
    state: 'discarded',
  })
  assert.equal(w.via.inbound.get('om_early_main')?.sessionId, null)
  assert.deepEqual(await on('om_on_time', topic, connectedAt + CONNECT_MARGIN_MS), { outcome: 'first', state: 'sent' })
  assert.equal(w.via.inbound.get('om_on_time')?.path, 'live')
  assert.deepEqual(states(w), [
    ['om_early', 'received'],
    ['om_early', 'discarded'],
    ['om_early_main', 'received'],
    ['om_early_main', 'discarded'],
    ['om_on_time', 'received'],
    ['om_on_time', 'sent'],
  ])
  const offline = { path: 'catchup', reason: 'before-connect', ageMs: 3001 }
  assert.deepEqual(
    w.claims.map((extra) => extra?.detail),
    [
      { key: 'om_early', threadId: topic, state: 'discarded', ...offline },
      { key: 'om_early_main', threadId: null, state: 'discarded', ...offline },
      { key: 'om_on_time', threadId: topic, state: 'sent' },
    ],
  )
})

test('a message 10 s old as the core takes it in is live; one a millisecond older is catchup, aged, its age in the log line', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const ten = await w.via.inbound.claim(message(w, 'om_ten', topic, { createTime: START - AGE_LIMIT_MS }))
  assert.deepEqual(ten, { outcome: 'first', state: 'sent' })
  const older = await w.via.inbound.claim(message(w, 'om_older', topic, { createTime: START - AGE_LIMIT_MS - 1 }))
  assert.deepEqual(older, { outcome: 'first', state: 'discarded' })
  assert.deepEqual(
    ['om_ten', 'om_older'].map((key) => w.via.inbound.get(key)?.path),
    ['live', 'catchup'],
  )
  assert.deepEqual(
    w.claims.map((extra) => extra?.detail),
    [
      { key: 'om_ten', threadId: topic, state: 'sent' },
      { key: 'om_older', threadId: topic, state: 'discarded', path: 'catchup', reason: 'aged', ageMs: 10_001 },
    ],
  )
})

test('a message created before its connection came up and old too is catchup for before-connect, the rule checked first; pathOf says so, at the given moment', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  const both = message(w, 'om_both', topic, { createTime: CONNECTED_AT - 1 })
  assert.deepEqual(await w.via.inbound.claim(both), { outcome: 'first', state: 'discarded' })
  const ageMs = START - CONNECTED_AT + 1
  assert.deepEqual(w.claims.at(-1)?.detail, {
    key: 'om_both',
    threadId: topic,
    state: 'discarded',
    path: 'catchup',
    reason: 'before-connect',
    ageMs,
  })
  assert.deepEqual(pathOf(both, START), { path: 'catchup', reason: 'before-connect', ageMs })
  assert.deepEqual(pathOf(both, CONNECTED_AT + 1), { path: 'catchup', reason: 'before-connect', ageMs: 2 })
  const later = { ...both, createTime: CONNECTED_AT + CONNECT_MARGIN_MS }
  assert.deepEqual(pathOf(later, later.createTime + AGE_LIMIT_MS), { path: 'live' })
  assert.deepEqual(pathOf(later, later.createTime + AGE_LIMIT_MS + 1), {
    path: 'catchup',
    reason: 'aged',
    ageMs: 10_001,
  })
})

test('a topic’s message starting with / is a slash command, any other a prompt; in the main chat one is a text command', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_slash', topic, { text: '/compact now' }))
  await w.via.inbound.claim(message(w, 'om_prompt', topic, { text: 'not /a command', createTime: START + 1 }))
  assert.equal(w.via.inbound.get('om_slash')?.kind, 'slash')
  assert.equal(w.via.inbound.get('om_prompt')?.kind, 'prompt')
  assert.deepEqual(
    w.via.delivery.listable('s1').map((listed) => listed.kind),
    ['slash', 'prompt'],
  )
  assert.equal(kindOf(message(w, 'x', null, { text: '/list' })), 'chat_command')
  assert.equal(kindOf(message(w, 'x', null, { text: 'hello' })), 'prompt')
})

test('only / and a name is a slash command: a path, // and a lone / are prompts, in a topic and in the main chat', async (t) => {
  const w = await coreWorld(t)
  const kinds = (text: string) => ['omt_s1', null].map((thread) => kindOf(message(w, 'x', thread, { text })))
  for (const text of ['/compact now', '/a', '/plugin:do-it', '/mcp__x__y\nmore'])
    assert.deepEqual(kinds(text), ['slash', 'chat_command'], text)
  for (const text of ['/Users/a/b.txt 帮我看看', '//compact', '/', '/ x', '/1', '/列表', ' /compact'])
    assert.deepEqual(kinds(text), ['prompt', 'prompt'], text)
})

test('a main-chat message, or one in a topic no session is bound to, is on no session and asks no adapter (ticket 38 routes them, test/core-main-chat.test.ts)', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_main', null)), { outcome: 'first', state: 'awaiting_pick' })
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_loose', 'omt_unbound')), {
    outcome: 'first',
    state: 'awaiting_pick',
  })
  assert.equal(w.via.inbound.get('om_loose')?.sessionId, null)
  assert.deepEqual(w.asked, [])
})

test('a message on no session goes through the decision once, as arriving, with the facts of no session: nothing known of it, not reported, taken over or bound, nothing ahead or holding it back', async (t) => {
  const seen: [Facts, Moment][] = []
  const watching: Decide = (facts, moment) => {
    seen.push([facts, moment])
    return decide(facts, moment)
  }
  const w = await coreWorld(t, { decide: watching })
  await readySession(w)
  const before = seen.length
  await w.via.inbound.claim(message(w, 'om_main', null))
  const none = {
    path: 'live',
    liveness: null,
    forgotten: false,
    reported: false,
    takenOver: false,
    bound: false,
    activity: null,
    waitingFor: null,
    ahead: false,
    holding: null,
    behindMove: null,
    now: w.clock.now(),
  } as const
  assert.deepEqual(seen.slice(before), [[none, 'arrival']])
})

test('a message in the topic of a session not taken over is rejected, saying so, and interception is not asked', async (t) => {
  const asked: string[] = []
  const w = await coreWorld(t, { plugins: [interceptor(asked)] })
  const topic = await readySession(w)
  w.via.takeover.set('s1', false, 'test')
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'rejected' })
  const row = w.via.inbound.get('om_1')
  assert.deepEqual([row?.sessionId, row?.reason], ['s1', { code: 'not-taken-over' }])
  assert.deepEqual(asked, [])
  assert.deepEqual(w.commits.flat().at(-1), {
    hook: 'inbound.state',
    key: 'om_1',
    sessionId: 's1',
    state: 'rejected',
    attempt: 1,
    reason: { code: 'not-taken-over' },
    replay: false,
  })
})

/** Rewrites every draft by appending " [rewritten]", and vetoes one that says "forbidden"; records what it was asked. */
function interceptor(asked: string[]) {
  return host.plugin({
    name: 'interceptor',
    version: '1.0.0',
    'inbound.rewrite': (draft, context) => {
      asked.push(`rewrite ${context.key} ${String(context.sessionId)} ${context.kind}: ${draft.text}`)
      return { text: `${draft.text} [rewritten]` }
    },
    'inbound.veto': (draft, context) => {
      asked.push(`veto ${context.key}: ${draft.text}`)
      return draft.text.includes('forbidden') ? 'forbidden words' : undefined
    },
  })
}

test('a taken-over session’s message goes through inbound.rewrite, then inbound.veto with the rewritten draft; the rewritten text is listed', async (t) => {
  const asked: string[] = []
  const w = await coreWorld(t, { plugins: [interceptor(asked)] })
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic, { text: 'hello' }))
  assert.deepEqual(asked, ['rewrite om_1 s1 prompt: hello', 'veto om_1: hello [rewritten]'])
  assert.equal(w.via.delivery.listable('s1')[0]?.text, 'hello [rewritten]')
  const row = w.via.inbound.get('om_1')
  assert.deepEqual([row?.text, row?.sendText], ['hello', 'hello [rewritten]'])
})

test('a message inbound.rewrite empties is listed empty, never with the text it came with', async (t) => {
  const emptying = host.plugin({ name: 'emptying', version: '1.0.0', 'inbound.rewrite': () => ({ text: '' }) })
  const w = await coreWorld(t, { plugins: [emptying] })
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic, { text: 'a secret' }))
  assert.equal(w.via.delivery.listable('s1')[0]?.text, '')
})

test('a message a plugin vetoes through inbound.veto is rejected, with the plugin’s reason, and not listed', async (t) => {
  const w = await coreWorld(t, { plugins: [interceptor([])] })
  const topic = await readySession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic, { text: 'forbidden' })), {
    outcome: 'first',
    state: 'rejected',
  })
  assert.deepEqual(w.via.inbound.get('om_1')?.reason, { code: 'vetoed', text: 'forbidden words' })
  assert.deepEqual(w.via.delivery.listable('s1'), [])
  assert.deepEqual(w.asked, [])
})

test('a topic’s message goes through the decision with the facts of the moment, before interception and after; what it decides is where the message goes', async (t) => {
  const seen: [Facts, Moment][] = []
  const watching: Decide = (facts, moment) => {
    seen.push([facts, moment])
    return decide(facts, moment)
  }
  const w = await coreWorld(t, { decide: watching })
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.via.sessions.setLiveness('s1', 'detached')
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_2', topic)), { outcome: 'first', state: 'queued' })
  const session = {
    path: 'live',
    forgotten: false,
    reported: true,
    takenOver: true,
    bound: true,
    activity: null,
    waitingFor: null,
    holding: null,
    behindMove: null,
    now: w.clock.now(),
  } as const
  const attached = { ...session, liveness: 'attached', ahead: false } as const
  const detached = { ...session, liveness: 'detached', ahead: true } as const
  assert.deepEqual(seen, [
    [attached, 'arrival'],
    [attached, 'arrival'],
    [detached, 'arrival'],
    [detached, 'arrival'],
  ])
  assert.deepEqual(
    w.asked,
    [
      { op: 'listableChanged', sessionId: 's1' },
      { op: 'resume', sessionId: 's1' },
    ],
    'a queued message tells the adapter nothing about what it may list',
  )
  assert.deepEqual(
    w.via.delivery.queue('s1').map((row) => [row.key, row.state]),
    [
      ['om_1', 'queued'],
      ['om_2', 'queued'],
    ],
    'om_1, sent, went back to queued as the session detached (ticket 36)',
  )
  const replaced = await coreWorld(t, {
    decide: () => ({ rule: 'busy', state: 'rejected', reason: { code: 'blocked' } }),
  })
  const other = await readySession(replaced)
  assert.deepEqual(await replaced.via.inbound.claim(message(replaced, 'om_1', other)), {
    outcome: 'first',
    state: 'rejected',
  })
})

test('the facts are read again after interception: a session detached while inbound.rewrite ran is queued, not sent', async (t) => {
  let detach: () => void = () => undefined
  const slow = host.plugin({
    name: 'slow-rewrite',
    version: '1.0.0',
    'inbound.rewrite': async (draft) => {
      detach()
      await Promise.resolve()
      return draft
    },
  })
  const w = await coreWorld(t, { plugins: [slow] })
  const topic = await readySession(w)
  detach = () => {
    w.via.sessions.setLiveness('s1', 'detached')
  }
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'queued' })
})

test('an adapter that does not answer for the agent, or throws, is logged; the message is sent all the same', async (t) => {
  const throwing = host.plugin({
    name: 'throwing-adapter',
    version: '1.0.0',
    'agent.adapter': {
      broken: (): true => {
        throw new Error('adapter broke')
      },
    },
  })
  const w = await coreWorld(t, { plugins: [throwing] })
  w.via.sessions.upsert({ ...registration('s-none'), agent: 'nobody' })
  w.via.sessions.upsert({ ...registration('s-broken'), agent: 'broken' })
  // The host says both run: one whose handler answers nothing for its agent, and one whose handler throws.
  w.core.adapterChanged('nobody', true)
  w.core.adapterChanged('broken', true)
  for (const sessionId of ['s-none', 's-broken']) {
    w.via.sessions.setLiveness(sessionId, 'attached')
    w.via.takeover.set(sessionId, true, 'test')
    await w.via.bindings.ensure(sessionId)
  }
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', 'omt_s-none')), { outcome: 'first', state: 'sent' })
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_2', 'omt_s-broken')), { outcome: 'first', state: 'sent' })
  assert.deepEqual(
    w.logs.map((line) => [line.level, line.event, line.extra?.session, line.extra?.detail]),
    [
      ['warn', 'delivery.no-adapter', 's-none', { agent: 'nobody' }],
      ['error', 'delivery.adapter-failed', 's-broken', { agent: 'broken' }],
    ],
  )
  assert.deepEqual(w.asked, [], `the ${AGENT} adapter was not asked about other agents' sessions`)
})
