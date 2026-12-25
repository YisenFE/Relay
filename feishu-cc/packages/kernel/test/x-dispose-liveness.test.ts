// Adversarial: disposers that hang or throw, setups that hang, and whether one slow plugin can stall the kernel.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { host, mk, msg, room, sleep, within } from './fixture.ts'

test('X4a a hung dispose on disable is abandoned after the timeout and reported with plugin + phase', async () => {
  const { k, errors } = mk({ dispose: 50 })
  await k.use(
    host.plugin({ name: 'hung', version: '1', setup: () => ({ dispose: () => new Promise<void>(() => {}) }) }),
  )
  const t0 = Date.now()
  await k.disable('hung')
  assert.notEqual(await within(k.settled(), 1000), 'TIMEOUT')
  assert.ok(Date.now() - t0 < 500)
  const e = errors.find((x) => x.plugin === 'hung')!
  assert.equal(e.phase, 'dispose')
})

test('X4b a throwing dispose is reported and does not stop the other fragments from being disposed', async () => {
  const { k, errors } = mk()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      setup: () => ({ dispose: () => void log.push('root') }),
      room: (r) => ({
        dispose: () => {
          log.push(r.id)
          if (r.id === 'r1') throw new Error('boom in r1')
        },
      }),
    }),
  )
  await k.root.open(room, { id: 'r1' }, 'r1')
  await k.root.open(room, { id: 'r2' }, 'r2')
  await k.disable('p')
  await k.settled()
  assert.deepEqual(log.sort(), ['r1', 'r2', 'root'])
  assert.equal(errors.length, 1)
  assert.equal(defined(errors[0]).plugin, 'p')
  assert.equal(defined(errors[0]).phase, 'dispose')
})

test('X4c a setup that never settles fails loud within a bound (no silent pending)', async () => {
  const { k } = mk()
  const enabling = k.use(host.plugin({ name: 'hang', version: '1', setup: () => new Promise<void>(() => {}) }))
  enabling.catch(() => undefined)
  const r = await within(
    enabling.then(
      () => 'resolved',
      () => 'rejected',
    ),
    1500,
  )
  assert.notEqual(r, 'TIMEOUT', 'use() of a plugin whose setup hangs must settle (reject) within a bound')
})

test('X4d a hung setup must not freeze unrelated scope opens / lifecycle work', async () => {
  const { k } = mk()
  void k
    .use(host.plugin({ name: 'hang', version: '1', setup: () => new Promise<void>(() => {}) }))
    .catch(() => undefined)
  await sleep(5)
  const opened = await within(k.root.open(room, { id: 'r1' }, 'r1'), 1000)
  assert.notEqual(opened, 'TIMEOUT', "opening a room must not wait for an unrelated plugin's setup")
})

test('X4e a hung scope handler during an upgrade fails the upgrade loudly within a bound', async () => {
  const { k } = mk()
  const p = (v: string, hang: boolean) =>
    host.plugin({ name: 'p', version: v, room: () => (hang ? new Promise<void>(() => {}) : undefined) })
  await k.use(p('1', false))
  await k.root.open(room, { id: 'r1' }, 'r1')
  const upgrading = k.use(p('2', true))
  upgrading.catch(() => undefined)
  assert.notEqual(
    await within(
      upgrading.then(
        () => 'ok',
        () => 'rejected',
      ),
      1500,
    ),
    'TIMEOUT',
  )
})

test('X4f a slow per-message scope handler must not serialize message scopes of unrelated rooms', async () => {
  const { k } = mk()
  await k.use(
    host.plugin({
      name: 'slow',
      version: '1',
      msg: async () => {
        await sleep(60)
      },
    }),
  )
  const rooms = await Promise.all(['a', 'b', 'c', 'd', 'e'].map((id) => k.root.open(room, { id }, id)))
  const t0 = Date.now()
  await Promise.all(rooms.map((r, i) => r.open(msg, { id: `m${i}` }, `m${i}`)))
  const ms = Date.now() - t0
  assert.ok(ms < 200, `5 message scopes in 5 rooms took ${ms}ms (each handler takes 60ms)`)
})

test('X4g an upgrade whose new setup is slow (300ms) must not block message scopes meanwhile', async () => {
  const { k } = mk()
  const p = (v: string, slow: boolean) =>
    host.plugin({
      name: 'p',
      version: v,
      async setup() {
        if (slow) await sleep(300)
        return {}
      },
    })
  await k.use(p('1', false))
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const upgrading = k.use(p('2', true))
  await sleep(5)
  const t0 = Date.now()
  await r.open(msg, { id: 'm' }, 'm')
  const ms = Date.now() - t0
  await upgrading
  assert.ok(ms < 100, `a message scope waited ${ms}ms for an unrelated upgrade`)
})

test('X4e2 (from the D2/D3 suites) a hung scope handler while a scope opens fails loud within a bound; the open does not hang', async () => {
  const { k, errors } = mk({ setup: 300 })
  await k.use(host.plugin({ name: 'p', version: '1', room: () => new Promise<void>(() => {}) }))
  const out = await within(
    k.root.open(room, { id: 'r1' }, 'r1').then(
      () => 'opened',
      () => 'rejected',
    ),
    1500,
  )
  assert.equal(out, 'opened', 'the scope opens without the hung plugin (isolated), and the failure is reported')
  assert.deepEqual(
    errors.map((e) => [e.code, e.plugin, e.phase]),
    [['TIMEOUT', 'p', 'setup']],
  )
  assert.match(defined(defined(k.explain().scopes.children[0]).failed[0]).reason, /did not settle within 300ms/)
})

test('X4h (found by bench/http-scale.ts) an upgrade whose new setup is slow must not block opening a scope the upgraded plugin HAS a handler for; the scope ends up on the new version', async () => {
  const { k, errors } = mk()
  const p = (v: string, slow: boolean) => {
    let prepared: string | undefined // what this version's setup() made; its scope handlers rely on it (parents first)
    return host.plugin({
      name: 'p',
      version: v,
      async setup() {
        if (slow) await sleep(300)
        prepared = `ready${v}`
      },
      msg: (m) => {
        const seen = prepared
        return { fan: () => `${m.id}@${v}:${seen}` }
      },
    })
  }
  await k.use(p('1', false))
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const upgrading = k.use(p('2', true))
  await sleep(5)
  const t0 = Date.now()
  const m = await r.open(msg, { id: 'm' }, 'm')
  const ms = Date.now() - t0
  assert.ok(ms < 100, `a message scope waited ${ms}ms for the upgraded plugin's setup`)
  assert.deepEqual(await m.call(host.fan, 'x'), ['m@1:ready1'], 'served by the live version until the swap')
  await upgrading
  assert.deepEqual(
    await m.call(host.fan, 'x'),
    ['m@2:ready2'],
    'and by the new version after it, built after its own setup: the swap included the scope opened meanwhile',
  )
  assert.deepEqual(errors, [])
})

test("X4i (parents first, failure path) a plugin whose room handler failed is absent from that room's whole subtree; the failure is listed once, where it happened", async () => {
  const { k, errors } = mk()
  const ran: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: (r) => {
        if (r.id === 'bad') throw new Error('room boom')
        return {}
      },
      msg: (m) => {
        ran.push(m.id)
        return { fan: () => `p:${m.id}` }
      },
    }),
  )
  const bad = await k.root.open(room, { id: 'bad' }, 'bad')
  const good = await k.root.open(room, { id: 'good' }, 'good')
  assert.deepEqual(
    await (await bad.open(msg, { id: 'm1' }, 'm1')).call(host.fan, 'x'),
    [],
    'no msg handler runs above a missing room fragment',
  )
  assert.deepEqual(await (await good.open(msg, { id: 'm2' }, 'm2')).call(host.fan, 'x'), ['p:m2'])
  assert.deepEqual(ran, ['m2'])
  assert.equal(errors.length, 1)
  const b = defined(k.explain().scopes.children[0])
  assert.deepEqual([b.failed.map((f) => f.plugin), defined(b.children[0]).failed], [['p'], []])
})

test('X4j a staging version that fails in a scope opened during its upgrade fails the upgrade once; the scope opens on the live version with no stale failure', async () => {
  const { k, errors } = mk()
  let runs = 0
  const p = (v: string) =>
    host.plugin({
      name: 'q',
      version: v,
      room: async (r) => {
        if (v === '2') {
          if (r.id === 'slow') await sleep(100)
          else {
            runs++
            throw new Error('v2 room boom')
          }
        }
        return { fan: () => `q${v}` }
      },
    })
  await k.use(p('1'))
  await k.root.open(room, { id: 'slow' }, 'slow') // keeps the v2 swap busy while the next room opens
  const upgrading = k.use(p('2')).then(
    () => 'ok',
    (e) => e.code,
  )
  await sleep(10)
  const r = await k.root.open(room, { id: 'r' }, 'r')
  assert.equal(await upgrading, 'UPGRADE_FAILED')
  assert.equal(runs, 1, 'the failing handler ran once')
  assert.deepEqual(
    errors.map((e) => e.code),
    ['UPGRADE_FAILED'],
    'reported once, by the upgrade',
  )
  assert.deepEqual(await r.call(host.fan, 'x'), ['q1'])
  assert.deepEqual(
    k.explain().scopes.children.map((c) => c.failed),
    [[], []],
  )
})

test('X4k an upgrade heals a scope where the live version failed (the failure entry goes at commit); a rollback keeps the entry', async () => {
  const { k } = mk()
  const p = (v: string, failIn: string[]) =>
    host.plugin({
      name: 'p',
      version: v,
      room: (r) => {
        if (failIn.includes(r.id)) throw new Error(`v${v} boom`)
        return { fan: () => `p${v}` }
      },
    })
  await k.use(p('1', ['bad']))
  const bad = await k.root.open(room, { id: 'bad' }, 'bad')
  await k.root.open(room, { id: 'other' }, 'other')
  const failedAt = () => defined(k.explain().scopes.children[0]).failed.map((f) => f.reason)
  assert.equal(failedAt().length, 1)
  // v2 builds fine in 'bad' but fails in 'other': the whole upgrade rolls back
  await assert.rejects(k.use(p('2', ['other'])), { code: 'UPGRADE_FAILED' })
  assert.match(
    failedAt()[0] ?? '',
    /v1 boom/,
    'rolled back: the live version still failed there, and explain still says so',
  )
  await k.use(p('3', []))
  assert.deepEqual([failedAt(), await bad.call(host.fan, 'x')], [[], ['p3']])
})
