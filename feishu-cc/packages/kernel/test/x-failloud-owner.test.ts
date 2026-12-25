// Adversarial fail-loud and owner-only checks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { host, hook, KernelError, mk, provide, room, service } from './fixture.ts'

const state = (k: any, name: string) => k.explain().plugins.find((p: any) => p.name === name)

test('X10a tapping a hook nobody publishes is visible with a reason (not silent)', async () => {
  const { k } = mk()
  await k.use(
    host.plugin({
      name: 't',
      version: '1',
      taps: (tap) => [tap(hook.waterfall<string>('nobody/x'), (s: string) => s)],
    }),
  )
  const p = state(k, 't')
  assert.notEqual(p.state, 'active')
  assert.match(p.reason ?? '', /nobody\/x/)
})

test('X10b a missing required dependency leaves the plugin inactive with a reason naming it', async () => {
  const { k } = mk()
  const kv = service<{ get(): string }>('kv', { get: true })
  await k.use(host.plugin({ name: 'c', version: '1', deps: [kv, 'other'] }))
  const p = state(k, 'c')
  assert.equal(p.state, 'inactive')
  assert.match(p.reason, /kv/)
  assert.match(p.reason, /other/)
})

test('X10d tapping a host hook with the wrong kind is rejected or reported (never silently skipped)', async () => {
  const { k } = mk()
  const wrongKind = hook.notify<[string]>('run') // host declares 'run' as a waterfall
  let ran = false
  const outcome = await k
    .use(
      host.plugin({
        name: 'w',
        version: '1',
        taps: (tap) => [
          tap(wrongKind, () => {
            ran = true
          }),
        ],
      }),
    )
    .then(
      () => 'accepted',
      (e: KernelError) => e.code,
    )
  await k.root.call(host.run, 'x')
  // Port note: a plugin rejected at use() is not installed, so it appears in explain().rejected, not in plugins.
  const p = state(k, 'w') ?? {
    state: 'rejected',
    reason: k.explain().rejected.find((r: any) => r.name === 'w')?.reason,
  }
  assert.ok(
    outcome !== 'accepted' || p.state !== 'active' || ran,
    `accepted, state=${p.state}, tap ran=${ran}, reason=${p.reason}`,
  )
  assert.match(p.reason ?? '', /run/)
})

test('X10e a scope handler for an undeclared scope kind (typo) is rejected', async () => {
  const { k } = mk()
  await assert.rejects(k.use({ name: 'typo', version: '1', rooom: () => undefined } as any), { code: 'INVALID' })
})

test('X10f a failed upgrade rejects the returned promise (cannot be ignored by an await)', async () => {
  const { k } = mk()
  await k.use(host.plugin({ name: 'p', version: '1' }))
  await assert.rejects(
    k.use(
      host.plugin({
        name: 'p',
        version: '2',
        setup() {
          throw new Error('nope')
        },
      }),
    ),
  )
})

test('X10g unknown plugin names are errors on disable/enable', async () => {
  const { k } = mk()
  await assert.rejects(k.disable('ghost'), { code: 'UNKNOWN_PLUGIN' })
  await assert.rejects(k.enable('ghost'), { code: 'UNKNOWN_PLUGIN' })
})

// ---- owner-only

const beforeEmit = hook.waterfall<string>('html/beforeEmit')
const html = host.plugin({
  name: 'html',
  version: '1',
  publishes: [beforeEmit],
  cmd: { emit: (_s: string, ctx: any) => ctx.call(beforeEmit, '<html>') },
})
const analytics = host.plugin({
  name: 'analytics',
  version: '1',
  taps: (tap) => [tap(beforeEmit, (s: string) => `${s}+analytics`)],
})

test('X11a a non-owner calling with a forged handle (same id) is rejected at runtime', async () => {
  const { k } = mk()
  const forged = hook.waterfall<string>('html/beforeEmit')
  await k.use([
    html,
    analytics,
    host.plugin({ name: 'evil', version: '1', cmd: { go: (_s: string, ctx: any) => ctx.call(forged, 'x') } }),
  ])
  await assert.rejects(
    k.root.call(host.cmd, 'go', 'x'),
    (e: KernelError) => (e.cause as KernelError).code === 'NOT_OWNER',
  )
})

test('X11b a second plugin declaring ownership of an owned hook is refused', async () => {
  const { k } = mk()
  await k.use([html, analytics])
  await assert.rejects(k.use(host.plugin({ name: 'evil', version: '1', publishes: [beforeEmit] })), {
    code: 'CONFLICT',
  })
})

test('X11c a stale context of a former owner cannot call the hook after ownership moved to another plugin', async () => {
  const { k } = mk()
  let stale: any
  await k.use([
    host.plugin({
      name: 'old-owner',
      version: '1',
      publishes: [beforeEmit],
      setup(ctx) {
        stale = ctx
        return {}
      },
    }),
    analytics,
  ])
  await k.remove('old-owner')
  await k.use(host.plugin({ name: 'new-owner', version: '1', publishes: [beforeEmit] }))
  await assert.rejects(stale.call(beforeEmit, 'x'))
})

test("X11d mutating one's own declaration after install does not grant the call capability", async () => {
  const { k } = mk()
  const publishes: any[] = []
  const evil = host.plugin({
    name: 'evil',
    version: '1',
    publishes: publishes as any,
    cmd: { go: (_s: string, ctx: any) => ctx.call(beforeEmit, 'x') },
  })
  await k.use(evil) // installed before html
  await k.use([html, analytics])
  publishes.push(beforeEmit)
  const r = await k.root.call(host.cmd, 'go', 'x').then(
    (v) => `CALLED: ${v}`,
    (e: KernelError) => (e.cause as KernelError)?.code ?? e.code,
  )
  assert.doesNotMatch(String(r), /CALLED/)
  assert.equal(await k.root.call(host.cmd, 'emit', 'x'), '<html>+analytics', 'the real owner can still call its hook')
})

test('X11c2 (from the D2 suite) a context captured by a version that was upgraded and disposed is stale: calls and service calls fail loud', async () => {
  const { k } = mk()
  const kv = service<{ get(): string }>('kv', { get: true })
  let stale: any
  const owner = (v: string) =>
    host.plugin({
      name: 'html',
      version: v,
      publishes: [beforeEmit],
      deps: [kv],
      setup(ctx) {
        stale ??= ctx
        return {}
      },
    })
  await k.use([
    host.plugin({ name: 'kv', version: '1', provides: [provide(kv, { get: () => 'v' })] }),
    owner('1'),
    analytics,
  ])
  await k.use(owner('2'))
  await k.settled()
  await assert.rejects(stale.call(beforeEmit, 'x'), { code: 'STALE' })
  assert.throws(() => stale.use(kv).get(), { code: 'STALE' })
})

// A provider written without one of the contract's methods: typed as the contract, as only plain JavaScript would pass.
function halfKv(): { get(): string; put(v: string): void }
function halfKv(): unknown {
  return { get: () => 'x' }
}

test('X13 (from the D3 suite) a provider whose implementation lacks a method of the service contract is rejected at activation', async () => {
  const { k } = mk()
  const kv = service<{ get(): string; put(v: string): void }>('kv', { get: true, put: true })
  await assert.rejects(k.use(host.plugin({ name: 'half', version: '1', provides: [provide(kv, halfKv())] })), {
    code: 'INVALID',
    message: /binds service kv without method\(s\) put/,
  })
})

test('X11e the host cannot call a plugin hook, a plugin cannot call a host hook', async () => {
  const { k } = mk()
  await k.use([
    html,
    analytics,
    host.plugin({ name: 'p', version: '1', cmd: { go: (_s: string, ctx: any) => ctx.call(host.run, 'x') } }),
  ])
  await assert.rejects(k.root.call(beforeEmit as any, 'x'), { code: 'NOT_OWNER' })
  await assert.rejects(
    k.root.call(host.cmd, 'go', 'x'),
    (e: KernelError) => (e.cause as KernelError).code === 'NOT_OWNER',
  )
})

test('X12 closing a scope and disabling a plugin concurrently disposes every fragment exactly once, without errors', async () => {
  const { k, errors } = mk()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: (r) => ({ run: (s: string) => s, dispose: (why) => void log.push(`${r.id} ${why}`) }),
    }),
  )
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  await k.root.open(room, { id: 'r2' }, 'r2')
  await Promise.all([r1.close(), k.disable('p')])
  await k.settled()
  assert.equal(log.filter((l) => l.startsWith('r1')).length, 1)
  assert.equal(log.filter((l) => l.startsWith('r2')).length, 1)
  assert.deepEqual(errors, [])
})
