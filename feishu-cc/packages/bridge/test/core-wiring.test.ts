// The core seam for what ticket 40 joins to the host's extension points (spec §5.2 "调用约定", §5.3, §5.4, §5.5 item
// 12): interception that throws, runs past its 10 seconds on the fake clock, or is aborted turns the message away, a
// topic's message and a form's first one alike; the keyed dispatch hooks answer handled, unhandled or failed and never
// reject; the core opens a session's scope before it hands the session a message and says when it no longer needs it
// (recorded on the core's scope port); `sessions.update` passes an update on and stores nothing; and an outlet that
// throws holds back none of its commit's effects.

import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { dispatchKeyed } from '../src/core/calls.ts'
import { Commits } from '../src/core/commits.ts'
import { Core } from '../src/core/core.ts'
import { Pairing } from '../src/core/pairing.ts'
import { WAITS } from '../src/core/waits.ts'
import { limitOf, REWRITE_LIMIT_MS } from '../src/core/calls.ts'
import { DISPATCH_LIMIT_MS } from '../src/host/dispatch.ts'
import {
  type CardAction,
  cardAction,
  type CardAnswer,
  type ChatCommand,
  commandChat,
  commandTerminal,
  type Dispatched,
  host,
  type Inbound,
  type MenuClick,
  menuClick,
  type SessionUpdate,
  type SpawnForm,
  type TerminalCommand,
} from '../src/host/contract.ts'
import {
  AGENT,
  coreWorld,
  fakeThreads,
  message,
  readySession,
  registration,
  SENDER,
  settle,
  type World,
} from './core-world.ts'

function row(w: World, key: string): Inbound {
  const found = w.via.inbound.get(key)
  assert.ok(found, `no row ${key}`)
  return found
}

/** A form opening a session for its first message (spec §4.4 "开会话路径"). */
function form(): SpawnForm {
  return { cardId: 'om_form', messageId: null, path: 'new', agent: AGENT, cwd: '/home/u/work', text: 'hello' }
}

type Intercepting = 'inbound.rewrite' | 'inbound.veto'
type Failure = 'throws' | 'times out' | 'is aborted'

/**
 * A plugin whose `hook` fails as `failure` says: throws, or never answers (until its call's signal aborts, which the
 * test brings about). The other interception hook passes the draft on.
 */
function failing(hook: Intercepting, failure: Failure) {
  const fail = (): Promise<never> => {
    if (failure === 'throws') return Promise.reject(new Error('the interceptor broke'))
    return new Promise<never>(() => undefined)
  }
  if (hook === 'inbound.rewrite') return host.plugin({ name: 'interceptor', version: '1.0.0', 'inbound.rewrite': fail })
  return host.plugin({ name: 'interceptor', version: '1.0.0', 'inbound.veto': fail })
}

/** Brings about `failure` for a call in flight: time on the fake clock, or the plugin disabled past a drain of 0. */
async function bringAbout(w: World, failure: Failure, hook: Intercepting = 'inbound.veto'): Promise<void> {
  await settle()
  if (failure === 'times out') w.clock.advance(limitOf(hook))
  if (failure === 'is aborted') await w.kernel.disable('interceptor')
}

/** The kernel's code each failure rejects the call with. */
const CODES: Record<Failure, string> = { throws: 'HANDLER', 'times out': 'TIMEOUT', 'is aborted': 'ABORTED' }

/** The two ways into interception: a topic's message, and a form's first message, which opens its session. */
const ENTRIES = {
  "a topic's message": async (w: World): Promise<string> => {
    const topic = await readySession(w)
    await w.via.inbound.claim(message(w, 'om_1', topic))
    return 'om_1'
  },
  "a form's first message": async (w: World): Promise<string> => {
    await w.via.inbound.claimSpawn(form())
    return 'spawn:om_form'
  },
}

for (const [entry, enter] of Object.entries(ENTRIES)) {
  for (const hook of ['inbound.rewrite', 'inbound.veto'] as const) {
    for (const failure of ['throws', 'times out', 'is aborted'] as const) {
      test(`${entry}: ${hook} ${failure}: the message is rejected, saying which hook, which plugin and why, and goes nowhere`, async (t) => {
        const w = await coreWorld(t, { plugins: [failing(hook, failure)], drainTimeoutMs: 0 })
        const entered = enter(w)
        await bringAbout(w, failure, hook)
        const key = await entered
        const { state, reason } = row(w, key)
        assert.equal(state, 'rejected')
        assert.ok(reason?.code === 'intercept-failed', JSON.stringify(reason))
        assert.equal(reason.hook, hook)
        assert.match(reason.text, new RegExp(`^插件 interceptor 处理 ${hook} 时.*（${CODES[failure]}）：`))
        assert.deepEqual(
          w.logs.filter((line) => line.event === 'inbound.intercept-failed').map((line) => line.extra?.detail),
          [{ key, hook }],
        )
        assert.deepEqual([w.asked, w.launches], [[], []], 'not handed out, no session started')
      })
    }
  }
}

test('interception that answers 1 ms before its 10 seconds is no timeout: the message goes on', async (t) => {
  let answer: () => void = () => undefined
  const slow = host.plugin({
    name: 'slow',
    version: '1.0.0',
    'inbound.veto': () =>
      new Promise<undefined>((resolve) => {
        answer = () => {
          resolve(undefined)
        }
      }),
  })
  const w = await coreWorld(t, { plugins: [slow] })
  const topic = await readySession(w)
  const claimed = w.via.inbound.claim(message(w, 'om_1', topic))
  await settle()
  w.clock.advance(DISPATCH_LIMIT_MS - 1)
  answer()
  assert.deepEqual(await claimed, { outcome: 'first', state: 'sent' })
  w.clock.advance(1)
  assert.equal(row(w, 'om_1').state, 'sent', 'the limit was cancelled once it answered')
})

test('a hook the core waits for has 10 seconds, and inbound.rewrite, which downloads attachments, 70', () => {
  assert.deepEqual(['inbound.veto', 'agent.adapter', 'inbound.rewrite'].map(limitOf), [10_000, 10_000, 70_000])
  assert.deepEqual([DISPATCH_LIMIT_MS, REWRITE_LIMIT_MS], [10_000, 70_000])
})

test('the timed-out text says how long it waited; an error that is not the kernel’s is told as it came', async (t) => {
  const w = await coreWorld(t, { plugins: [failing('inbound.veto', 'times out')] })
  const topic = await readySession(w)
  const claimed = w.via.inbound.claim(message(w, 'om_1', topic))
  await bringAbout(w, 'times out')
  await claimed
  const { reason } = row(w, 'om_1')
  assert.ok(reason?.code === 'intercept-failed')
  assert.match(reason.text, /^插件 interceptor 处理 inbound\.veto 时超过 10 秒没有答复（TIMEOUT）：/)
  const { failureText } = await import('../src/core/routing.ts')
  assert.equal(failureText('inbound.rewrite', new Error('plain')), 'inbound.rewrite 出错：Error: plain')
  const scopeless = new KernelError('ABORTED', 'scope root closed', { scope: 'root', phase: 'lifecycle' })
  assert.equal(failureText('inbound.veto', scopeless), 'inbound.veto 时被中止（ABORTED）：scope root closed')
})

test('a message turned away by a failed interception is resent with "重新发送": routed again, rewritten from its text', async (t) => {
  let broken = true
  const flaky = host.plugin({
    name: 'flaky',
    version: '1.0.0',
    'inbound.rewrite': (draft) => {
      if (broken) throw new Error('not yet')
      return { text: `${draft.text}!` }
    },
  })
  const w = await coreWorld(t, { plugins: [flaky] })
  const topic = await readySession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'rejected' })
  broken = false
  assert.deepEqual(await w.via.delivery.resend('om_1', 1), { outcome: 'done', state: 'sent' })
  assert.deepEqual([row(w, 'om_1').attempt, row(w, 'om_1').sendText], [2, 'text of om_1!'])
})

/** Answers `done` on the key `answers` of each keyed dispatch hook, and throws on the key `throws`. */
const KEYED = { answers: () => 'done', throws: (): never => breaks() }

/** What `card.action` answers on the key `answers` instead: a `CardAnswer` (ticket 19). */
const CARD_DONE: CardAnswer = { toast: { kind: 'info', text: 'done' } }

function breaks(): never {
  throw new Error('the handler broke')
}

const dispatcher = host.plugin({
  name: 'dispatcher',
  version: '1.0.0',
  'card.action': { ...KEYED, answers: () => CARD_DONE },
  'menu.click': KEYED,
  'command.terminal': KEYED,
  'command.chat': KEYED,
})

/** The four keyed dispatch hooks, each called by key on the root with an argument of its own. */
function dispatchers(w: World): Record<string, (key: string) => Promise<unknown>> {
  const click: CardAction = { operator: SENDER, cardId: 'om_card', action: 'k', value: null }
  const menu: MenuClick = { operator: SENDER, eventKey: 'k', createTime: Number.NaN, connectedAt: 0 }
  const terminal: TerminalCommand = { sessionId: 's1', args: 'k' }
  const chat: ChatCommand = { key: 'om_1', text: 'k' }
  const { root } = w.kernel
  return {
    'card.action': async (key) => root.call(cardAction, key, click),
    'menu.click': async (key) => root.call(menuClick, key, menu),
    'command.terminal': async (key) => root.call(commandTerminal, key, terminal),
    'command.chat': async (key) => root.call(commandChat, key, chat),
  }
}

for (const hook of ['card.action', 'menu.click', 'command.terminal', 'command.chat']) {
  test(`${hook}: a handler's answer comes back handled; a key nobody taps, unhandled; a handler that throws, failed with its error, logged`, async (t) => {
    const w = await coreWorld(t, { plugins: [dispatcher] })
    const call = dispatchers(w)[hook]
    assert.ok(call)
    const lines: unknown[] = []
    const log = {
      write: (_level: string, event: string, extra?: { detail?: unknown }) => lines.push([event, extra?.detail]),
    }
    const outcome = async (key: string): Promise<Dispatched<unknown>> =>
      dispatchKeyed(log, hook, key, async () => call(key))
    const answer = hook === 'card.action' ? CARD_DONE : 'done'
    assert.deepEqual(await outcome('answers'), { outcome: 'handled', result: answer })
    assert.deepEqual(await outcome('nobody'), { outcome: 'unhandled' })
    assert.deepEqual(lines, [])
    const failed = await outcome('throws')
    assert.ok(failed.outcome === 'failed')
    assert.ok(failed.error instanceof KernelError)
    assert.equal(failed.error.code, 'HANDLER')
    assert.match(failed.error.message, /dispatcher failed .*the handler broke/)
    assert.deepEqual(lines, [['core.dispatch-failed', { hook, key: 'throws' }]])
  })
}

test('inbound.click past the entry: card.action unhandled when no handler answers, failed when it throws, logged', async (t) => {
  const w = await coreWorld(t, { plugins: [dispatcher] })
  const click = (action: string): CardAction => ({ operator: SENDER, cardId: 'om_card', action, value: null })
  assert.deepEqual(await w.via.inbound.click(click('answers')), { outcome: 'handled', result: CARD_DONE })
  assert.deepEqual(await w.via.inbound.click(click('nobody')), { outcome: 'unhandled' })
  const failed = await w.via.inbound.click(click('throws'))
  assert.ok(failed.outcome === 'failed' && failed.error instanceof KernelError, JSON.stringify(failed))
  assert.deepEqual(
    w.logs.filter((line) => line.event === 'core.dispatch-failed').map((line) => line.extra?.detail),
    [{ hook: 'card.action', key: 'throws' }],
  )
})

// The premise: the store holds no message at the start. The start's replay (ticket 38) of a message whose notice is
// missing raises inbound.state on its session, whose scope the host's dispatch queue then opens (test/wiring.test.ts).
test('the session scopes: none opened at the start, with no message whose notice is missing; the session’s scope opened before its adapter is told of a message', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.upsert(registration('s2'))
  w.via.sessions.setLiveness('s2', 'detached')
  const again = await w.reopen()
  await again.core.recover()
  assert.deepEqual(again.trail, [], 'the start opens no known session’s scope')
  again.via.sessions.setLiveness('s1', 'attached')
  await again.via.inbound.claim(message(again, 'om_1', topic))
  assert.deepEqual(again.trail, ['open s1', 'told s1'])
})

test('a session forgotten no longer needs its scope', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  w.trail.length = 0
  w.via.sessions.forget('s1')
  assert.deepEqual(w.trail, ['close s1'])
})

test('a detached session needs its scope while a message of it is open, and no longer once none is', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.trail.length = 0
  w.via.sessions.setLiveness('s1', 'detached')
  assert.equal(row(w, 'om_1').state, 'queued', 'sent goes back to queued, waiting for the resume')
  assert.deepEqual(w.trail, [])
  w.clock.advance(WAITS.resume.limitMs)
  assert.equal(row(w, 'om_1').state, 'failed')
  assert.deepEqual(w.trail, ['close s1'])
})

test('an attached session keeps its scope however its messages settle; a detached one with none open closes it at once', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  await w.via.inbound.claim(message(w, 'om_1', topic))
  w.trail.length = 0
  w.via.delivery.confirm('om_1~1', 'instance-1', true)
  w.via.delivery.report('om_1~1', { outcome: 'accepted' })
  assert.equal(row(w, 'om_1').state, 'delivered')
  assert.deepEqual(w.trail, [])
  w.via.sessions.setLiveness('s1', 'detached')
  assert.deepEqual(w.trail, ['close s1'])
})

test('sessions.update raises session.update with the update, stores nothing, and goes with a rolled-back transaction', async (t) => {
  const w = await coreWorld(t)
  await readySession(w)
  const update: SessionUpdate = { kind: 'message_chunk', uuid: 'u1', promptId: 'p1', committed: false, content: 'hi' }
  const before = dump(w)
  w.commits.length = 0
  w.via.sessions.update('s1', update)
  assert.deepEqual(w.commits, [[{ hook: 'session.update', sessionId: 's1', update }]])
  assert.deepEqual(dump(w), before, 'nothing stored')
  assert.throws(() =>
    w.via.transaction.transaction(() => {
      w.via.sessions.update('s1', update)
      throw new Error('rolled back')
    }),
  )
  assert.equal(w.commits.length, 1, 'nothing raised by the rolled-back transaction')
  assert.throws(() => {
    w.via.sessions.update('nobody', update)
  }, /session nobody is not registered/)
})

/** Every row of every table of the store, as text. */
function dump(w: World): string {
  const tables = w.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()
  return JSON.stringify(tables.map((table) => w.db.prepare(`SELECT * FROM "${String(table['name'])}"`).all()))
}

test('an event outlet that throws is logged, and what follows the commit goes on: the resume is asked, its limit counted', async (t) => {
  const w = await coreWorld(t)
  const topic = await readySession(w)
  w.via.sessions.setLiveness('s1', 'detached')
  w.commits.push = () => {
    throw new Error('the outlet broke')
  }
  const claimed = await w.via.inbound.claim(message(w, 'om_1', topic))
  assert.deepEqual(claimed, { outcome: 'first', state: 'queued' })
  assert.ok(w.asked.some((request) => request.op === 'resume'))
  assert.deepEqual(
    new Set(w.logs.map((line) => `${line.level} ${line.event}`)),
    new Set(['error core.after-commit-failed']),
  )
  w.clock.advance(WAITS.resume.limitMs)
  assert.equal(w.via.inbound.get('om_1')?.state, 'failed')
})

test('the outlet and an effect that throw hold back none of their commit’s other effects: each error goes to fault, and the caller gets its result', () => {
  const db = new DatabaseSync(':memory:')
  let calls = 0
  const faults: string[] = []
  const commits = new Commits(
    db,
    () => {
      calls++
      throw new Error('the outlet broke')
    },
    (error) => faults.push(String(error)),
  )
  const ran: string[] = []
  const result = commits.run(() => {
    commits.raise({ hook: 'session.forgotten', sessionId: 's1' })
    commits.after(() => {
      throw new Error('an effect broke')
    })
    commits.after(() => {
      ran.push('effect')
    })
    return 'committed'
  })
  assert.deepEqual([result, calls, ran], ['committed', 1, ['effect']])
  assert.deepEqual(faults, ['Error: the outlet broke', 'Error: an effect broke'])
  commits.run(() => {
    commits.after(() => {
      ran.push('next')
    })
  })
  assert.deepEqual([calls, ran], [1, ['effect', 'next']], 'the next commit raises nothing and runs only its own')
  db.close()
})

test('a core given no outlet and no scope port drops its events, and opens and closes no scope', async (t) => {
  const w = await coreWorld(t)
  const bare = new Core(w.db, {
    clock: w.clock,
    config: () => w.config,
    home: '/home/u',
    log: { write: () => undefined },
    hooks: w.kernel.root,
    threads: fakeThreads,
    pairing: new Pairing(w.clock),
  })
  bare.adapterChanged(AGENT, true)
  bare.sessions.upsert(registration('s1'))
  bare.sessions.setLiveness('s1', 'attached')
  bare.takeover.set('s1', true, 'test')
  w.db
    .prepare(`INSERT INTO bindings (session_id, chat_id, root_message_id, thread_id) VALUES ('s1', 'c', 'r', 't')`)
    .run()
  assert.deepEqual(await bare.inbound.claim(message(w, 'om_1', 't')), { outcome: 'first', state: 'sent' })
  assert.deepEqual(w.asked, [{ op: 'listableChanged', sessionId: 's1' }], 'its scope "opened", the adapter told')
  bare.sessions.forget('s1')
  assert.equal(row(w, 'om_1').state, 'failed')
  assert.deepEqual([w.commits, w.trail], [[], ['told s1']], 'nothing reached the world’s outlet or scope port')
})
