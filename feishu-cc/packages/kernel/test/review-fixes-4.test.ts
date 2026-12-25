// Regression tests for the incremental review of the closing review's fixes (docs/kernel-spec.md §18.15). Each fails on
// the code before its fix, for the reason named in its title.
import { defined } from './defined.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { message } from '../src/spec.ts'
import { deferred, host, KernelError, mk, msg, room, sleep, tick, until, within } from './fixture.ts'

// ------------------------------------------------------------------ the commit and builds in opening scopes (§8.3, G7, G10)
const OPS = ['use', 'enable', 'disable'] as const

for (const op of OPS) {
  test(`IR1-upgrade-handler-awaits-${op} (§8.4 G7 G10, §18.15): a room handler of the version being staged, run by an open() during the upgrade, that awaits ${op}() does not hold the upgrade: it commits at once, and the operation runs after it`, async () => {
    const { k, errors } = mk()
    const log: string[] = []
    const gate = deferred()
    await k.use(host.plugin({ name: 'q', version: '1' }))
    await k.use(host.plugin({ name: 'p', version: '1', room: () => ({}) }))
    await k.root.open(room, { id: 'r1' }, 'r1')
    const upgrade = k.use(
      host.plugin({
        name: 'p',
        version: '2',
        room: async (d) => {
          if (d.id === 'r1') {
            await gate.promise
            return {}
          } // keeps the upgrade staging
          const run =
            op === 'use'
              ? k.use(host.plugin({ name: 'z', version: '1' }))
              : op === 'enable'
                ? k.enable('q')
                : k.disable('q')
          await run
          log.push(`${op} done`)
          return {}
        },
      }),
    )
    await tick()
    const opening = k.root.open(room, { id: 'r2' }, 'r2') // the root of v2 is built: this open builds v2 here
    await tick()
    gate.resolve()
    const started = performance.now()
    assert.deepEqual(await upgrade, [{ name: 'p', version: '2', state: 'active' }])
    assert.ok(performance.now() - started < 500, 'the upgrade waited for the operation its handler awaits')
    log.push('upgrade done')
    await opening
    assert.deepEqual(log, ['upgrade done', `${op} done`])
    assert.deepEqual(errors, [])
  })
}

test('IR1-activation-handler-awaits-disable (§8.4 G7, §18.15): a first activation held by an open room is not held by a room opening meanwhile whose handler awaits disable(): it commits at once, and the disable runs after it', async () => {
  const { k, errors } = mk()
  const log: string[] = []
  const gate = deferred()
  await k.use(host.plugin({ name: 'q', version: '1' }))
  await k.root.open(room, { id: 'r1' }, 'r1')
  const activation = k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: async (d) => {
        if (d.id === 'r1') {
          await gate.promise
          return {}
        }
        await k.disable('q')
        log.push('disable done')
        return {}
      },
    }),
  )
  await tick()
  const opening = k.root.open(room, { id: 'r2' }, 'r2')
  await tick()
  gate.resolve()
  const started = performance.now()
  assert.deepEqual(await activation, [{ name: 'p', version: '1', state: 'active' }])
  assert.ok(performance.now() - started < 500, 'the activation waited for the operation its handler awaits')
  log.push('activation done')
  await opening
  assert.deepEqual(log, ['activation done', 'disable done'])
  assert.deepEqual(
    k
      .explain()
      .plugins.map((p) => `${p.name} ${p.state}`)
      .sort(),
    ['p active', 'q disabled'],
  )
  assert.deepEqual(errors, [])
})

test('IR2-commit-not-deferred-by-opens (§8.3 commit, §8.4 G10, §18.15): rooms that keep opening during an upgrade, each building the new version, do not defer its commit: it commits once the open rooms have built it', async () => {
  const { k, errors } = mk()
  const gates = new Map<string, { promise: Promise<void>; resolve: () => void }>()
  const gate = (id: string) => {
    const g = gates.get(id) ?? deferred()
    gates.set(id, g)
    return g
  }
  await k.use(host.plugin({ name: 'p', version: '1', room: () => ({ run: (s: string) => `${s}1` }) }))
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const upgrade = k.use(
    host.plugin({
      name: 'p',
      version: '2',
      room: async (d) => {
        await gate(d.id).promise
        return { run: (s: string) => `${s}2` }
      },
    }),
  )
  await tick()
  const up = { settled: false }
  void upgrade.then(() => {
    up.settled = true
  })
  const opening = [k.root.open(room, { id: 'r2' }, 'r2')]
  await until(() => gates.has('r2'))
  gate('r1').resolve() // every open room has built v2
  for (let i = 3; i <= 5 && !up.settled; i++) {
    // each new room begins v2 before the one before it has built it
    opening.push(k.root.open(room, { id: `r${String(i)}` }, `r${String(i)}`))
    await until(() => gates.has(`r${String(i)}`) || up.settled)
    gate(`r${String(i - 1)}`).resolve()
    await tick()
  }
  assert.ok(up.settled, 'the upgrade waited for builds in rooms still opening')
  assert.deepEqual(await upgrade, [{ name: 'p', version: '2', state: 'active' }])
  for (const g of gates.values()) g.resolve()
  const rooms = await Promise.all(opening)
  assert.deepEqual(
    await Promise.all([r1, ...rooms].map((r) => r.call(host.run, 'x'))),
    [r1, ...rooms].map(() => 'x2'),
  )
  assert.deepEqual(errors, [])
})

test('IR3-taken-build-not-waited (§8.3 commit, §18.15): a build of the new version in an opening scope that a close takes while it ignores its abort does not hold the upgrade', async () => {
  const { k, errors } = mk()
  const log: string[] = []
  const gate = deferred()
  const slow = deferred()
  await k.use(host.plugin({ name: 'p', version: '1', room: () => ({}), msg: () => ({}) }))
  const r2 = await k.root.open(room, { id: 'r2' }, 'r2')
  await k.root.open(room, { id: 'r1' }, 'r1')
  const upgrade = k.use(
    host.plugin({
      name: 'p',
      version: '2',
      room: async (d) => {
        if (d.id === 'r1') await gate.promise
        log.push(`v2 ${d.id}`)
        return {}
      },
      msg: async () => {
        await slow.promise
        return {}
      }, // ignores its signal
    }),
  )
  await until(() => log.includes('v2 r2'))
  const m = r2.open(msg, { id: 'm' }, 'm') // builds v2's msg handler, which does not end until the end of the test
  await tick()
  gate.resolve()
  await tick()
  void r2.close() // takes m's build
  let settled = false
  void upgrade.then(() => {
    settled = true
  })
  await until(() => settled, 500).catch(() => undefined)
  assert.ok(settled, 'the upgrade waited for a build that a close had taken')
  assert.deepEqual(await upgrade, [{ name: 'p', version: '2', state: 'active' }])
  slow.resolve()
  await assert.rejects(m, { code: 'SCOPE_CLOSED' })
  await k.settled()
  assert.deepEqual(errors, [])
})

test('IR-setup-open-handler-reentrant (§8.4 G7, §18.15): a handler run by an open() that a setup() calls runs within that operation: a lifecycle operation it requests fails with REENTRANT, and the activation goes on', async () => {
  const { k, errors } = mk()
  await k.use(host.plugin({ name: 'q', version: '1' }))
  const seen: unknown[] = []
  await k.use(
    host.plugin({
      name: 'b',
      version: '1',
      room: async () => {
        await k.disable('q').then(
          () => seen.push('disabled'),
          (e: unknown) => seen.push((e as KernelError).code),
        )
        return {}
      },
    }),
  )
  const activation = await within(
    k.use(
      host.plugin({
        name: 'a',
        version: '1',
        setup: async () => {
          await k.root.open(room, { id: 'ra' }, 'ra')
        },
      }),
    ),
    2000,
  )
  assert.notEqual(activation, 'TIMEOUT')
  assert.deepEqual(seen, ['REENTRANT'])
  await k.settled()
  assert.deepEqual(Object.fromEntries(k.explain().plugins.map((p) => [p.name, p.state])), {
    a: 'active',
    b: 'active',
    q: 'active',
  })
  assert.deepEqual(errors, [])
})

test("IR-rollback-holds-for-awaiting-handler (§8.4 G7, §18.15): a rollback waits for the new version's build in a scope opened during the upgrade; a handler there that awaits a lifecycle operation instead of giving up on its signal holds the rollback until setupTimeoutMs", async () => {
  const { k, errors } = mk({ setup: 300 })
  const log: string[] = []
  const gate = deferred()
  await k.use(host.plugin({ name: 'q', version: '1' }))
  await k.use(host.plugin({ name: 'p', version: '1', room: () => ({ run: (s: string) => `${s}1` }) }))
  await k.root.open(room, { id: 'r1' }, 'r1')
  const upgrade = k.use(
    host.plugin({
      name: 'p',
      version: '2',
      room: async (d) => {
        if (d.id === 'r1') {
          await gate.promise
          throw new Error('v2 r1 broke')
        }
        await k.disable('q') // queued behind the upgrade, which waits for this build to end before it rejects
        log.push('disable done')
        return {}
      },
    }),
  )
  await tick()
  const opening = k.root.open(room, { id: 'r2' }, 'r2')
  await tick()
  const started = performance.now()
  gate.resolve()
  await assert.rejects(upgrade, { code: 'UPGRADE_FAILED' })
  assert.ok(performance.now() - started >= 250, 'the rollback did not wait for the build it took')
  assert.equal(await (await opening).call(host.run, 'x'), 'x1')
  await until(() => log.includes('disable done'))
  await k.settled()
  assert.deepEqual(
    errors.map((e) => e.code),
    ['TIMEOUT', 'UPGRADE_FAILED'],
  )
})

// ------------------------------------------------------------------ a thrown value nothing can show (§9.3)
const trap = () => {
  throw new Error('trap')
}
const made = (proto: object | null): unknown => Object.create(proto)
const revoked = (target: object): unknown => {
  const r = Proxy.revocable(target, {})
  r.revoke()
  return r.proxy
}
/**
 * Values a plugin may throw that String() cannot convert, each with what an error says of it: what
 * Object.prototype.toString shows, and when that throws too, a constant.
 */
const UNPRINTABLE: readonly { what: string; make: () => unknown; says: string }[] = [
  { what: 'a null-prototype object', make: () => made(null), says: '[object Object]' },
  {
    what: 'an Error whose message is an object',
    make: () => Object.assign(new Error('x'), { message: made(null) }),
    says: '[object Object]',
  },
  {
    what: 'an Error whose message getter throws',
    make: () => Object.defineProperty(new Error(), 'message', { get: trap }),
    says: '[object Error]',
  },
  {
    what: 'a Proxy whose getPrototypeOf trap throws',
    make: () => new Proxy({}, { getPrototypeOf: trap }),
    says: '[object Object]',
  },
  {
    what: 'an object whose Symbol.toPrimitive and Symbol.toStringTag both throw',
    make: () => ({
      [Symbol.toPrimitive]: trap,
      get [Symbol.toStringTag]() {
        return trap()
      },
    }),
    says: '[unprintable value]',
  },
  { what: 'a Proxy whose get trap throws', make: () => new Proxy({}, { get: trap }), says: '[unprintable value]' },
  { what: 'a revoked Proxy', make: () => revoked({}), says: '[unprintable value]' },
  { what: 'a revoked Proxy of a function', make: () => revoked(() => undefined), says: '[unprintable value]' },
  {
    what: 'a Proxy of a KernelError whose get trap throws',
    make: () => new Proxy(new KernelError('HANDLER', 'inner', { plugin: 'p', phase: 'setup' }), { get: trap }),
    says: '[unprintable value]',
  },
  { what: 'an object made from KernelError.prototype', make: () => made(KernelError.prototype), says: '' },
]

test('IR4-message-never-throws (§9.3, §18.15): what an error says is a string for any thrown value: its message when that is a string, else the value as String() shows it, else as Object.prototype.toString does, else a constant', () => {
  for (const { what, make, says } of UNPRINTABLE) assert.equal(message(make()), says, what)
  assert.equal(message(new Error('plain')), 'plain')
  assert.equal(message(Object.assign(new Error('x'), { message: 42 })), '42')
  assert.equal(message('text'), 'text')
  assert.equal(message(undefined), 'undefined')
})

for (const { what, make, says } of UNPRINTABLE) {
  test(`IR4-setup-throws-unprintable (§4.6, §9.3, §18.15): a setup that throws ${what} still has the resources it opened closed, and fails its activation as any other failure`, async () => {
    const { k, errors } = mk()
    const log: string[] = []
    // The setup yields once before it throws, and the activation is bounded: a kernel that retried a failed plugin for
    // good would otherwise hold the test file in a loop of microtasks that no test timeout can end.
    const activation = k.use(
      host.plugin({
        name: 'p',
        version: '1',
        setup: async (ctx) => {
          ctx.resource(
            'r',
            () => 'v',
            () => void log.push('closed'),
          )
          await tick()
          throw make()
        },
      }),
    )
    const failed = `activation of p@1 failed and was rolled back: p failed in setup @ root: ${says}`
    await assert.rejects(within(activation, 2000), { code: 'ACTIVATION_FAILED', message: failed })
    assert.equal(await within(k.settled(), 2000), undefined)
    assert.deepEqual(log, ['closed'])
    assert.deepEqual(
      errors.map((e) => e.code),
      ['ACTIVATION_FAILED'],
    )
    const p = defined(k.explain().plugins[0])
    assert.deepEqual([p.errors, p.lastError], [1, failed])
  })

  test(`IR4-late-and-dispose-unprintable (§4.6, §9.3, §18.15): ${what}, thrown by a handler after its timeout or by a resource's close, is reported like any other, the retirement goes on to close the other resources, and nothing rejects unhandled`, async (t) => {
    const unhandled: unknown[] = []
    const onUnhandled = (e: unknown) => void unhandled.push(e)
    process.on('unhandledRejection', onUnhandled)
    t.after(() => {
      process.off('unhandledRejection', onUnhandled)
    })
    const { k, errors } = mk({ setup: 30 })
    const log: string[] = []
    await k.use(
      host.plugin({
        name: 'p',
        version: '1',
        room: async () => {
          await sleep(60)
          throw make()
        },
      }),
    )
    await k.use(
      host.plugin({
        name: 'c',
        version: '1',
        setup: (ctx) => {
          ctx.resource(
            'a',
            () => 'a',
            () => void log.push('a closed'),
          )
          ctx.resource(
            'b',
            () => 'b',
            () => {
              throw make()
            },
          ) // resources close in reverse: b first
        },
      }),
    )
    await k.root.open(room, { id: 'r' }, 'r')
    await sleep(100)
    await k.disable('c')
    assert.equal(await within(k.settled(), 2000), undefined)
    await sleep(20)
    assert.deepEqual(log, ['a closed'])
    assert.equal(unhandled.length, 0)
    assert.deepEqual(
      errors.map((e) => [e.code, e.phase, e.plugin]),
      [
        ['TIMEOUT', 'setup', 'p'],
        ['HANDLER', 'setup', 'p'],
        ['HANDLER', 'dispose', 'c'],
      ],
    )
    assert.ok(
      errors.slice(1).every((e) => e.message.endsWith(`: ${says}`)),
      errors.map((e) => e.message).join('\n'),
    )
  })

  test(`IR4-use-unprintable-getter (§3.5 use, §18.15): use() of a plugin object whose getter throws ${what} returns a rejected promise (INVALID), never a synchronous throw`, async () => {
    const { k } = mk()
    const p = {
      name: 'p',
      version: '1',
      get deps(): string[] {
        throw make()
      },
    }
    let result: Promise<unknown> = Promise.resolve()
    assert.doesNotThrow(() => {
      result = k.use(p)
    })
    await assert.rejects(result, { code: 'INVALID', message: says })
  })

  test(`IR4-call-aborted-unprintable (§5, §9.3, §18.15): a call that its caller aborts with ${what} while a handler runs rejects with ABORTED, saying so, and throws nothing elsewhere`, async () => {
    const { k } = mk()
    const started = deferred()
    await k.use(
      host.plugin({
        name: 'p',
        version: '1',
        run: () => {
          started.resolve()
          return new Promise<string>(() => undefined)
        },
      }),
    )
    const caller = new AbortController()
    const call = k.root.call(host.run.with({ signal: caller.signal }), 'x')
    await started.promise
    caller.abort(make())
    await assert.rejects(within(call, 2000), {
      code: 'ABORTED',
      message: `run was aborted while p was handling it: ${says}`,
    })
  })
}
