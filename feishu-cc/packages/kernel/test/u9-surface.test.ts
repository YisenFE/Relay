// feishu-cc ticket 20 (M3's U9, what was left): a keyed call whose key String() throws on is a KernelError, and a
// method deleted from an implementation after use() checked it fails as the provider's HANDLER (kernel spec §18.17).
// The ctx split is a type change: test/types/t7-ctx-kinds.ts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isKernelError } from '../src/api.ts'
import { hook, host, KernelError, mk, provide, service } from './fixture.ts'

// The two values of the prototype's Q8 (docs/research/host-prototype-services-events.md): String() of the first
// rethrows what its toString throws, String() of the second throws a TypeError. A key is typed string, so only plain
// JavaScript passes such a value: each is made by a function whose one signature says string and whose body returns
// what such a caller would.
const thrown = new Error('toString throws')
function throwing(): string
function throwing(): unknown {
  return {
    toString() {
      throw thrown
    },
  }
}
function bare(): string
function bare(): unknown {
  return { __proto__: null }
}
function fortyTwo(): string
function fortyTwo(): unknown {
  return 42
}

test('KK1 a host call of a keyed hook whose key String() throws on rejects with a KernelError INVALID, not reported to onError, and runs nothing', async () => {
  const cases: [string, string][] = [
    ['toString throws', throwing()],
    ['null prototype', bare()],
  ]
  for (const [what, key] of cases) {
    const { k, errors } = mk()
    const ran: string[] = []
    await k.use(
      host.plugin({
        name: 'p',
        version: '1',
        cmd: {
          go: (s) => {
            ran.push(s)
            return s
          },
        },
      }),
    )
    let call: Promise<unknown> = Promise.resolve()
    assert.doesNotThrow(() => {
      call = k.root.call(host.cmd, key, 'x')
    }, what)
    const e = await call.then(
      () => assert.fail(`${what}: resolved`),
      (x: unknown) => x,
    )
    assert.ok(isKernelError(e) && e instanceof KernelError, what)
    assert.equal(e.code, 'INVALID', what)
    assert.deepEqual([e.plugin, e.hook, e.scope, e.phase], [undefined, 'cmd', 'root', 'call'], what)
    assert.match(e.message, /^cannot call cmd: String\(\) of its key \(the first argument\) threw: /, what)
    if (what === 'toString throws') assert.equal(e.cause, thrown)
    else assert.ok(e.cause instanceof TypeError, what)
    assert.deepEqual(errors, [], `${what}: a caller mistake, not reported (§9.3)`)
    assert.deepEqual(ran, [], what)
    assert.deepEqual(k.explain().inflight, [], what)
    assert.equal(k.explain().plugins[0]?.errors, 0, `${what}: no plugin is blamed`)
  }
})

test("KK2 a plugin's ctx.call of its own keyed hook with such a key rejects with a KernelError INVALID in its frame, not reported", async () => {
  const { k, errors } = mk()
  const own = hook.first<[string], string>('p/own', { keyed: true })
  const caught: unknown[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      publishes: [own],
      note: async (_s, ctx) => {
        await ctx.call(own, throwing(), 'x').catch((e: unknown) => void caught.push(e))
      },
    }),
  )
  await k.root.call(host.note, 'n')
  assert.equal(caught.length, 1)
  const e = caught[0]
  assert.ok(isKernelError(e))
  assert.deepEqual(
    [e.code, e.plugin, e.hook, e.scope, e.phase, e.cause],
    ['INVALID', 'p', 'p/own', 'root', 'call', thrown],
  )
  assert.deepEqual(errors, [])
})

test('KK3 an unkeyed hook passes the same first argument to its handlers untouched, and a keyed call takes a key that is not a string as String() shows it', async () => {
  const { k, errors } = mk()
  const seen: unknown[] = []
  await k.use(host.plugin({ name: 'p', version: '1', note: (s) => void seen.push(s), cmd: { 42: (s) => `42:${s}` } }))
  const arg = throwing()
  await k.root.call(host.note, arg)
  assert.equal(seen[0], arg)
  assert.equal(await k.root.call(host.cmd, fortyTwo(), 'x'), '42:x')
  assert.deepEqual(errors, [])
})

test("X13-removed-after-binding a method deleted from a bound implementation fails, when called, as the provider's HANDLER: a TypeError from the call", async () => {
  const { k, errors } = mk()
  const kv = service<{ get(): string; put(v: string): void }>('kv', { get: true, put: true })
  const impl = { get: () => 'x', put: (_v: string) => undefined }
  let facade: { get(): string; put(v: string): void } | undefined
  await k.use([
    host.plugin({ name: 'half', version: '1', provides: [provide(kv, impl)] }),
    host.plugin({
      name: 'c',
      version: '1',
      deps: [kv],
      setup(ctx) {
        facade = ctx.use(kv)
      },
    }),
  ])
  Reflect.deleteProperty(impl, 'put') // the provider changes its implementation after use() checked it
  assert.equal(facade?.get(), 'x')
  let e: unknown
  try {
    facade.put('v')
  } catch (x) {
    e = x
  }
  assert.ok(isKernelError(e))
  assert.deepEqual(
    [e.code, e.plugin, e.hook, e.phase, e.culprit.plugin],
    ['HANDLER', 'half', 'kv.put', 'service', 'half'],
  )
  assert.ok(e.cause instanceof TypeError)
  assert.equal(k.explain().plugins.find((p) => p.name === 'half')?.errors, 1)
  assert.deepEqual(errors, [])
})

test('Q5-install-after-failure (§3.5): in a batch of installs, members ranked after the one whose setup failed are activated too, unless they depend on it', async () => {
  const { k } = mk()
  const e = await k
    .use([
      host.plugin({ name: 'a', version: '1' }),
      host.plugin({
        name: 'b',
        version: '1',
        setup() {
          throw new Error('b cannot start')
        },
      }),
      host.plugin({ name: 'c', version: '1', after: ['b'] }),
      host.plugin({ name: 'd', version: '1', deps: ['b'] }),
    ])
    .then(
      () => assert.fail('resolved'),
      (x: unknown) => x,
    )
  assert.ok(isKernelError(e))
  assert.deepEqual([e.code, e.plugin], ['ACTIVATION_FAILED', 'b'])
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.name, p.state]),
    [
      ['a', 'active'],
      ['b', 'failed'],
      ['c', 'active'],
      ['d', 'inactive'],
    ],
  )
})
