// The core seam for routing a message once (ticket 53, spec §4.3 "票 35 的实现" "桥接程序启动时", §4.4 the entry): a
// route waits for interception, or for a main chat text command's handler, between two transactions, and at the start
// `Core.recover` routes every message left `received`, which may be one a plugin's claim is routing right then (a
// plugin may claim in its setup, before step 7 of the start order). A second route of a key in flight waits for the
// first and routes nothing itself; and whatever writes where a route ends writes only while the row still stands
// `received` at the attempt that route read, so nothing that moved it meanwhile is undone.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decide } from '../src/core/decide.ts'
import { type ChatCommand, host, type SpawnForm } from '../src/host/contract.ts'
import { AGENT, coreWorld, message, readySession, settle, stateIn, states, type World } from './core-world.ts'

type Hooks = Parameters<typeof coreWorld>[0]

/**
 * Calls that wait, each until the test lets it go: a hook's handler awaits `held.next()`, and `release(n)` lets the
 * nth call that came go on. Calls past `limit` go on at once.
 */
class Held {
  private readonly gates: (() => void)[] = []
  private readonly limit: number

  constructor(limit = Infinity) {
    this.limit = limit
  }

  /** How many calls came. */
  get calls(): number {
    return this.gates.length
  }

  async next(): Promise<void> {
    if (this.gates.length >= this.limit) {
      this.gates.push(noGate)
      return
    }
    await new Promise<void>((resolve) => this.gates.push(resolve))
  }

  release(nth: number): void {
    const gate = this.gates[nth]
    assert.ok(gate, `no call ${String(nth)} to release`)
    gate()
  }
}

function noGate(): void {
  // A call past the limit went on at once.
}

/** A plugin whose `inbound.rewrite` waits on `held`, then runs `meanwhile` and gives the text as it came. */
function slowRewrite(held: Held, meanwhile: () => void = noGate) {
  return host.plugin({
    name: 'slow-rewrite',
    version: '1.0.0',
    'inbound.rewrite': async (draft: { text: string }) => {
      await held.next()
      meanwhile()
      return draft
    },
  })
}

/** A plugin whose `inbound.veto` runs `meanwhile`, then vetoes. */
function vetoing(meanwhile: () => void) {
  return host.plugin({
    name: 'vetoing',
    version: '1.0.0',
    'inbound.veto': () => {
      meanwhile()
      return 'not that'
    },
  })
}

/**
 * A plugin whose text command `/list` waits on `held`, then runs `meanwhile` and does what `outcome` says: handles it,
 * leaves it unhandled (no text command), or throws.
 */
function slowCommand(held: Held, outcome: 'handled' | 'unhandled' | 'throws', meanwhile: () => void = noGate) {
  return host.plugin({
    name: 'slow-command',
    version: '1.0.0',
    'command.chat': {
      '/list': async (_command: ChatCommand): Promise<true | undefined> => {
        await held.next()
        meanwhile()
        if (outcome === 'throws') throw new Error('the list broke')
        return outcome === 'handled' ? true : undefined
      },
    },
  })
}

function form(): SpawnForm {
  return { cardId: 'om_form', messageId: null, path: 'new', agent: AGENT, cwd: '/home/u/work', text: 'hello' }
}

/** The inbound.state events the outlet got for `key`, as [state, attempt]. */
function changes(w: World, key: string): [string, number][] {
  return w.commits
    .flat()
    .flatMap((event) => (event.hook === 'inbound.state' && event.key === key ? [[event.state, event.attempt]] : []))
}

/** The attempt of the row of `key`, read straight from the store. */
function attemptIn(w: World, key: string): unknown {
  return w.db.prepare('SELECT attempt FROM inbound WHERE key = ?').get(key)?.['attempt']
}

// --- a route in flight at the start ------------------------------------------------------------------------------

test('the start reaches a message its claim is still intercepting: the claim routes it, once; delivered stays delivered, listed no more', async (t) => {
  const held = new Held(1)
  const w = await coreWorld(t, { plugins: [slowRewrite(held)] })
  const thread = await readySession(w)
  const claiming = w.via.inbound.claim(message(w, 'om_1', thread))
  await settle()
  assert.equal(held.calls, 1)
  const recovering = w.core.recover()
  await settle()
  assert.equal(held.calls, 1, 'the start does not intercept the message again')
  w.via.sessions.setLiveness('s1', 'attached')
  held.release(0)
  assert.deepEqual(await claiming, { outcome: 'first', state: 'sent' })
  assert.deepEqual(w.via.delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  w.via.delivery.report('om_1~1', { outcome: 'accepted' })
  await recovering
  await settle()
  assert.equal(held.calls, 1)
  assert.equal(stateIn(w.db, 'om_1'), 'delivered')
  assert.deepEqual(w.via.delivery.listable('s1'), [], 'the reported id is not listed again (protocol rule 8)')
  assert.deepEqual(changes(w, 'om_1'), [
    ['received', 1],
    ['sent', 1],
    ['submitting', 1],
    ['delivered', 1],
  ])
})

test('the start reaches a form whose claim is still intercepting its first message: one session is started, not two', async (t) => {
  const held = new Held(1)
  const w = await coreWorld(t, { plugins: [slowRewrite(held)] })
  const claiming = w.via.inbound.claimSpawn(form())
  await settle()
  const recovering = w.core.recover()
  await settle()
  held.release(0)
  assert.deepEqual(await claiming, { outcome: 'started', state: 'queued' })
  await recovering
  await settle()
  assert.equal(held.calls, 1)
  assert.equal(w.launches.length, 1)
  assert.deepEqual(changes(w, 'spawn:om_form'), [
    ['received', 1],
    ['queued', 1],
  ])
})

test('the start reaches a main chat text command whose handler is still running: it runs once', async (t) => {
  const held = new Held(1)
  const w = await coreWorld(t, { plugins: [slowCommand(held, 'handled')] })
  const claiming = w.via.inbound.claim(message(w, 'om_list', null, { text: '/list' }))
  await settle()
  const recovering = w.core.recover()
  await settle()
  held.release(0)
  assert.deepEqual(await claiming, { outcome: 'first', state: 'handled' })
  await recovering
  assert.equal(held.calls, 1)
  assert.deepEqual(changes(w, 'om_list'), [
    ['received', 1],
    ['handled', 1],
  ])
})

test('a message its claim routed while the start was on an earlier one is not routed again when the start reaches it', async (t) => {
  const held = new Held(2)
  const w = await coreWorld(t, { plugins: [slowRewrite(held)] })
  const thread = await readySession(w)
  const first = w.via.inbound.claim(message(w, 'om_1', thread))
  await settle()
  w.clock.advance(1)
  const second = w.via.inbound.claim(message(w, 'om_2', thread))
  await settle()
  const recovering = w.core.recover()
  await settle()
  held.release(1)
  assert.deepEqual(await second, { outcome: 'first', state: 'sent' })
  held.release(0)
  await first
  await recovering
  assert.equal(held.calls, 2, 'each message was intercepted once')
  assert.deepEqual(changes(w, 'om_2'), [
    ['received', 1],
    ['sent', 1],
  ])
})

test('a route that fails leaves its message received, and the start, which waited for it, routes it', async (t) => {
  const held = new Held(1)
  let decided = 0
  const w = await coreWorld(t, {
    plugins: [slowRewrite(held)],
    // The second decision is the claim's after interception (the first comes before it).
    decide: (facts, moment) => {
      decided += 1
      if (decided === 2) throw new Error('the decision broke')
      return decide(facts, moment)
    },
  })
  const thread = await readySession(w)
  const claiming = w.via.inbound.claim(message(w, 'om_1', thread))
  await settle()
  const recovering = w.core.recover()
  await settle()
  held.release(0)
  await assert.rejects(claiming)
  await recovering
  assert.equal(held.calls, 2)
  assert.deepEqual(changes(w, 'om_1'), [
    ['received', 1],
    ['sent', 1],
  ])
  assert.deepEqual(
    w.logs.filter((line) => line.event === 'inbound.reroute-failed'),
    [],
  )
})

// --- what a route writes, only if nothing moved the message meanwhile --------------------------------------------

/** A world whose store the plugins' `meanwhile` reaches once it is made. */
interface Late {
  db: World['db'] | undefined
}

/** Runs `sql` with `key` on the store `late` reaches, as something the route does not know of would. */
function writing(late: Late, sql: string, key: string): () => void {
  return () => {
    assert.ok(late.db)
    late.db.prepare(sql).run(key)
  }
}

/** Moves the row of `key` to `delivered`, the attempt kept. */
function deliver(late: Late, key: string): () => void {
  return writing(late, `UPDATE inbound SET state = 'delivered' WHERE key = ?`, key)
}

/** Gives the row of `key` a new attempt, still `received`, as "重新发送" would. */
function nextAttempt(late: Late, key: string): () => void {
  return writing(late, 'UPDATE inbound SET attempt = attempt + 1 WHERE key = ?', key)
}

/** Builds a world with `plugins(late)`, then lets `late` reach its store. */
async function lateWorld(t: Hooks, plugins: (late: Late) => Parameters<typeof coreWorld>[1]): Promise<World> {
  const late: Late = { db: undefined }
  const w = await coreWorld(t, plugins(late))
  late.db = w.db
  return w
}

test('a message moved on while it was intercepted is left as it stands: not sent, not listed, the adapter not told', async (t) => {
  const w = await lateWorld(t, (late) => ({ plugins: [slowRewrite(new Held(0), deliver(late, 'om_1'))] }))
  const thread = await readySession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', thread)), { outcome: 'first', state: 'delivered' })
  await settle()
  assert.deepEqual(changes(w, 'om_1'), [['received', 1]])
  assert.deepEqual(w.via.delivery.listable('s1'), [])
  assert.deepEqual(w.trail, [])
})

test('a message given a new attempt while it was intercepted is left received at that attempt', async (t) => {
  const w = await lateWorld(t, (late) => ({ plugins: [slowRewrite(new Held(0), nextAttempt(late, 'om_1'))] }))
  const thread = await readySession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', thread)), { outcome: 'first', state: 'received' })
  assert.deepEqual([stateIn(w.db, 'om_1'), attemptIn(w, 'om_1')], ['received', 2])
  assert.deepEqual(changes(w, 'om_1'), [['received', 1]])
})

test('a message moved on while it was vetoed is not turned away over it', async (t) => {
  const w = await lateWorld(t, (late) => ({ plugins: [vetoing(deliver(late, 'om_1'))] }))
  const thread = await readySession(w)
  assert.deepEqual(await w.via.inbound.claim(message(w, 'om_1', thread)), { outcome: 'first', state: 'delivered' })
  assert.deepEqual(changes(w, 'om_1'), [['received', 1]])
})

test('a form moved on while its first message was intercepted starts no session; one vetoed meanwhile is not turned away', async (t) => {
  const w = await lateWorld(t, (late) => ({
    plugins: [slowRewrite(new Held(0), deliver(late, 'spawn:om_form'))],
  }))
  assert.deepEqual(await w.via.inbound.claimSpawn(form()), { outcome: 'started', state: 'delivered' })
  await settle()
  assert.deepEqual(w.launches, [])
  assert.deepEqual(changes(w, 'spawn:om_form'), [['received', 1]])
  const v = await lateWorld(t, (late) => ({ plugins: [vetoing(deliver(late, 'spawn:om_form'))] }))
  assert.deepEqual(await v.via.inbound.claimSpawn(form()), { outcome: 'started', state: 'delivered' })
  assert.deepEqual(changes(v, 'spawn:om_form'), [['received', 1]])
})

for (const outcome of ['handled', 'unhandled', 'throws'] as const)
  test(`a main chat text command moved on while its handler ran (${outcome}) is left as it stands`, async (t) => {
    const w = await lateWorld(t, (late) => ({
      plugins: [slowCommand(new Held(0), outcome, deliver(late, 'om_list'))],
    }))
    assert.deepEqual(await w.via.inbound.claim(message(w, 'om_list', null, { text: '/list' })), {
      outcome: 'first',
      state: 'delivered',
    })
    assert.deepEqual(changes(w, 'om_list'), [['received', 1]])
    assert.deepEqual(w.trail, [])
  })

test('a message whose row is gone while it was intercepted: the claim fails, saying so, and writes nothing', async (t) => {
  const w = await lateWorld(t, (late) => ({
    plugins: [slowRewrite(new Held(0), writing(late, 'DELETE FROM inbound WHERE key = ?', 'om_1'))],
  }))
  const thread = await readySession(w)
  await assert.rejects(w.via.inbound.claim(message(w, 'om_1', thread)), /inbound row om_1 is gone/)
  assert.deepEqual(states(w), [['om_1', 'received']])
})

// --- the start, stopped midway ------------------------------------------------------------------------------------

test('a start told the bridge is stopping routes no more: the messages it has not reached stay received for the next', async (t) => {
  const w = await coreWorld(t)
  const insert = w.db.prepare(
    `INSERT INTO inbound (key, kind, path, state, attempt, create_time, text) VALUES (?, 'prompt', 'live', 'received', 1, ?, 'hello')`,
  )
  insert.run('om_1', 1)
  insert.run('om_2', 2)
  let asked = 0
  await w.core.recover(() => {
    asked += 1
    return asked > 1
  })
  assert.deepEqual([stateIn(w.db, 'om_1'), stateIn(w.db, 'om_2')], ['awaiting_pick', 'received'])
})
