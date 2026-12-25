// feishu-cc's M4 review (ticket 56): four behaviours that changed in M4 without a test, pinned as they are now. Ticket 20
// deleted the call-time method check (§4.5, §18.17), so a consumer's contract that names a method the provider's lacks
// fails as the provider's HANDLER, and so does a getter on the implementation that throws at the call; ticket 42 bound
// onError to its options (§3.4, §18.18 item 3) and made setupTimeoutMs's message go through String() (§18.18 item 2).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isKernelError } from '../src/api.ts'
import { createKernel, host, KernelError, mk, provide, service } from './fixture.ts'

interface Kv {
  get(): string
  put(v: string): void
}

/** The error a call throws synchronously, or a failure of the test when it returns. */
function thrownBy(call: () => unknown): unknown {
  try {
    call()
  } catch (e) {
    return e
  }
  return assert.fail('the call returned')
}

test("X13-contract-skew a consumer whose contract of a service id names a method the provider's contract lacks: activation passes, and the call is the provider's HANDLER", async () => {
  const { k, errors } = mk()
  // The same id, two method maps: as when one side of a hot upgrade was built against another version of the contract.
  const provided = service<{ get(): string }>('kv', { get: true })
  const used = service<Kv>('kv', { get: true, put: true })
  let facade: Kv | undefined
  const statuses = await k.use([
    host.plugin({ name: 'prov', version: '1', provides: [provide(provided, { get: () => 'x' })] }),
    host.plugin({
      name: 'cons',
      version: '1',
      deps: [used],
      setup(ctx) {
        facade = ctx.use(used)
      },
    }),
  ])
  assert.deepEqual(
    statuses.map((s) => [s.name, s.state]),
    [
      ['prov', 'active'],
      ['cons', 'active'],
    ],
    "activation checks a binding against the provider's own contract only",
  )
  assert.equal(facade?.get(), 'x')
  const e = thrownBy(() => facade?.put('v'))
  assert.ok(isKernelError(e))
  assert.deepEqual(
    [e.code, e.plugin, e.hook, e.scope, e.phase, e.culprit.plugin],
    ['HANDLER', 'prov', 'kv.put', 'root', 'service', 'prov'],
    'blamed on the provider, not INVALID in the consumer’s frame as before ticket 20',
  )
  assert.ok(e.cause instanceof TypeError, 'the call of a method the implementation does not have')
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.name, p.errors]),
    [
      ['prov', 1],
      ['cons', 0],
    ],
  )
  assert.deepEqual(errors, [], 'thrown to the caller, not reported')
})

test("X13-getter-throws a getter on the implementation that throws when a call reads it is the provider's HANDLER, with what it threw as the cause", async () => {
  const { k, errors } = mk()
  const kv = service<Kv>('kv', { get: true, put: true })
  const broke = new Error('the getter broke')
  let reads = 0
  const impl = {
    get: () => 'x',
    // use() reads it once to check the binding has the method; the call reads it again.
    get put(): (v: string) => void {
      reads++
      if (reads > 1) throw broke
      return () => undefined
    },
  }
  let facade: Kv | undefined
  await k.use([
    host.plugin({ name: 'prov', version: '1', provides: [provide(kv, impl)] }),
    host.plugin({
      name: 'cons',
      version: '1',
      deps: [kv],
      setup(ctx) {
        facade = ctx.use(kv)
      },
    }),
  ])
  assert.equal(reads, 1, 'read once at activation')
  const e = thrownBy(() => facade?.put('v'))
  assert.ok(isKernelError(e), 'wrapped, not the raw error as before ticket 20')
  assert.deepEqual(
    [e.code, e.plugin, e.hook, e.phase, e.culprit.plugin],
    ['HANDLER', 'prov', 'kv.put', 'service', 'prov'],
  )
  assert.equal(e.cause, broke)
  assert.equal(k.explain().plugins.find((p) => p.name === 'prov')?.errors, 1)
  assert.deepEqual(errors, [])
})

// An onError of the wrong type: KernelOptions types it as a method, so only plain JavaScript passes one.
function asOnError(v: string | number | boolean | object | null): (e: KernelError) => void
function asOnError(v: unknown): unknown {
  return v
}

test('OE2 §3.4: an onError that is neither a function nor null or undefined makes createKernel throw a TypeError', () => {
  for (const v of ['x', 5, true, {}]) {
    assert.throws(() => createKernel(host, { onError: asOnError(v) }), TypeError, JSON.stringify(v))
  }
})

test('OE3 §3.4: an onError of null is no onError: the kernel is created and reports to console.error', async (t) => {
  const error = t.mock.method(console, 'error', () => undefined)
  const k = createKernel(host, { onError: asOnError(null) })
  await k.use(
    host.plugin({
      name: 'n',
      version: '1.0.0',
      note: () => {
        throw new Error('note broke')
      },
    }),
  )
  await k.root.call(host.note, 'x')
  assert.equal(error.mock.callCount(), 1)
  const reported: unknown = error.mock.calls[0]?.arguments[0]
  assert.ok(isKernelError(reported))
  assert.equal(reported.culprit.plugin, 'n')
})

// A setupTimeoutMs of the wrong type: KernelOptions types it as a number, so only plain JavaScript passes a Symbol.
function symbolMs(): number
function symbolMs(): unknown {
  return Symbol('ms')
}

test("TO-symbol §3.4: a Symbol for setupTimeoutMs fails each setup as its plugin's own HANDLER: the setup runs, its plugin is failed and counts the error; a plugin with no setup activates", async () => {
  const errors: KernelError[] = []
  const k = createKernel(host, {
    onError: (e) => void errors.push(e),
    setupTimeoutMs: symbolMs(),
  })
  let ran = 0
  const failed = await k
    .use(
      host.plugin({
        name: 's',
        version: '1',
        setup() {
          ran++
        },
      }),
    )
    .then(
      () => assert.fail('use() resolved'),
      (x: unknown) => x,
    )
  assert.ok(isKernelError(failed))
  assert.deepEqual([failed.code, failed.culprit.plugin], ['ACTIVATION_FAILED', 's'])
  assert.equal(ran, 1, 'the setup runs: the bound fails beside it, at setTimeout')
  assert.equal(errors.length, 1)
  const reported = errors[0]
  assert.ok(isKernelError(reported) && isKernelError(reported.cause))
  assert.deepEqual(
    [reported.cause.code, reported.cause.plugin, reported.cause.phase],
    ['HANDLER', 's', 'setup'],
    "the setup's own failure, not a bare TypeError as before ticket 42",
  )
  assert.ok(reported.cause.cause instanceof TypeError)
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.name, p.state, p.errors]),
    [['s', 'failed', 1]],
  )
  const bare = await k.use(host.plugin({ name: 'bare', version: '1' }))
  assert.deepEqual(
    bare.map((s) => [s.name, s.state]),
    [['bare', 'active']],
    'no setup, no bound to set',
  )
})
