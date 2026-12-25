// Second-pass adversarial tests for D1 (same scenarios in d2-effects/ and d3-contracts/).
// X18 handoff lost update, X19 stacked upgrades with pinned calls, X20 explain mid-reload,
// X21 reload during scope disposal, X24 disable removes everything at every depth,
// X7c order after a declaration-changing upgrade equals a fresh kernel.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred, host, jsonClean, mk, msg, room, sleep, until } from './fixture.ts'

test("X18 documented handoff pattern (a resource object, as greeter's counter) keeps writes the old version made while the new one was being built", async () => {
  const { k, errors } = mk()
  const p = (v: string, slow: boolean) =>
    host.plugin({
      name: 'g',
      version: v,
      async room(_r, ctx) {
        const seen = ctx.resource('count', (previous: { n: number } | undefined) => previous ?? { n: 0 })
        if (slow) await sleep(40) // v2 loads something before it can serve
        return {
          note: () => {
            seen.n++
          },
          cmd: { count: () => `v${v}:${seen.n}` },
        }
      },
    })
  await k.use(p('1', false))
  const r = await k.root.open(room, { id: 'r' }, 'r')
  for (let i = 0; i < 3; i++) await r.call(host.note, 'm')
  const upgrading = k.use(p('2', true))
  await sleep(10)
  for (let i = 0; i < 5; i++) await r.call(host.note, 'm') // served by v1 while v2 is being built
  await upgrading
  assert.equal(
    await r.call(host.cmd, 'count', 'x'),
    'v2:8',
    'messages counted by v1 during the upgrade window are kept',
  )
  assert.deepEqual(errors, [])
})

test('X19 stacked upgrades while calls pin v1 and v2: every generation disposed exactly once, never under its own in-flight call', async () => {
  const { k, errors } = mk({ drain: 3000 })
  const gates = [deferred(), deferred(), deferred()]
  const log: string[] = []
  const p = (v: number) =>
    host.plugin({
      name: 'p',
      version: `1.0.${v}`,
      setup() {
        const conn = { open: true }
        return {
          cmd: {
            hold: async () => {
              await defined(gates[v - 1]).promise
              return `v${v}:${conn.open ? 'open' : 'CLOSED'}`
            },
          },
          dispose: (why) => {
            conn.open = false
            log.push(`v${v} ${why}`)
          },
        }
      },
    })
  await k.use(p(1))
  const a = k.root.call(host.cmd, 'hold', 'x') // pins v1
  await until(() => k.explain().inflight.length === 1)
  const t0 = Date.now()
  const up2 = k.use(p(2))
  await until(() => defined(k.explain().plugins[0]).version === '1.0.2')
  const b = k.root.call(host.cmd, 'hold', 'x') // pins v2
  await until(() => k.explain().inflight.length === 2)
  const up3 = k.use(p(3))
  await until(() => defined(k.explain().plugins[0]).version === '1.0.3', 2500)
  const upgradeLatencyMs = Date.now() - t0
  assert.deepEqual(log, [], 'nothing disposed while both old generations are pinned')
  defined(gates[1]).resolve()
  assert.equal(await b, 'v2:open')
  defined(gates[0]).resolve()
  assert.equal(await a, 'v1:open')
  await Promise.all([up2, up3])
  await k.settled()
  assert.deepEqual([...log].sort(), ['v1 upgrade', 'v2 upgrade'])
  defined(gates[2]).resolve()
  assert.equal(await k.root.call(host.cmd, 'hold', 'x'), 'v3:open')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ design: 'final', X19upgradeLatencyMs: upgradeLatencyMs }))
})

test('X20 explain() in the middle of a reload is JSON-clean and shows the in-flight call on the retiring version', async () => {
  const { k } = mk({ drain: 3000 })
  const gate = deferred()
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      cmd: {
        hold: async () => {
          await gate.promise
          return v
        },
      },
    })
  await k.use(p('1.0.0'))
  const a = k.root.call(host.cmd, 'hold', 'x')
  await until(() => k.explain().inflight.length === 1)
  await k.use(p('1.0.1'))
  const x = k.explain()
  assert.deepEqual(jsonClean(x), [])
  const rec = x.plugins.find((q) => q.name === 'p')!
  assert.equal(rec.version, '1.0.1')
  assert.equal(rec.inflight, 1, 'the in-flight call is counted against the plugin')
  assert.ok(x.inflight.some((c) => c.plugins.includes('p')))
  assert.ok(
    x.retiring.some((r) => r.plugin === 'p' && r.version === '1.0.0' && r.heldBy === 1),
    JSON.stringify(x.retiring),
  )
  gate.resolve()
  await a
  await k.settled()
  assert.deepEqual(k.explain().retiring, [])
  assert.deepEqual(k.explain().inflight, [])
})

test('X21 reload while a scope is still disposing: the closing scope gets no new-version fragment, its old one is disposed once', async () => {
  const { k, errors } = mk({ dispose: 1000 })
  const log: string[] = []
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      room(r) {
        log.push(`build ${r.id}@${v}`)
        return {
          run: (s: string) => `${s}|${r.id}@${v}`,
          dispose: async (why) => {
            log.push(`dispose ${r.id}@${v} ${why}`)
            await sleep(100)
          },
        }
      },
    })
  await k.use(p('1'))
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const r2 = await k.root.open(room, { id: 'r2' }, 'r2')
  const closing = r1.close()
  await sleep(10) // r1's dispose is running now
  await k.use(p('2'))
  await closing
  await k.settled()
  assert.equal(await r2.call(host.run, 'x'), 'x|r2@2')
  assert.ok(!log.includes('build r1@2'), `a closing scope was rebuilt: ${log.join(', ')}`)
  assert.equal(log.filter((l) => l.startsWith('dispose r1@1')).length, 1, log.join(', '))
  assert.equal(log.filter((l) => l.startsWith('dispose r2@1')).length, 1, log.join(', '))
  assert.deepEqual(errors, [])
})

test('X24 disable removes everything the plugin registered at every depth (root, room, message), and nothing stays reachable in explain', async () => {
  const { k, errors } = mk()
  const disposed: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      setup: () => ({ run: (s: string) => `${s}p`, dispose: () => void disposed.push('root') }),
      room: (r) => ({
        run: (s: string) => `${s}P`,
        cmd: { hi: () => `hi ${r.id}` },
        dispose: () => void disposed.push(r.id),
      }),
      msg: (m) => ({ note: () => undefined, fan: () => 'm', dispose: () => void disposed.push(m.id) }),
    }),
  )
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const r2 = await k.root.open(room, { id: 'r2' }, 'r2')
  const m1 = await r1.open(msg, { id: 'm1' }, 'm1')
  await r2.open(msg, { id: 'm2' }, 'm2')
  assert.equal(await r1.call(host.run, 'x'), 'xpP')
  assert.deepEqual(await m1.call(host.fan, 'x'), ['m'])
  await k.disable('p')
  await k.settled()
  assert.deepEqual(disposed.sort(), ['m1', 'm2', 'r1', 'r2', 'root'])
  const x = k.explain()
  assert.deepEqual(
    x.taps.filter((t) => t.plugin === 'p'),
    [],
  )
  const frags: string[] = []
  const walk = (s: any) => {
    frags.push(...s.fragments)
    s.children.forEach(walk)
  }
  walk(x.scopes)
  assert.deepEqual(frags, [])
  assert.deepEqual(x.retiring, [])
  assert.equal(await r1.call(host.run, 'x'), 'x')
  assert.deepEqual(await m1.call(host.fan, 'x'), [])
  assert.deepEqual(r1.keys(host.cmd), [])
  assert.deepEqual(errors, [])
})

test('X7c order after an upgrade that changes ordering declarations equals the order a fresh kernel derives from the same declarations', async () => {
  const set = (gen: number, bFirst: boolean) => [
    host.plugin({ name: 'a', version: `1.0.${gen}`, run: (s: string) => `${s}a` }),
    host.plugin({
      name: 'b',
      version: `1.0.${gen}`,
      ...(bFirst ? { before: ['a'] } : {}),
      run: (s: string) => `${s}b`,
    }),
    host.plugin({ name: 'c', version: `1.0.${gen}`, after: ['b'], run: (s: string) => `${s}c` }),
  ]
  const fresh = async (bFirst: boolean) => {
    const { k } = mk()
    await k.use(set(0, bFirst))
    return k.root.call(host.run, '')
  }
  const { k } = mk()
  await k.use(set(0, false))
  assert.equal(await k.root.call(host.run, ''), await fresh(false))
  await k.use(defined(set(1, true)[1]))
  assert.equal(await k.root.call(host.run, ''), await fresh(true))
  await k.use(defined(set(2, false)[1]))
  assert.equal(await k.root.call(host.run, ''), await fresh(false))
})
