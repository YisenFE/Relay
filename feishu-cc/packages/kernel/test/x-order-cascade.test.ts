// Adversarial: disabling a published-hook owner (no cascade) and order stability across many reload cycles.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { host, hook, mk, provide, room, service } from './fixture.ts'

test('X5 disabling the owner of a hook others tap: tappers keep their OTHER taps and services, are not restarted, and resume on re-enable', async () => {
  const { k } = mk()
  const inner = hook.waterfall<string>('owner/inner')
  const svc = service<{ get(): string }>('t/svc', { get: true })
  let tapperSetups = 0
  const heard: string[] = []
  await k.use([
    host.plugin({ name: 'owner', version: '1', publishes: [inner], run: (s: string, ctx: any) => ctx.call(inner, s) }),
    host.plugin({
      name: 'tapper',
      version: '1',
      provides: [svc],
      taps: (tap) => [tap(inner, (s: string) => `${s}+T`)],
      note: (s: string) => void heard.push(s),
      setup() {
        tapperSetups++
        let n = 0
        return { provides: [provide(svc, { get: () => `svc${++n}` })] }
      },
    }),
    host.plugin({
      name: 'user',
      version: '1',
      deps: [svc],
      cmd: { get: (_s: string, ctx: any) => ctx.use(svc).get() },
    }),
  ])
  assert.equal(await k.root.call(host.run, 'x'), 'x+T')
  assert.equal(await k.root.call(host.cmd, 'get', ''), 'svc1')
  await k.disable('owner')
  await k.settled()
  await k.root.call(host.note, 'still observing')
  assert.deepEqual(heard, ['still observing'], "the tapper's unrelated tap keeps working")
  assert.equal(
    await k.root.call(host.cmd, 'get', ''),
    'svc2',
    "the tapper's service keeps working (and kept its state)",
  )
  const t = k.explain().plugins.find((p: any) => p.name === 'tapper')!
  assert.ok(t.reason && /owner/.test(t.reason), 'the tapper has an explicit reason')
  await k.enable('owner')
  assert.equal(await k.root.call(host.run, 'y'), 'y+T')
  assert.equal(tapperSetups, 1, 'no dependent restart')
})

test('X5-opt (from the D2/D3 suites) owner listed in optional: disabling it leaves the tapper active (no reason), other taps and services keep working', async () => {
  const { k } = mk()
  const inner = hook.waterfall<string>('owner/inner')
  const svc = service<{ get(): string }>('t/svc', { get: true })
  let tapperSetups = 0
  const heard: string[] = []
  await k.use([
    host.plugin({ name: 'owner', version: '1', publishes: [inner], run: (s: string, ctx: any) => ctx.call(inner, s) }),
    host.plugin({
      name: 'tapper',
      version: '1',
      provides: [svc],
      optional: ['owner'],
      taps: (tap) => [tap(inner, (s: string) => `${s}+T`)],
      note: (s: string) => void heard.push(s),
      setup() {
        tapperSetups++
        let n = 0
        return { provides: [provide(svc, { get: () => `svc${++n}` })] }
      },
    }),
    host.plugin({
      name: 'user',
      version: '1',
      deps: [svc],
      cmd: { get: (_s: string, ctx: any) => ctx.use(svc).get() },
    }),
  ])
  assert.equal(await k.root.call(host.run, 'x'), 'x+T')
  assert.equal(await k.root.call(host.cmd, 'get', ''), 'svc1')
  await k.disable('owner')
  await k.root.call(host.note, 'still observing')
  assert.deepEqual(heard, ['still observing'])
  assert.equal(await k.root.call(host.cmd, 'get', ''), 'svc2')
  const t = k.explain().plugins.find((p: any) => p.name === 'tapper')!
  assert.deepEqual([t.state, t.reason], ['active', undefined], 'an optional owner being away is not a problem')
  await k.enable('owner')
  assert.equal(await k.root.call(host.run, 'y'), 'y+T')
  assert.equal(tapperSetups, 1)
})

test('X7 tap order is identical across install permutations and 60 random upgrade/disable/enable cycles', async () => {
  const mkPlugins = (gen: number) => [
    host.plugin({
      name: 'e',
      version: `1.0.${gen}`,
      run: { order: 'post', handler: (s: string) => `${s}e` },
      room: () => ({ run: (s: string) => `${s}E` }),
    }),
    host.plugin({ name: 'a', version: `1.0.${gen}`, run: { order: 'pre', handler: (s: string) => `${s}a` } }),
    host.plugin({
      name: 'd',
      version: `1.0.${gen}`,
      before: ['e'],
      run: { order: 'post', handler: (s: string) => `${s}d` },
    }),
    host.plugin({
      name: 'b',
      version: `1.0.${gen}`,
      after: ['c'],
      run: (s: string) => `${s}b`,
      room: () => ({ run: (s: string) => `${s}B` }),
    }),
    host.plugin({
      name: 'c',
      version: `1.0.${gen}`,
      run: (s: string) => `${s}c`,
      cmd: { k1: () => 'c', k2: () => 'c' },
    }),
    host.plugin({
      name: 'f',
      version: `1.0.${gen}`,
      before: ['c'],
      run: (s: string) => `${s}f`,
      cmd: { k0: () => 'f', k2: () => 'f' },
    }),
  ]
  const observe = async (r: any) =>
    `${await r.call(host.run, '')}|${r.keys(host.cmd).join(',')}|${await r.call(host.cmd, 'k2', '')}`
  const baselineK = mk().k
  await baselineK.use(mkPlugins(0))
  const baseline = await observe(await baselineK.root.open(room, { id: 'r' }, 'r'))
  // permutations of installation
  for (const perm of [
    [5, 4, 3, 2, 1, 0],
    [2, 0, 4, 1, 5, 3],
    [3, 5, 1, 0, 2, 4],
  ]) {
    const { k } = mk()
    const ps = mkPlugins(0)
    for (const i of perm) await k.use(defined(ps[i]))
    assert.equal(await observe(await k.root.open(room, { id: 'r' }, 'r')), baseline)
  }
  // random reload cycles (seeded)
  const { k } = mk()
  await k.use(mkPlugins(0))
  const r = await k.root.open(room, { id: 'r' }, 'r')
  let seed = 7
  const rnd = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31
    return seed % n
  }
  for (let i = 1; i <= 60; i++) {
    const idx = rnd(6)
    const name = defined(mkPlugins(i)[idx]).name
    if (rnd(2) === 0) await k.use(defined(mkPlugins(i)[idx]))
    else {
      await k.disable(name)
      await k.enable(name)
    }
    assert.equal(await observe(r), baseline, `cycle ${i} (${name})`)
  }
  await k.settled()
})

test('X7b a before/after edge that contradicts the pre/post group is honoured or rejected (never silently dropped), deterministically', async () => {
  const outcomes = new Set<string>()
  for (const perm of [
    [0, 1],
    [1, 0],
  ]) {
    const { k } = mk()
    const ps = [
      host.plugin({ name: 'a', version: '1', run: { order: 'pre', handler: (s: string) => `${s}a` } }),
      host.plugin({ name: 'f', version: '1', before: ['a'], run: (s: string) => `${s}f` }),
    ]
    const errs: string[] = []
    for (const i of perm) await k.use(defined(ps[i])).catch((e: any) => errs.push(`${defined(ps[i]).name}:${e.code}`))
    const out = await k.root.call(host.run, '')
    outcomes.add(`${out}|${errs.join(',')}`)
    assert.ok(out === 'fa' || errs.length > 0, `f declared before: ['a'] but the call ran '${out}' with no error`)
  }
  assert.equal(outcomes.size, 1, `outcome depends on registration order: ${[...outcomes].join(' vs ')}`)
})
