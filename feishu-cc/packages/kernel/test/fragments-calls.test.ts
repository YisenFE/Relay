// These tests were added after implementation ticket 02's independent review: each pins a spec clause about fragments,
// resources, hook kinds, services, calls or retention (§4.3–§4.6, §5, §6, §8.2, §8.4) that a mutant showed unguarded.
import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import { test } from 'node:test'
import {
  createKernel,
  defineHost,
  deferred,
  hook,
  host,
  KernelError,
  mk,
  provide,
  room,
  service,
  tick,
  until,
  type DisposeReason,
} from './fixture.ts'

/** Ref'd timers only: the fixture's own bounded waits are unref'd and not counted. */
const timers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length

// ---------------------------------------------------------------- fragments (§4.3, §4.4, §8.2)

test('F-late-fragment-not-disposed §8.2 (handler times out -> abandoned -> disposed rollback): a setup() that settles after its timeout still gets the fragment it returns disposed, with rollback', async () => {
  const { k } = mk({ setup: 20 })
  const gate = deferred()
  const disposed: DisposeReason[] = []
  const late = k.use(
    host.plugin({
      name: 'late',
      version: '1.0.0',
      async setup() {
        await gate.promise
        return {
          dispose: (why) => {
            disposed.push(why)
          },
        }
      },
    }),
  )
  await assert.rejects(late, { code: 'ACTIVATION_FAILED' })
  assert.deepEqual(disposed, [], 'nothing returned yet')
  gate.resolve() // the handler settles after its timeout, returning a fragment with a dispose()
  await tick() // the late fragment is disposed within promise jobs, before the next macrotask
  assert.deepEqual(disposed, ['rollback'])
})

test('UB-gap Runtime.build §8.2 (handler times out -> abandoned): a setup() that settles after its timeout with nothing to return reports only the timeout', async () => {
  const { k, errors } = mk({ setup: 20 })
  const gate = deferred()
  const late = k.use(
    host.plugin({
      name: 'late',
      version: '1.0.0',
      async setup() {
        await gate.promise
      },
    }),
  )
  await assert.rejects(late, { code: 'ACTIVATION_FAILED' })
  gate.resolve() // the handler settles after its timeout, returning undefined: there is no late fragment to dispose
  await tick()
  assert.deepEqual(
    errors.map((e) => `${e.code}/${e.phase}: ${e.message}`),
    [
      'ACTIVATION_FAILED/setup: activation of late@1.0.0 failed and was rolled back: late setup @ root did not settle within 20ms',
    ],
  )
})

test('F-invalid-fragment-dispose-skipped F-abandon-reason §8.2 (handler throws -> abandoned -> disposed rollback): a handler returning an invalid fragment is abandoned, and the dispose() it returned runs once, with rollback', async () => {
  const { k } = mk()
  const disposed: DisposeReason[] = []
  const bad = {
    name: 'bad',
    version: '1.0.0',
    setup: () => ({
      nonsense: 1,
      dispose: (why: DisposeReason) => {
        disposed.push(why)
      },
    }),
  }
  await assert.rejects(k.use(bad), { code: 'ACTIVATION_FAILED', message: /unknown key 'nonsense'/ })
  assert.deepEqual(disposed, ['rollback'])
})

test('F-signal-not-aborted-on-dispose §4.4 (setup ctx.signal: aborted when this fragment is disposed): the signal of setup() and of a scope handler aborts when its fragment is disposed', async () => {
  const { k } = mk()
  let rootSignal!: AbortSignal
  let roomSignal!: AbortSignal
  await k.use(
    host.plugin({
      name: 'p',
      version: '1.0.0',
      setup(ctx) {
        rootSignal = ctx.signal
      },
      room(_data, ctx) {
        roomSignal = ctx.signal
      },
    }),
  )
  const r = await k.root.open(room, { id: 'r' }, 'r')
  assert.deepEqual([rootSignal.aborted, roomSignal.aborted], [false, false])
  await r.close()
  await k.settled()
  assert.deepEqual(
    [rootSignal.aborted, roomSignal.aborted],
    [false, true],
    'the room fragment is disposed with its scope',
  )
  await k.disable('p')
  await k.settled()
  assert.equal(rootSignal.aborted, true, 'the root fragment is disposed on disable')
})

// feishu-cc's M5 ticket 15: a plugin may keep its generations in a stack that each joins in setup() and leaves when
// its setup signal aborts, and hand outside work to the newest (feishu-cc's spec §8.1, the attached stack). That holds
// only if the signal aborts no later than the step that disposes the fragment, and before its dispose() runs.
/** `p` at version `v`, whose setup logs its signal's abort and whose dispose logs whether the signal had aborted. */
const logged = (log: string[], v: string, inRoom?: () => never) =>
  host.plugin({
    name: 'p',
    version: v,
    setup(ctx) {
      ctx.signal.addEventListener('abort', () => void log.push(`${v} aborted`))
      return {
        dispose: (why: DisposeReason) => void log.push(`${v} dispose(${why}), aborted: ${String(ctx.signal.aborted)}`),
      }
    },
    room: inRoom,
  })
const noRoom = () => {
  throw new Error('no room')
}

test('F-signal-aborted-after-dispose §4.4 (setup ctx.signal: aborted before dispose() starts): the old generation of an upgrade, the new one of an upgrade rolled back and a disabled one each have their setup signal aborted when their dispose() starts', async () => {
  const { k, errors } = mk()
  const log: string[] = []
  await k.use(logged(log, '1'))
  await k.use(logged(log, '2'))
  await k.settled()
  await k.root.open(room, { id: 'r' }, 'r')
  await assert.rejects(k.use(logged(log, '3', noRoom)), { code: 'UPGRADE_FAILED' })
  await k.settled()
  await k.disable('p')
  await k.settled()
  assert.deepEqual(log, [
    '1 aborted',
    '1 dispose(upgrade), aborted: true',
    '3 aborted',
    '3 dispose(rollback), aborted: true',
    '2 aborted',
    '2 dispose(disable), aborted: true',
  ])
  assert.deepEqual(
    errors.map((e) => e.code),
    ['UPGRADE_FAILED'],
  )
})

test('F-signal-abort-deferred §4.4 (setup ctx.signal: aborted in the step that disposes the fragment): generations that join a stack in setup() and leave it on their signal never hand work to a disposed one: a service call through the top of the stack at every turn of the microtask queue never meets STALE across an upgrade, a rollback and a disable', async () => {
  const { k, errors } = mk()
  const core = service<{ take(work: string): void }>('core/take', { take: true })
  const taken = new Set<string>()
  await k.use(
    host.plugin({ name: 'core', version: '1', provides: [provide(core, { take: (w) => void taken.add(w) })] }),
  )
  const stack: { v: string; take(work: string): void }[] = []
  const p = (v: string, inRoom?: () => never) =>
    host.plugin({
      name: 'p',
      version: v,
      deps: [core],
      setup(ctx) {
        const facade = ctx.use(core)
        const me = {
          v,
          take: (work: string) => {
            facade.take(work)
          },
        }
        stack.push(me)
        ctx.signal.addEventListener('abort', () => void stack.splice(stack.indexOf(me), 1))
      },
      room: inRoom,
    })
  await k.use(p('1'))
  const run = { done: false, turns: 0 }
  const steps = (async () => {
    await k.use(p('2'))
    await k.settled()
    await k.root.open(room, { id: 'r' }, 'r')
    await assert.rejects(k.use(p('3', noRoom)), { code: 'UPGRADE_FAILED' })
    await k.settled()
    await k.disable('p')
    await k.settled()
  })().finally(() => {
    run.done = true
  })
  const refused: string[] = []
  // Bounded, so a kernel that waited for a timer here would fail the test instead of starving the event loop.
  for (; !run.done && run.turns < 100_000; run.turns++) {
    const top = stack.at(-1)
    try {
      top?.take(top.v)
    } catch (e) {
      refused.push(`${String(top?.v)}: ${e instanceof KernelError ? e.code : String(e)}`)
    }
    await Promise.resolve()
  }
  await steps
  assert.ok(run.turns < 100_000, 'the steps ran to their end while the work was handed out')
  assert.deepEqual(refused, [], 'no generation was handed work once its fragment was disposed')
  assert.deepEqual([...taken].sort(), ['1', '2', '3'], 'each generation took work while it was the newest')
  assert.deepEqual(stack, [])
  assert.deepEqual(
    errors.map((e) => e.code),
    ['UPGRADE_FAILED'],
  )
})

// ---------------------------------------------------------------- resources (§4.6, G4, K5)

test('G4-close-order-forward G4-dispose-after-resources §4.6 Closing: a disposed fragment runs dispose(reason) first, then closes its resources in reverse registration order', async () => {
  const { k } = mk()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1.0.0',
      setup(ctx) {
        for (const key of ['a', 'b', 'c'])
          ctx.resource(
            key,
            () => key,
            (v) => {
              log.push(`close ${v}`)
            },
          )
        return {
          dispose: (why) => {
            log.push(`dispose ${why}`)
          },
        }
      },
    }),
  )
  await k.disable('p')
  await k.settled()
  assert.deepEqual(log, ['dispose disable', 'close c', 'close b', 'close a'])
})

test('G4-adopt-undefined §4.6 previous (adopted: previous itself, ===, not undefined): an undefined value is never adopted, so each version closes its own', async () => {
  const { k } = mk()
  const closed: string[] = []
  const p = (version: string) =>
    host.plugin({
      name: 'p',
      version,
      setup(ctx) {
        ctx.resource(
          'u',
          () => undefined,
          () => {
            closed.push(version)
          },
        )
      },
    })
  await k.use(p('1.0.0'))
  await k.use(p('2.0.0'))
  await k.settled()
  assert.deepEqual(closed, ['1.0.0'], 'declined: the old version closes its value when it retires')
  await k.disable('p')
  await k.settled()
  assert.deepEqual(closed, ['1.0.0', '2.0.0'])
})

test('K5-late-adopted-closed §4.6 Misuse, G4 (rollback never closes an adopted value): previous arriving after its build was abandoned is ABORTED and not closed; the live version keeps it', async () => {
  const { k } = mk({ setup: 20 })
  type Conn = { id: number; open: boolean }
  const closed: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1.0.0',
      setup(ctx) {
        const conn = ctx.resource(
          'conn',
          (): Conn => ({ id: 1, open: true }),
          (c) => {
            c.open = false
            closed.push(`v1 closed conn ${c.id}`)
          },
        )
        return { cmd: { conn: () => `conn ${conn.id} ${conn.open ? 'open' : 'CLOSED'}` } }
      },
    }),
  )
  const gate = deferred()
  let late!: Promise<Conn>
  const upgrade = k.use(
    host.plugin({
      name: 'p',
      version: '2.0.0',
      async setup(ctx) {
        late = ctx.resource(
          'conn',
          async (previous: Conn | undefined) => {
            await gate.promise
            return previous!
          },
          (c) => {
            c.open = false
            closed.push(`v2 closed conn ${c.id}`)
          },
        )
        await late
      },
    }),
  )
  await assert.rejects(upgrade, { code: 'UPGRADE_FAILED' }) // v2's setup timed out while its open was still pending
  gate.resolve() // the open now returns previous: the live version's value
  await assert.rejects(late, { code: 'ABORTED' })
  await tick()
  assert.deepEqual(closed, [], 'the live version still holds it')
  assert.equal(await k.root.call(host.cmd, 'conn', 'x'), 'conn 1 open')
  await k.disable('p')
  await k.settled()
  assert.deepEqual(closed, ['v1 closed conn 1'], 'closed once, by its last holder')
})

// ---------------------------------------------------------------- hook kinds (§5)

test('C-waterfall-null-replaces §5 waterfall (null/undefined keeps the value): a handler returning null keeps the value', async () => {
  const { k } = mk()
  await k.use([
    host.plugin({ name: 'a', version: '1.0.0', run: (s) => `${s}a` }),
    host.plugin({ name: 'b', version: '1.0.0', after: ['a'], run: () => null }),
    host.plugin({ name: 'c', version: '1.0.0', after: ['b'], run: (s) => `${s}c` }),
  ])
  assert.equal(await k.root.call(host.run, '>'), '>ac')
})

test('C-collect-drops-null §5 collect (undefined contributes nothing): null is a value and is collected, undefined is not', async () => {
  const values = defineHost({ co: hook.collect<[], string | null>('co') })
  const k = createKernel(values, { onError: () => {} })
  await k.use([
    values.plugin({ name: 'a', version: '1.0.0', co: () => null }),
    values.plugin({ name: 'b', version: '1.0.0', after: ['a'], co: () => undefined }),
    values.plugin({ name: 'c', version: '1.0.0', after: ['b'], co: () => 'c' }),
  ])
  assert.deepEqual(await k.root.call(values.co), [null, 'c'])
})

// ---------------------------------------------------------------- calls and services (§4.4, §4.5, §6, G9)

test('G9-aborted-call-runs-next-tap §8.4 G9 (an aborted call runs no plugin code through a nested hook call): a nested call made after the call was aborted rejects ABORTED and runs no tap', async () => {
  const { k } = mk()
  const inner = hook.notify<[string]>('owner/inner')
  const started = deferred()
  const gate = deferred()
  const nested = deferred<string>()
  const ran: string[] = []
  await k.use([
    host.plugin({
      name: 'owner',
      version: '1.0.0',
      publishes: [inner],
      note: async (s, ctx) => {
        started.resolve()
        await gate.promise
        nested.resolve(
          await ctx.call(inner, s).then(
            () => 'resolved',
            (e) => e.code,
          ),
        )
      },
    }),
    host.plugin({
      name: 'tapper',
      version: '1.0.0',
      taps: (tap) => [
        tap(inner, (s) => {
          ran.push(s)
        }),
      ],
    }),
  ])
  const caller = new AbortController()
  const call = k.root.call(host.note.with({ signal: caller.signal }), 'x')
  await started.promise
  caller.abort()
  await assert.rejects(call, { code: 'ABORTED' })
  gate.resolve() // the owner's handler goes on after its call was aborted
  assert.equal(await nested.promise, 'ABORTED')
  assert.deepEqual(ran, [], 'the tap of the nested call never ran')
})

test('NF7-optional-facade-when-absent §4.5 Optional services (undefined when no provider is visible): ctx.use of an absent optional service is undefined, and a facade once a provider is live', async () => {
  const { k } = mk()
  const opt = service<{ get(): string }>('opt', { get: true })
  const seen: ({ get(): string } | undefined)[] = []
  await k.use(
    host.plugin({
      name: 'c',
      version: '1.0.0',
      optional: [opt],
      run: (s, ctx) => {
        seen.push(ctx.use(opt))
        return s
      },
    }),
  )
  await k.root.call(host.run, 'x')
  assert.equal(seen[0], undefined)
  await k.use(host.plugin({ name: 'prov', version: '1.0.0', provides: [provide(opt, { get: () => 'present' })] }))
  await k.root.call(host.run, 'x')
  assert.equal(seen[1]?.get(), 'present')
})

test('SV-facade-not-frozen §4.5 The facade (a frozen object with one forwarding function per declared method): ctx.use returns a frozen facade', async () => {
  const { k } = mk()
  const kv = service<{ get(): string; set(v: string): void }>('kv', { get: true, set: true })
  let facade: object | undefined
  await k.use([
    host.plugin({ name: 'prov', version: '1.0.0', provides: [provide(kv, { get: () => 'v', set: () => {} })] }),
    host.plugin({
      name: 'c',
      version: '1.0.0',
      deps: [kv],
      run: (s, ctx) => {
        facade = ctx.use(kv)
        return s
      },
    }),
  ])
  await k.root.call(host.run, 'x')
  assert.ok(facade)
  assert.equal(Object.isFrozen(facade), true)
  assert.deepEqual(Object.keys(facade).sort(), ['get', 'set'])
})

test('R6c-finished-ctx-service-allowed §6 Closing a scope (calls through a context whose call has already finished get SCOPE_CLOSED): a facade method called through a finished call is refused once its scope closed, and the provider does not run', async () => {
  const { k } = mk({ drain: 1000 })
  const kv = service<{ get(): string }>('kv', { get: true })
  const gate = deferred()
  let providerRuns = 0
  let later!: () => string
  await k.use([
    host.plugin({
      name: 'prov',
      version: '1.0.0',
      provides: [
        provide(kv, {
          get: () => {
            providerRuns++
            return 'v'
          },
        }),
      ],
    }),
    host.plugin({
      name: 'card',
      version: '1.0.0',
      deps: [kv],
      room: () => ({
        cmd: {
          arm: (s: string, ctx) => {
            const facade = ctx.use(kv)
            later = () => facade.get()
            return s
          },
          slow: async (s: string) => {
            await gate.promise
            return s
          },
        },
      }),
    }),
  ])
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  await r1.call(host.cmd, 'arm', 'x') // e.g. a timer set by the handler, firing after the handler returned
  const draining = r1.call(host.cmd, 'slow', 'y') // keeps the room's fragment from being disposed
  await until(() => k.explain().inflight.length > 0)
  await r1.close()
  assert.throws(() => later(), { code: 'SCOPE_CLOSED' }) // not a drained call: no new work on a closed scope
  assert.equal(providerRuns, 0)
  gate.resolve()
  assert.equal(await draining, 'y')
  await k.settled()
  assert.throws(() => later(), { code: 'STALE' })
})

// ---------------------------------------------------------------- retention (G14)

test('G14-timeout-timer-kept §8.4 G14 (finished calls are unreachable): a finished call made with a timeout leaves no timer behind', async () => {
  const { k } = mk()
  await k.use(host.plugin({ name: 'p', version: '1.0.0', run: async (s) => `${s}!` }))
  const before = timers()
  for (let i = 0; i < 20; i++) assert.equal(await k.root.call(host.run.with({ timeout: 60_000 }), 'x'), 'x!')
  const left = timers() - before
  assert.ok(left <= 0, `20 finished calls left ${left} timers`)
})

test('G14-within-timer-kept §8.4 G14 (retired generations are unreachable): a finished retirement leaves no timer behind from its bounded drain, dispose and close', async () => {
  const { k } = mk({ drain: 60_000, dispose: 60_000 })
  const gate = deferred()
  await k.use(
    host.plugin({
      name: 'p',
      version: '1.0.0',
      setup(ctx) {
        ctx.resource(
          'r',
          () => 1,
          () => {},
        )
        return {
          dispose: () => {},
          run: async (s) => {
            await gate.promise
            return s
          },
        }
      },
    }),
  )
  const held = k.root.call(host.run, 'x') // the retirement drains it: a bounded wait
  await until(() => k.explain().inflight.length > 0)
  const before = timers()
  await k.disable('p')
  gate.resolve()
  assert.equal(await held, 'x')
  await k.settled()
  const left = timers() - before
  assert.ok(left <= 0, `a finished retirement left ${left} timers`)
})

test('G14-race-listener-leak §8.4 G14 (finished calls are unreachable): a finished call leaves no abort listener on its signal, so a handler that keeps ctx.signal does not keep the call', async () => {
  const { k } = mk()
  let signal!: AbortSignal
  await k.use(
    host.plugin({
      name: 'p',
      version: '1.0.0',
      run: async (s, ctx) => {
        signal = ctx.signal
        return s
      },
    }),
  )
  assert.equal(await k.root.call(host.run, 'x'), 'x')
  assert.equal(getEventListeners(signal, 'abort').length, 0)
})

test('UB-gap Runtime.facade §4.4 ctx.use (UNDECLARED unless the service is in deps or optional): a plugin that declares one service cannot use another', async () => {
  const { k, errors } = mk()
  const kv = service<{ get(): string }>('kv', { get: true })
  const log = service<{ write(s: string): void }>('log', { write: true })
  await k.use([
    host.plugin({
      name: 'store',
      version: '1',
      provides: [provide(kv, { get: () => 'v' }), provide(log, { write: () => undefined })],
    }),
    host.plugin({
      name: 'user',
      version: '1',
      deps: [kv],
      run: (s: string, ctx) => {
        ;(ctx.use as (x: unknown) => unknown)(log)
        return s
      },
    }),
  ])
  const err = await k.root.call(host.run, 'x').then(
    () => undefined,
    (e: unknown) => e,
  )
  assert.ok(err instanceof KernelError && err.cause instanceof KernelError, String(err))
  assert.deepEqual(
    [err.culprit.plugin, err.cause.code, err.cause.message],
    ['user', 'UNDECLARED', 'user uses service log without declaring it in deps or optional'],
  )
  assert.deepEqual(errors, [])
})

test('UB-branch Runtime.resource §4.6 Misuse (a value arriving after its build was abandoned is closed, and a failing close is reported): the close error reaches onError as a dispose error', async () => {
  const { k, errors } = mk({ setup: 20 })
  const gate = deferred()
  const using = k.use(
    host.plugin({
      name: 'r',
      version: '1',
      async setup(ctx) {
        await ctx.resource(
          'conn',
          async () => {
            await gate.promise
            return 'socket'
          },
          () => {
            throw new Error('close broke')
          },
        )
      },
    }),
  )
  await assert.rejects(using, { code: 'ACTIVATION_FAILED' })
  gate.resolve() // the value arrives after the setup timed out: the kernel closes it, and the close throws
  await until(() =>
    errors.some((e) => e.phase === 'dispose' && e.message === 'r failed in dispose @ root: close broke'),
  )
})

test('UB-branch Runtime.addTaps §4.2 (a tap object without order is in the normal group): { handler } runs after pre taps and before post taps', async () => {
  const { k } = mk()
  await k.use([
    host.plugin({ name: 'a', version: '1', run: { order: 'post', handler: (s: string) => `${s}a` } }),
    host.plugin({ name: 'b', version: '1', run: { handler: (s: string) => `${s}b` } }),
    host.plugin({ name: 'c', version: '1', run: { order: 'pre', handler: (s: string) => `${s}c` } }),
  ])
  assert.equal(await k.root.call(host.run, ''), 'cba')
  assert.deepEqual(
    k.explain().taps.map((t) => `${t.plugin}:${t.order}`),
    ['c:pre', 'b:normal', 'a:post'],
  )
})

test('SM-late-setup-failure (§6 setup timeout, §9.1 phases): a setup that fails after its timeout is reported as a setup error, not as a dispose error', async () => {
  const { k, errors } = mk({ setup: 20 })
  const gate = deferred()
  const using = k.use(
    host.plugin({
      name: 'p',
      version: '1',
      async setup() {
        await gate.promise
        throw new Error('late boom')
      },
    }),
  )
  await assert.rejects(using, { code: 'ACTIVATION_FAILED' })
  gate.resolve()
  await until(() => errors.length === 2)
  assert.deepEqual(errors.map((e) => [e.code, e.phase, e.message]).slice(1), [
    ['HANDLER', 'setup', 'p failed in setup @ root: late boom'],
  ])
})

test('SM-late-setup-honours-abort (§6 setup timeout, §4.3 ctx.signal): a setup that rejects with the reason its signal was aborted with is not reported again', async () => {
  const { k, errors } = mk({ setup: 20 })
  const rejected = deferred()
  const using = k.use(
    host.plugin({
      name: 'p',
      version: '1',
      setup: (ctx) =>
        new Promise((_, reject) => {
          ctx.signal.addEventListener('abort', () => {
            if (ctx.signal.reason instanceof Error) reject(ctx.signal.reason)
            rejected.resolve()
          })
        }),
    }),
  )
  await assert.rejects(using, { code: 'ACTIVATION_FAILED' })
  await rejected.promise
  await tick()
  assert.deepEqual(
    errors.map((e) => e.code),
    ['ACTIVATION_FAILED'],
  )
})
