// Adversarial error attribution: nesting, parallel/collect, services, timeouts, shared error objects.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { host, hook, KernelError, mk, provide, service, sleep } from './fixture.ts'

const culpritOf = (e: KernelError) => e.culprit.plugin

test('X9a collect with two taps failing concurrently: both reported, each attributed to its own plugin; survivors kept', async () => {
  const { k, errors } = mk()
  await k.use([
    host.plugin({
      name: 'a',
      version: '1',
      fan: async () => {
        await sleep(5)
        return 'a'
      },
    }),
    host.plugin({
      name: 'b',
      version: '1',
      fan: async () => {
        await sleep(5)
        throw new Error('b broke')
      },
    }),
    host.plugin({
      name: 'c',
      version: '1',
      fan: async () => {
        await sleep(5)
        throw new Error('c broke')
      },
    }),
  ])
  assert.deepEqual(await k.root.call(host.fan, 'x'), ['a'])
  assert.deepEqual(errors.map((e) => [e.plugin, e.hook]).sort(), [
    ['b', 'fan'],
    ['c', 'fan'],
  ])
})

test('X9b three-level nesting: outer frame is the first tapper, culprit is the innermost thrower, cause chain and stack survive', async () => {
  const { k } = mk()
  const mid = hook.first<[string], string>('a/mid')
  const deep = hook.waterfall<string>('b/deep')
  function cDeepFail(): never {
    throw new TypeError('deep failure')
  }
  await k.use([
    host.plugin({
      name: 'a',
      version: '1',
      publishes: [mid],
      run: async (s: string, ctx: any) => (await ctx.call(mid, s)) ?? s,
    }),
    host.plugin({
      name: 'b',
      version: '1',
      publishes: [deep],
      taps: (tap) => [tap(mid, async (s: string, ctx: any) => ctx.call(deep, s))],
    }),
    host.plugin({
      name: 'c',
      version: '1',
      taps: (tap) => [
        tap(deep, async () => {
          await sleep(1)
          cDeepFail()
        }),
      ],
    }),
  ])
  const err = await k.root.call(host.run, 'x').then(
    () => undefined,
    (e) => e as KernelError,
  )
  assert.ok(err instanceof KernelError)
  assert.equal(err.plugin, 'a')
  assert.equal(culpritOf(err), 'c')
  let e: unknown = err
  while (e instanceof KernelError) e = e.cause
  assert.ok(e instanceof TypeError)
  assert.match((e as Error).stack!, /cDeepFail/)
})

test('X9c an isolated failure inside a nested collect does not fail the outer waterfall; it is reported against the inner plugin', async () => {
  const { k, errors } = mk()
  const gather = hook.collect<[string], string>('a/gather')
  await k.use([
    host.plugin({
      name: 'a',
      version: '1',
      publishes: [gather],
      run: async (s: string, ctx: any) => `${s}${(await ctx.call(gather, s)).join('')}`,
    }),
    host.plugin({
      name: 'b',
      version: '1',
      taps: (tap) => [
        tap(gather, () => {
          throw new Error('b')
        }),
      ],
    }),
    host.plugin({ name: 'c', version: '1', taps: (tap) => [tap(gather, () => 'C')] }),
  ])
  assert.equal(await k.root.call(host.run, '>'), '>C')
  assert.deepEqual(
    errors.map((e) => [e.plugin, e.hook]),
    [['b', 'a/gather']],
  )
})

test("X9d a service provider throwing inside a consumer's tap: culprit is the provider, outer frame the consumer", async () => {
  const { k } = mk()
  const kv = service<{ get(): string }>('kv', { get: true })
  await k.use([
    host.plugin({
      name: 'kv',
      version: '1',
      provides: [kv],
      setup: () => ({
        provides: [
          provide(kv, {
            get: () => {
              throw new Error('disk on fire')
            },
          }),
        ],
      }),
    }),
    host.plugin({ name: 'consumer', version: '1', deps: [kv], run: (_s: string, ctx: any) => ctx.use(kv).get() }),
  ])
  const err = (await k.root.call(host.run, 'x').catch((e) => e)) as KernelError
  assert.equal(err.plugin, 'consumer')
  assert.equal(culpritOf(err), 'kv', 'the provider threw, so it is the culprit')
})

test('X9e a caller timeout on a parallel hook rejects the call and blames a hung plugin; hung taps see their signal abort', async () => {
  const { k } = mk()
  const saw: string[] = []
  const hang = (name: string) =>
    host.plugin({
      name,
      version: '1',
      par: (_s: string, ctx: any) =>
        new Promise<void>(() => {
          ctx.signal.addEventListener('abort', () => saw.push(name))
        }),
    })
  await k.use([hang('b'), hang('c')])
  const t0 = Date.now()
  const out = await k.root.call(host.par.with({ timeout: 40 }), 'x').then(
    () => 'resolved',
    (e: KernelError) => e,
  )
  assert.ok(Date.now() - t0 < 500)
  assert.ok(out instanceof KernelError, `a timed-out call must reject, got ${String(out)}`)
  assert.ok(['b', 'c'].includes((out as KernelError).plugin!))
  assert.deepEqual(saw.sort(), ['b', 'c'])
})

test('X9f one shared rejected promise awaited by two taps: each report carries only its own frame', async () => {
  const { k, errors } = mk()
  const shared = Promise.reject(new Error('shared failure'))
  shared.catch(() => undefined)
  await k.use([
    host.plugin({
      name: 'b',
      version: '1',
      fan: async () => {
        await shared
      },
    }),
    host.plugin({
      name: 'c',
      version: '1',
      fan: async () => {
        await shared
      },
    }),
  ])
  await k.root.call(host.fan, 'x')
  assert.deepEqual(errors.map((e) => e.plugin).sort(), ['b', 'c'])
  assert.notEqual(errors[0], errors[1])
})

test('X9g a caller timeout propagates to nested calls: a tap hung in a nested hook sees its signal abort and the outer call rejects', async () => {
  const { k } = mk()
  const inner = hook.notify<[string]>('a/inner')
  let nestedSaw = false
  await k.use([
    host.plugin({
      name: 'a',
      version: '1',
      publishes: [inner],
      run: async (s: string, ctx: any) => {
        await ctx.call(inner, s)
        return s
      },
    }),
    host.plugin({
      name: 'b',
      version: '1',
      taps: (tap) => [
        tap(
          inner,
          (_s: string, ctx: any) =>
            new Promise<void>((res) =>
              ctx.signal.addEventListener('abort', () => {
                nestedSaw = true
                res()
              }),
            ),
        ),
      ],
    }),
  ])
  const out = await k.root.call(host.run.with({ timeout: 40 }), 'x').then(
    () => 'resolved',
    (e: KernelError) => e.code,
  )
  await sleep(20)
  assert.notEqual(out, 'resolved')
  assert.equal(nestedSaw, true, "the nested tap must observe the caller's timeout without the author wiring it through")
})

test('E-toJSON-no-culprit §9.1 a KernelError serializes through toJSON with its code, message, frame and culprit', async () => {
  const { k } = mk()
  const e = await k.enable('nope').then(
    () => undefined,
    (x: unknown) => x,
  )
  assert.ok(e instanceof KernelError)
  assert.deepEqual(JSON.parse(JSON.stringify(e)), {
    code: 'UNKNOWN_PLUGIN',
    message: 'no installed plugin named nope',
    plugin: 'nope',
    phase: 'lifecycle',
    culprit: { plugin: 'nope', phase: 'lifecycle' },
  })
})

test('UB-branch message §9.1 (a plugin may throw anything): a thrown string is wrapped with its text in the message and kept as the cause', async () => {
  const { k, errors } = mk()
  const thrown: unknown = 'plain text'
  await k.use(
    host.plugin({
      name: 's',
      version: '1',
      note: () => {
        throw thrown
      },
    }),
  )
  await k.root.call(host.note, 'x')
  assert.deepEqual(
    errors.map((e) => [e.code, e.message, e.cause]),
    [['HANDLER', 's failed in note @ root: plain text', 'plain text']],
  )
})
