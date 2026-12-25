// Regression tests for the closing review of feishu-cc's M3 second batch (docs/kernel-spec.md §18.14). Each fails on
// the code before its fix, for the reason named in its title.
import { defined } from './defined.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createKernel,
  deferred,
  hook,
  host,
  KernelError,
  mk,
  msg,
  provide,
  room,
  service,
  sleep,
  tick,
  until,
} from './fixture.ts'

const svc = service<{ f(): string }>('svc', { f: true })

test('FX1-self-dep-name (§4.1 deps, §18.14): a plugin that names itself in deps is refused with INVALID at use(), and the kernel works on', async () => {
  const { k } = mk()
  await assert.rejects(k.use(host.plugin({ name: 'a', version: '1', deps: ['a'] })), {
    code: 'INVALID',
    message: 'a: deps names the plugin itself; a plugin needs no dependency on itself',
  })
  assert.deepEqual(k.explain().rejected, [
    { name: 'a', reason: 'a: deps names the plugin itself; a plugin needs no dependency on itself' },
  ])
  assert.deepEqual(await k.use(host.plugin({ name: 'z', version: '1' })), [
    { name: 'z', version: '1', state: 'active' },
  ])
  assert.deepEqual(
    k.explain().plugins.map((p) => p.name),
    ['z'],
  )
})

test('FX1-self-dep-service (§4.1 deps, §18.14): a plugin that requires a service it provides itself is refused with INVALID at use(); optional reaches its own service', async () => {
  const { k } = mk()
  const why =
    'a: deps lists service svc, which the plugin provides itself; a plugin needs no dependency on its own service (list it in optional to reach it through ctx.use)'
  await assert.rejects(
    k.use(host.plugin({ name: 'a', version: '1', deps: [svc], provides: [provide(svc, { f: () => 'own' })] })),
    { code: 'INVALID', message: why },
  )
  assert.deepEqual(k.explain().rejected, [{ name: 'a', reason: why }])
  assert.deepEqual(
    await k.use(
      host.plugin({ name: 'a', version: '2', optional: [svc], provides: [provide(svc, { f: () => 'own' })] }),
    ),
    [{ name: 'a', version: '2', state: 'active' }],
  )
})

test('FX1-self-dep-upgrade (§4.1 deps, §18.14): an upgrade of an active plugin to a version that depends on itself is refused, and the old version keeps serving', async () => {
  const { k } = mk()
  await k.use(host.plugin({ name: 'a', version: '1' }))
  await assert.rejects(k.use(host.plugin({ name: 'a', version: '2', deps: ['a'] })), { code: 'INVALID' })
  assert.deepEqual(
    k.explain().plugins.map((p) => `${p.name}@${p.version} ${p.state}`),
    ['a@1 active'],
  )
  await k.disable('a')
  assert.deepEqual(await k.enable('a'), { name: 'a', version: '1', state: 'active' })
  await k.root.close()
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.name, p.state, p.reason]),
    [['a', 'disabled', 'kernel closed']],
  )
})

test('FX1-layered-deps (§8.1 computed when read, §18.14): reading the status of a deep chain of waiting plugins does not grow exponentially with its depth', async () => {
  // Two plugins per layer, each requiring both of the layer below; the bottom layer waits for a plugin never installed.
  // Each layer's use() and explain() must stay far below the bound: a status that recursed through its requirements
  // doubled with every layer, and passed the bound near layer 20.
  const { k } = mk()
  const BOUND_MS = 1000
  for (let i = 0; i < 40; i++) {
    const below = `L${String(i - 1)}`
    const deps = i === 0 ? ['missing'] : [`${below}a`, `${below}b`]
    const started = performance.now()
    await k.use([
      host.plugin({ name: `L${String(i)}a`, version: '1', deps }),
      host.plugin({ name: `L${String(i)}b`, version: '1', deps }),
    ])
    k.explain()
    const ms = performance.now() - started
    assert.ok(ms < BOUND_MS, `layer ${String(i)} took ${String(Math.round(ms))} ms`)
  }
  assert.deepEqual(
    k.explain().plugins.find((p) => p.name === 'L39a')?.reason,
    'plugin L38a is inactive; plugin L38b is inactive',
  )
})

test('FX2-forged-scope-closed (§9.3, §18.14): a setup that throws a SCOPE_CLOSED of its own fails its activation once; only the kernel closing ends one quietly', async () => {
  const { k, errors } = mk()
  let runs = 0
  const setup = () => {
    runs++
    // Forged for the first runs only, so that code which retried would end in an assertion, not in a loop.
    if (runs <= 3) throw new KernelError('SCOPE_CLOSED', 'forged', { plugin: 'p', scope: 'root', phase: 'setup' })
    throw new Error('a later run')
  }
  await assert.rejects(k.use(host.plugin({ name: 'p', version: '1', setup })), { code: 'ACTIVATION_FAILED' })
  assert.equal(runs, 1)
  assert.deepEqual(
    errors.map((e) => e.code),
    ['ACTIVATION_FAILED'],
  )
  assert.equal(defined(k.explain().plugins[0]).state, 'failed')
})

test('FX3-onerror-throws (§3.4 onError, §9.3, §18.14): an onError that throws, or returns a rejected promise, changes nothing the kernel does: no rejection escapes, every operation settles as it would, and console.error gets what it threw', async (t) => {
  const printed = t.mock.method(console, 'error', () => undefined)
  const unhandled: unknown[] = []
  const onUnhandled = (e: unknown) => void unhandled.push(e)
  process.on('unhandledRejection', onUnhandled)
  try {
    // The second breaks the declared type on purpose: an async onError is assignable to it in TypeScript.
    const rejecting = (() => Promise.reject(new Error('onError broke'))) as unknown as (e: KernelError) => void
    for (const onError of [
      () => {
        throw new Error('onError broke')
      },
      rejecting,
    ]) {
      const log: string[] = []
      const k = createKernel(host, { onError, drainTimeoutMs: 100, disposeTimeoutMs: 100, setupTimeoutMs: 300 })
      // an activation that fails: use() rejects with ACTIVATION_FAILED, not with what onError threw
      await assert.rejects(
        k.use(
          host.plugin({
            name: 'f',
            version: '1',
            setup() {
              throw new Error('setup broke')
            },
          }),
        ),
        { code: 'ACTIVATION_FAILED' },
      )
      // a hook error under the report policy: the call goes on
      await k.use(
        host.plugin({
          name: 'n',
          version: '1',
          note: () => {
            throw new Error('tap broke')
          },
        }),
      )
      await k.root.call(host.note, 'x')
      // a scope handler that fails: the scope opens without it
      await k.use(
        host.plugin({
          name: 'r',
          version: '1',
          room: () => {
            throw new Error('room broke')
          },
        }),
      )
      const r = await k.root.open(room, { id: 'r' }, 'r')
      // a batch upgrade that fails, whose rollback disposes with errors: every member is rolled back
      const v = (name: string, version: string, fail: boolean) =>
        host.plugin({
          name,
          version,
          setup: () => {
            if (fail) throw new Error(`${name}@${version} broke`)
            return {
              dispose: () => {
                log.push(`${name}@${version} dispose`)
                throw new Error('dispose broke')
              },
            }
          },
        })
      await k.use([v('a', '1', false), v('b', '1', false)])
      await assert.rejects(k.use([v('a', '2', false), v('b', '2', true)]), { code: 'UPGRADE_FAILED' })
      assert.deepEqual(log, ['a@2 dispose'])
      // a retirement whose dispose throws: settled() resolves, and the plugin can come back
      await k.disable('a')
      await k.settled()
      assert.deepEqual(await k.enable('a'), { name: 'a', version: '1', state: 'active' })
      await r.close()
      await k.root.close()
      await k.settled()
      assert.deepEqual(
        k.explain().plugins.map((p) => [p.name, p.version, p.state]),
        [
          ['a', '1', 'disabled'],
          ['b', '1', 'disabled'],
          ['f', '1', 'disabled'],
          ['n', '1', 'disabled'],
          ['r', '1', 'disabled'],
        ],
      )
    }
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(unhandled, [])
    assert.ok(printed.mock.calls.length > 0)
    assert.ok(
      printed.mock.calls.every((c) => String(c.arguments[0]).startsWith('onError threw while it reported')),
      String(printed.mock.calls[0]?.arguments[0]),
    )
  } finally {
    process.off('unhandledRejection', onUnhandled)
  }
})

test('FX7-use-never-throws (§3.5 use, §18.14): use() of a plugin whose name cannot be read or printed returns a rejected promise (INVALID), never a synchronous throw', async () => {
  const { k } = mk()
  const unprintable = { name: Object.create(null) as unknown, version: '1' }
  const throwing = {
    get name(): string {
      throw new Error('getter broke')
    },
    version: '1',
  }
  for (const p of [unprintable, throwing]) {
    let result: Promise<unknown> = Promise.resolve()
    assert.doesNotThrow(() => {
      result = k.use(p as never)
    })
    await assert.rejects(result, { code: 'INVALID' })
  }
  assert.deepEqual(k.explain().rejected, [
    { name: '[object Object]', reason: "a plugin needs a name (no '#' or spaces)" },
    { name: 'undefined', reason: 'getter broke' },
  ])
})

test('FX7-staging-status (§8.1, §8.4 G13, §18.14): while an upgrade stages a version that no longer publishes a hook, a plugin tapping it is still active; it degrades at the commit', async () => {
  const { k } = mk()
  const h = hook.notify('p/h')
  await k.use(host.plugin({ name: 'p', version: '1', publishes: [h] }))
  await k.use(host.plugin({ name: 't', version: '1', taps: (tap) => [tap(h, () => undefined)] }))
  const gate = deferred()
  const upgrade = k.use(
    host.plugin({
      name: 'p',
      version: '2',
      setup: async () => {
        await gate.promise
      },
    }),
  )
  await tick()
  const states = () => k.explain().plugins.map((p) => `${p.name}@${p.version} ${p.state}`)
  assert.deepEqual(states(), ['p@1 active', 't@1 active'])
  gate.resolve()
  await upgrade
  assert.deepEqual(states(), ['p@2 active', 't@1 degraded'])
})

test("FX7-root-close-detaches (§3.6 close, §8.4 G14, §18.14): root.close() detaches the root's children at once, as close() detaches any scope from its parent, opening ones included", async () => {
  const { k } = mk()
  const gate = deferred()
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: async (d) => {
        if (d.id === 'b') await gate.promise
        return { dispose: () => undefined }
      },
    }),
  )
  await k.root.open(room, { id: 'a' }, 'a')
  const opening = k.root.open(room, { id: 'b' }, 'b')
  await tick()
  await k.root.close()
  assert.deepEqual(k.explain().scopes.children, [])
  gate.resolve()
  await assert.rejects(opening, { code: 'SCOPE_CLOSED' })
  await k.settled()
  assert.deepEqual(k.explain().scopes.children, [])
})

// ------------------------------------------------------------------ a fragment taken while it builds (§8.2, §18.14)
const HOW = ['ignores its signal', "rejects with its signal's reason", 'throws its own error on abort'] as const
type How = (typeof HOW)[number]
/** A handler that returns a fragment after 100 ms, unless it gives up when its signal aborts. */
const slowHandler = (how: How, log: string[], label: string) => (signal: AbortSignal) =>
  new Promise<{ dispose(r: string): void }>((resolve, reject) => {
    const t = setTimeout(() => {
      resolve({ dispose: (r) => void log.push(`${label} dispose ${r}`) })
    }, 100)
    if (how !== 'ignores its signal')
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(t)
          log.push(`${label} aborted`)
          reject(how === 'throws its own error on abort' ? new Error('gave up') : (signal.reason as Error))
        },
        { once: true },
      )
  })
/** What the log holds once everything settled: a handler that gave up returned nothing to dispose. */
const outcome = (how: How, label: string, reason: string) =>
  how === 'ignores its signal' ? [`${label} dispose ${reason}`] : [`${label} aborted`]

for (const how of HOW) {
  test(`FX4-taken-on-disable (§8.2, §18.14): a disable while an open builds the plugin's fragment aborts the build; a handler that ${how} fails nothing and reports nothing`, async () => {
    const { k, errors } = mk()
    const log: string[] = []
    const handler = slowHandler(how, log, 'room')
    await k.use(host.plugin({ name: 'p', version: '1', room: (_d, ctx) => handler(ctx.signal) }))
    const opening = k.root.open(room, { id: 'r' }, 'r')
    await tick()
    await k.disable('p')
    await opening
    await k.settled()
    assert.deepEqual(log, outcome(how, 'room', 'disable'))
    assert.deepEqual(errors, [])
    assert.deepEqual([defined(k.explain().plugins[0]).errors, defined(k.explain().scopes.children[0]).failed], [0, []])
  })

  test(`FX4-taken-on-close (§3.6 close, §8.2, §18.14): closing a scope while a child of it opens aborts the child's build; a handler that ${how} fails nothing and reports nothing`, async () => {
    const { k, errors } = mk()
    const log: string[] = []
    const handler = slowHandler(how, log, 'msg')
    await k.use(host.plugin({ name: 'p', version: '1', room: () => undefined, msg: (_d, ctx) => handler(ctx.signal) }))
    const r = await k.root.open(room, { id: 'r' }, 'r')
    const opening = r.open(msg, { id: 'm' }, 'm')
    await tick()
    await r.close()
    await assert.rejects(opening, { code: 'SCOPE_CLOSED' })
    await k.settled()
    assert.deepEqual(log, outcome(how, 'msg', 'close'))
    assert.deepEqual(errors, [])
    assert.equal(defined(k.explain().plugins[0]).errors, 0)
  })

  test(`FX4-taken-on-rollback (§8.3 check, §18.14): a failed upgrade aborts the new version's build in a scope opened during its staging; a handler that ${how} adds no failure, and use() rejects once it is gone`, async () => {
    const { k, errors } = mk()
    const log: string[] = []
    const gate = deferred()
    const handler = slowHandler(how, log, 'v2 r2')
    await k.use(host.plugin({ name: 'p', version: '1', room: () => ({ run: (s: string) => `${s}1` }) }))
    await k.root.open(room, { id: 'r1' }, 'r1')
    const upgrade = k.use(
      host.plugin({
        name: 'p',
        version: '2',
        room: async (d, ctx) => {
          if (d.id === 'r2') return handler(ctx.signal)
          await gate.promise
          throw new Error('v2 r1 broke')
        },
      }),
    )
    await tick()
    const r2 = k.root.open(room, { id: 'r2' }, 'r2') // opening: builds v1, then v2, which is still slow when v2 fails in r1
    await tick()
    gate.resolve()
    await assert.rejects(upgrade, { code: 'UPGRADE_FAILED' })
    assert.deepEqual(log, outcome(how, 'v2 r2', 'rollback')) // gone before use() rejects
    assert.equal(await (await r2).call(host.run, 'x'), 'x1')
    await k.settled()
    assert.deepEqual(
      errors.map((e) => e.code),
      ['UPGRADE_FAILED'],
    )
    assert.equal(defined(k.explain().plugins[0]).errors, 1) // v2's failure in r1, not the taken build in r2
  })
}

test("FX4-taken-at-commit (§8.3 commit, §18.14): an upgrade that commits while the old version still builds in an opening scope aborts that build after the commit step, so the handler's abort listener already sees the new version", async () => {
  const { k, errors } = mk()
  const log: string[] = []
  const seen: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: (_d, ctx) => {
        ctx.signal.addEventListener(
          'abort',
          () => {
            seen.push(
              k
                .explain()
                .plugins.map((p) => `${p.name}@${p.version} ${p.state}`)
                .join(),
            )
          },
          { once: true },
        )
        return slowHandler("rejects with its signal's reason", log, 'v1 r')(ctx.signal)
      },
    }),
  )
  const opening = k.root.open(room, { id: 'r' }, 'r')
  await tick()
  // v2 has no room handler, so the commit does not wait for the room to open
  assert.deepEqual(await k.use(host.plugin({ name: 'p', version: '2' })), [
    { name: 'p', version: '2', state: 'active' },
  ])
  await opening
  await k.settled()
  assert.deepEqual(seen, ['p@2 active'])
  assert.deepEqual(log, ['v1 r aborted'])
  assert.deepEqual(errors, [])
})

for (const path of ['disable', 'close of the parent'] as const) {
  test(`FX4-taken-times-out (§8.2, §18.14): a build taken by a ${path} that ignores its abort and runs past setupTimeoutMs is reported once, as TIMEOUT, and counts as no error of the plugin`, async () => {
    const { k, errors } = mk({ setup: 200 })
    // It ignores its abort, and fails on its own well after its timeout: that failure is not reported either.
    const never = () =>
      new Promise<undefined>((_, reject) => {
        setTimeout(() => {
          reject(new Error('late'))
        }, 400)
      })
    await k.use(
      host.plugin({ name: 'p', version: '1', room: path === 'disable' ? never : () => undefined, msg: never }),
    )
    if (path === 'disable') {
      const opening = k.root.open(room, { id: 'r' }, 'r')
      await tick()
      await k.disable('p')
      await opening
    } else {
      const r = await k.root.open(room, { id: 'r' }, 'r')
      const opening = r.open(msg, { id: 'm' }, 'm')
      await tick()
      await r.close()
      await assert.rejects(opening, { code: 'SCOPE_CLOSED' })
    }
    await k.settled()
    await sleep(300)
    const where = path === 'disable' ? 'root/room:r' : 'root/room:r/msg:m'
    assert.deepEqual(
      errors.map((e) => [e.code, e.phase, e.message]),
      [['TIMEOUT', 'setup', `p setup @ ${where} did not settle within 200ms`]],
    )
    assert.equal(defined(k.explain().plugins[0]).errors, 0)
  })
}

test('FX4-taken-resource (§4.6 misuse, §18.14): a handler that goes on after its build was taken gets ABORTED from ctx.resource, and a value it opens asynchronously meanwhile is closed at once', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  const seen: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: async (_d, ctx) => {
        const pending = ctx.resource(
          'late',
          async () => {
            await gate.promise
            return 'conn'
          },
          (v) => void seen.push(`closed ${v}`),
        )
        await gate.promise
        try {
          ctx.resource('sync', () => 'value')
        } catch (e) {
          seen.push((e as KernelError).code)
        }
        await pending.catch((e: unknown) => {
          seen.push(`late ${(e as KernelError).code}`)
        })
        return undefined
      },
    }),
  )
  const opening = k.root.open(room, { id: 'r' }, 'r')
  await tick()
  await k.disable('p')
  gate.resolve()
  await opening
  await k.settled()
  assert.deepEqual(seen, ['ABORTED', 'closed conn', 'late ABORTED'])
  assert.deepEqual(errors, [])
})

test('FX6-adopt-after-close (§4.6, §8.4 G4 G11, §18.14): a staging version adopting a value asynchronously when the scope closes neither adopts it nor closes it a second time', async () => {
  const { k, errors } = mk()
  const log: string[] = []
  const gate = deferred()
  const version = (v: string, slow: boolean) =>
    host.plugin({
      name: 'p',
      version: v,
      room: async (_d, ctx) => {
        await ctx.resource(
          'conn',
          async (prev: string | undefined) => {
            if (slow) await gate.promise
            return prev ?? 'conn#1'
          },
          (c) => void log.push(`v${v} closes ${c}`),
        )
        return { dispose: () => void log.push(`v${v} dispose`) }
      },
    })
  await k.use(version('1', false))
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const upgrade = k.use(version('2', true))
  await tick()
  await r.close()
  await until(() => log.length === 2) // v1 is disposed and closes the value; v2 still waits for its gate
  gate.resolve()
  assert.deepEqual(await upgrade, [{ name: 'p', version: '2', state: 'active' }])
  await k.settled()
  assert.deepEqual(log, ['v1 dispose', 'v1 closes conn#1'])
  assert.deepEqual(errors, [])
})

// ------------------------------------------------------------------ G10 at the commit (§8.3, §8.4 G10, §18.14, §18.15)
/** p@1 serves rooms; p@2's room handler waits for its room's gate, and fails in r2. r2 opens during the upgrade. */
function g10(oldSlowInR2: boolean) {
  const log: string[] = []
  const gates = { r1: deferred(), r2: deferred(), old: deferred() }
  const v1 = host.plugin({
    name: 'p',
    version: '1',
    room: async (d) => {
      if (d.id === 'r2' && oldSlowInR2) await gates.old.promise
      return { run: (s: string) => `${s}1`, dispose: (why: string) => void log.push(`v1 ${d.id} dispose ${why}`) }
    },
  })
  const v2 = host.plugin({
    name: 'p',
    version: '2',
    room: async (d) => {
      log.push(`v2 ${d.id} start`)
      await (d.id === 'r1' ? gates.r1 : gates.r2).promise
      if (d.id === 'r2') throw new Error('v2 broke in r2')
      return { run: (s: string) => `${s}2` }
    },
  })
  return { log, gates, v1, v2 }
}

test("FX5-commit-leaves-opening-builds (§8.3 commit, §8.4 G10, §18.15): an upgrade commits once the open scopes have built the new version, while a scope opened during its staging still builds it; a failure there is then the live version's, isolated, as in any scope opened after the commit", async () => {
  const { k, errors } = mk()
  const { log, gates, v1, v2 } = g10(false)
  await k.use(v1)
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const upgrade = k.use(v2)
  await tick()
  const opening = k.root.open(room, { id: 'r2' }, 'r2') // builds v1, then begins v2
  await until(() => log.includes('v2 r2 start'))
  gates.r1.resolve() // v2 is built in r1, the only open room: the upgrade commits with v2 still building in r2
  assert.deepEqual(await upgrade, [{ name: 'p', version: '2', state: 'active' }])
  gates.r2.resolve()
  const r2 = await opening
  assert.deepEqual([await r1.call(host.run, 'x'), await r2.call(host.run, 'x')], ['x2', 'x'])
  await k.settled()
  assert.deepEqual(
    log.filter((l) => l.includes('dispose')),
    ['v1 r1 dispose upgrade', 'v1 r2 dispose upgrade'],
  )
  assert.deepEqual(
    errors.map((e) => [e.code, e.message]),
    [['HANDLER', 'p failed in setup @ root/room:r2: v2 broke in r2']],
  )
  assert.deepEqual(
    k.explain().scopes.children.map((c) => [c.path, c.fragments, c.failed.length]),
    [
      ['root/room:r1', ['p'], 0],
      ['root/room:r2', [], 1],
    ],
  )
})

test('FX5-commit-before-build-begins (§8.4 G10, §18.14): a scope still opening whose open() has not begun the new version at the commit builds it afterwards as the live version, and a failure there is isolated, as in any scope opened after the commit', async () => {
  const { k, errors } = mk()
  const { log, gates, v1, v2 } = g10(true)
  await k.use(v1)
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const upgrade = k.use(v2)
  await tick()
  const opening = k.root.open(room, { id: 'r2' }, 'r2') // still building v1 at the commit
  await tick()
  gates.r1.resolve()
  assert.deepEqual(await upgrade, [{ name: 'p', version: '2', state: 'active' }])
  gates.old.resolve()
  await until(() => log.includes('v2 r2 start'))
  gates.r2.resolve()
  const r2 = await opening
  assert.deepEqual([await r1.call(host.run, 'x'), await r2.call(host.run, 'x')], ['x2', 'x'])
  await k.settled()
  assert.deepEqual(
    log.filter((l) => l.includes('dispose')),
    ['v1 r1 dispose upgrade', 'v1 r2 dispose upgrade'],
  )
  assert.deepEqual(
    errors.map((e) => [e.code, e.message]),
    [['HANDLER', 'p failed in setup @ root/room:r2: v2 broke in r2']],
  )
  assert.deepEqual(
    k.explain().scopes.children.map((c) => [c.path, c.fragments, c.failed.length]),
    [
      ['root/room:r1', ['p'], 0],
      ['root/room:r2', [], 1],
    ],
  )
})

test('FX6-failure-entry-healed (§6 isolation, §10 scopes[].failed, §18.14): a version that builds in a scope where its predecessor failed during the same open() clears that failure, as a commit does', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  await k.use([
    host.plugin({
      name: 'x',
      version: '1',
      room: () => {
        throw new Error('x1 broke')
      },
    }),
    host.plugin({
      name: 'y',
      version: '1',
      after: ['x'],
      room: async () => {
        await gate.promise
      },
    }), // keeps the room opening
  ])
  const opening = k.root.open(room, { id: 'r' }, 'r')
  await tick()
  await k.use(host.plugin({ name: 'x', version: '2', room: () => ({ run: (s: string) => `${s}!` }) }))
  gate.resolve()
  const r = await opening
  assert.equal(await r.call(host.run, 'x'), 'x!')
  assert.deepEqual(
    k.explain().scopes.children.map((c) => [c.fragments, c.failed]),
    [[['x'], []]],
  )
  assert.deepEqual(
    errors.map((e) => e.message),
    ['x failed in setup @ root/room:r: x1 broke'],
  )
})
