// These tests were added after implementation ticket 02's independent review: each pins a spec clause that a mutant
// showed unguarded. The defaults of §3.4 and §15.2 Q3 (setup 10 s, drain 5 s, dispose 5 s, no default call timeout,
// onError reports to console.error) are checked on kernels created without those options, under node:test's mocked
// setTimeout: nothing fires one millisecond early, and the bound fires at the default.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createKernel, deferred, host, KernelError, tick, within } from './fixture.ts'

/** Lets the kernel's promise chains (abort, reject, finish, retire) run to rest. setImmediate is not mocked. */
const flush = async () => {
  for (let i = 0; i < 20; i++) await tick()
}
const never = () => new Promise<never>(() => {})
/** A promise's outcome, readable at any moment without awaiting it. */
function watch(p: Promise<unknown>) {
  const out: { state: 'pending' | 'resolved' | 'rejected'; value?: unknown } = { state: 'pending' }
  p.then(
    (value) => Object.assign(out, { state: 'resolved', value }),
    (value) => Object.assign(out, { state: 'rejected', value }),
  )
  return out
}
const mockTimers = (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
}

test('D-setup-default-short/long §3.4 §15.2 Q3: setupTimeoutMs defaults to 10 s (not a millisecond early, and not later)', async (t) => {
  mockTimers(t)
  const errors: KernelError[] = []
  const k = createKernel(host, { onError: (e) => void errors.push(e) })
  const started = deferred()
  const use = watch(
    k.use(
      host.plugin({
        name: 's',
        version: '1.0.0',
        setup: () => {
          started.resolve()
          return never()
        },
      }),
    ),
  )
  await started.promise // the bound's timer is set before setup() runs
  await flush()
  t.mock.timers.tick(9_999)
  await flush()
  assert.equal(use.state, 'pending', 'the setup bound fired before 10 s')
  assert.equal(errors.length, 0)
  t.mock.timers.tick(1)
  await flush()
  assert.equal(use.state, 'rejected', 'the setup bound did not fire at 10 s')
  assert.ok(use.value instanceof KernelError)
  assert.equal(use.value.code, 'ACTIVATION_FAILED')
  assert.match(use.value.message, /s setup @ root did not settle within 10000ms$/)
  assert.deepEqual(
    errors.map((e) => e.message),
    [use.value.message],
  )
})

test('D-drain-default-short/long §3.4 §15.2 Q3: drainTimeoutMs defaults to 5 s (a call held across an upgrade is aborted at 5 s, not before)', async (t) => {
  mockTimers(t)
  const errors: KernelError[] = []
  const k = createKernel(host, { onError: (e) => void errors.push(e) })
  const entered = deferred()
  await k.use(
    host.plugin({
      name: 'd',
      version: '1.0.0',
      run: () => {
        entered.resolve()
        return never()
      },
    }),
  )
  const call = watch(k.root.call(host.run, 'x'))
  await entered.promise
  await k.use(host.plugin({ name: 'd', version: '2.0.0' })) // resolves at the flip; the old generation drains in the background
  await flush()
  t.mock.timers.tick(4_999)
  await flush()
  assert.equal(call.state, 'pending', 'the drain bound fired before 5 s')
  t.mock.timers.tick(1)
  await flush()
  assert.equal(call.state, 'rejected', 'the drain bound did not fire at 5 s')
  assert.ok(call.value instanceof KernelError)
  assert.equal(call.value.code, 'ABORTED')
  assert.match(call.value.message, /^run aborted after 5000ms drain: /)
  await k.settled()
  assert.equal(errors.length, 0)
})

test('D-dispose-default-short/long §3.4 §15.2 Q3: disposeTimeoutMs defaults to 5 s (a hung dispose() is abandoned and reported at 5 s, not before)', async (t) => {
  mockTimers(t)
  const errors: KernelError[] = []
  const k = createKernel(host, { onError: (e) => void errors.push(e) })
  const disposing = deferred()
  await k.use(
    host.plugin({
      name: 'x',
      version: '1.0.0',
      setup: () => ({
        dispose: () => {
          disposing.resolve()
          return never()
        },
      }),
    }),
  )
  await k.disable('x')
  await disposing.promise // the bound's timer is set before dispose() runs
  await flush()
  t.mock.timers.tick(4_999)
  await flush()
  assert.equal(errors.length, 0, 'the dispose bound fired before 5 s')
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual(
    errors.map((e) => [e.code, e.phase, e.message]),
    [['TIMEOUT', 'dispose', 'dispose(disable) of x @ root did not settle within 5000ms; abandoned']],
  )
  await k.settled()
})

test('D-call-default-timeout-long §3.4 §15.2 Q3: a call without a timeout option has no default bound (still running after an hour)', async (t) => {
  mockTimers(t)
  const errors: KernelError[] = []
  const k = createKernel(host, { onError: (e) => void errors.push(e) })
  const entered = deferred()
  const release = deferred<string>()
  await k.use(
    host.plugin({
      name: 'c',
      version: '1.0.0',
      run: async () => {
        entered.resolve()
        return release.promise
      },
    }),
  )
  const call = watch(k.root.call(host.run, 'x'))
  await entered.promise
  await flush()
  t.mock.timers.tick(3_600_000)
  await flush()
  assert.equal(call.state, 'pending', 'a default call timeout fired')
  release.resolve('done')
  await flush()
  assert.deepEqual(call, { state: 'resolved', value: 'done' })
  assert.equal(errors.length, 0)
})

test('D-onError-default-silent §3.4: without onError, the kernel reports an isolated error to console.error', async (t) => {
  const error = t.mock.method(console, 'error', () => {})
  const k = createKernel(host)
  await k.use(
    host.plugin({
      name: 'n',
      version: '1.0.0',
      note: () => {
        throw new Error('note broke')
      },
    }),
  )
  await k.root.call(host.note, 'x') // notify reports (isolates) a tap's error: the call itself succeeds
  assert.equal(error.mock.callCount(), 1)
  const [reported] = defined(error.mock.calls[0]).arguments
  assert.ok(reported instanceof KernelError)
  assert.equal(reported.plugin, 'n')
  assert.equal(reported.hook, 'note')
  assert.match(reported.message, /note broke/)
})

// Named failure: an option of 0 read with || instead of ?? silently becomes the default. These three run on real timers:
// a bound of 0 fires at once, and the default would outlast the 20 ms (or 200 ms) each test waits.
test('UB-gap Runtime.constructor §3.4: setupTimeoutMs 0 is honoured, not replaced by the 10 s default', async () => {
  const k = createKernel(host, { onError: () => undefined, setupTimeoutMs: 0 })
  await assert.rejects(
    k.use(host.plugin({ name: 's', version: '1', setup: () => new Promise<void>((r) => setTimeout(r, 20)) })),
    { code: 'ACTIVATION_FAILED', message: /did not settle within 0ms/ },
  )
})

test('UB-gap Runtime.constructor §3.4: drainTimeoutMs 0 aborts a call held across an upgrade at once, not after the 5 s default', async () => {
  const k = createKernel(host, { onError: () => undefined, drainTimeoutMs: 0 })
  const gate = deferred()
  await k.use(
    host.plugin({
      name: 'n',
      version: '1',
      note: async () => {
        await gate.promise
      },
    }),
  )
  const held = k.root.call(host.note, 'x').then(
    () => 'resolved',
    (e: unknown) => (e instanceof KernelError ? e.code : e),
  )
  await tick()
  await k.use(host.plugin({ name: 'n', version: '2', note: () => undefined }))
  const outcome = await within(held, 200) // 'TIMEOUT' when the call is still held
  gate.resolve()
  assert.equal(outcome, 'ABORTED')
})

test('UB-gap Runtime.constructor §3.4: disposeTimeoutMs 0 abandons a dispose() that does not settle at once, not after the 5 s default', async () => {
  const errors: KernelError[] = []
  const k = createKernel(host, {
    onError: (e) => {
      errors.push(e)
    },
    disposeTimeoutMs: 0,
  })
  await k.use(
    host.plugin({
      name: 'd',
      version: '1',
      setup: () => ({ dispose: () => new Promise<void>((r) => setTimeout(r, 20)) }),
    }),
  )
  await k.disable('d')
  await k.settled()
  assert.deepEqual(
    errors.map((e) => `${e.code}: ${e.message}`),
    ['TIMEOUT: dispose(disable) of d @ root did not settle within 0ms; abandoned'],
  )
})
