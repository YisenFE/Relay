// Ported from the minimalism review (design-l0/reviews/minimalism-probes, M-ids) and the newcomer-author review
// (design-l0/reviews/newcomer, N-ids). The M probes asserted the defect; the ones fixed here are inverted to assert
// the fix. The N tests pin the recipes the spec now documents.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createKernel, defineHost, hook, KernelError, provide, scope, service } from '@excitedjs/dreamux-kernel'
import { build, bundle, bundler, createBundler } from './hosts/bundler/host.ts'
import { jsonClean } from './fixture.ts'

const room = scope<{ id: string }>('room')
const host = defineHost({
  run: hook.waterfall<string>('run'),
  cmd: hook.first<[string], string>('cmd', { keyed: true }),
  room,
})
const kv = service<{ get(): string }>('kv', { get: true })
const quiet = () => {
  const errors: KernelError[] = []
  return { errors, onError: (e: KernelError) => void errors.push(e) }
}

test('M1 a host hook is tapped one way only (by key): taps: (tap) => [tap(hostHook, fn)] is INVALID, not a second, loosely typed path', async () => {
  const k = createKernel(host, quiet())
  await assert.rejects(
    k.use(host.plugin({ name: 'by-tap', version: '1', taps: (tap) => [tap(host.run, (s) => s + '+tap')] })),
    { code: 'INVALID', message: /host hook 'run' is tapped by key/ },
  )
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['by-tap'],
  )
  await k.use(host.plugin({ name: 'by-key', version: '1', run: (s) => s + '+key' }))
  assert.equal(await k.root.call(host.run, 'x'), 'x+key')
})

test('M2 use() resolves to where each batch member ended up: an inactive plugin says why (no silent PENDING), and activates later (C4)', async () => {
  const q = quiet()
  const k = createKernel(host, q)
  const consumer = host.plugin({ name: 'consumer', version: '1', deps: [kv], run: (s, ctx) => s + ctx.use(kv).get() })
  assert.deepEqual(await k.use(consumer), [
    { name: 'consumer', version: '1', state: 'inactive', reason: 'missing provider for service kv' },
  ])
  assert.deepEqual(
    await k.use(host.plugin({ name: 'provider', version: '1', provides: [provide(kv, { get: () => '!' })] })),
    [{ name: 'provider', version: '1', state: 'active' }],
  )
  assert.equal(k.explain().plugins.find((p) => p.name === 'consumer')!.state, 'active')
  assert.equal(await k.root.call(host.run, 'x'), 'x!')
  await k.disable('consumer')
  assert.deepEqual(await k.enable('consumer'), { name: 'consumer', version: '1', state: 'active' })
  assert.deepEqual(q.errors, [])
})

test('M5 no silent answers for programmer errors: keys() of an unkeyed hook and ctx.data() of an undeclared scope kind are INVALID', async () => {
  const k = createKernel(host, quiet())
  const seen: unknown[] = []
  const ghost = hook.first<[string], string>('ghost', { keyed: true })
  const nowhere = scope<{ x: 1 }>('nowhere')
  const attempt = (f: () => unknown) => {
    try {
      return f()
    } catch (e) {
      return (e as KernelError).code
    }
  }
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      run: (s, ctx) => {
        seen.push(
          attempt(() => ctx.keys(host.run)),
          attempt(() => ctx.data(nowhere)),
          attempt(() => ctx.keys(ghost)),
          attempt(() => ctx.data(room)),
        )
        return s
      },
    }),
  )
  await k.root.call(host.run, 'x')
  // A keyed hook nobody taps has no keys, and a declared scope kind that does not enclose the call has no data: both legitimate.
  assert.deepEqual(seen, ['INVALID', 'INVALID', [], undefined])
  assert.throws(() => k.root.keys(host.run), { code: 'INVALID', message: /keys\(\) of run, which is not a keyed hook/ })
})

test('M6 every plugin name referred to without being required (before/after, optional) is listed as unresolved when not installed', async () => {
  const k = createKernel(host, quiet())
  await k.use(host.plugin({ name: 'p', version: '1', before: ['bannr'], after: ['minfy'], optional: ['htlm', kv] }))
  const p = defined(k.explain().plugins[0])
  assert.deepEqual([p.state, p.unresolved], ['active', ['bannr', 'minfy', 'htlm']])
})

test('M8 host capabilities are a plugin the host installs (the documented recipe): dependents use it as a service, and disabling it degrades them with a reason', async () => {
  const k = createKernel(host, quiet())
  const scopes = service<{ open(id: string): Promise<void> }>('host/scopes', { open: true })
  // The host's capability plugin: named with the host, so plugins depend on it by name.
  await k.use(
    host.plugin({
      name: 'host',
      version: '1.0.0',
      provides: [
        provide(scopes, {
          open: async (id) => {
            await k.root.open(room, { id }, id)
          },
        }),
      ],
    }),
  )
  await k.use(
    host.plugin({
      name: 'ingress',
      version: '1',
      deps: [scopes, 'host'],
      run: async (s, ctx) => {
        await ctx.use(scopes).open(s)
        return s
      },
    }),
  )
  await k.root.call(host.run, 'r1')
  assert.deepEqual(
    k.explain().scopes.children.map((c) => c.path),
    ['root/room:r1'],
  )
  await k.disable('host')
  const ingress = k.explain().plugins.find((p) => p.name === 'ingress')!
  assert.deepEqual(
    [ingress.state, ingress.reason],
    ['degraded', 'provider host of service host/scopes is disabled; plugin host is disabled'],
  )
  await assert.rejects(k.root.call(host.run, 'r2'), (e: KernelError) => (e.cause as KernelError).code === 'INACTIVE')
})

test("N-F2 changing a resource's shape across versions: migrate previous in place and return it (the old version's drain writes are kept)", async () => {
  const k = createKernel(host, quiet())
  interface V1 {
    count: number
  }
  interface V2 {
    count: number
    history: string[]
  }
  let v1!: V1
  let v2!: V2
  await k.use(
    host.plugin({
      name: 'mig',
      version: '1.0.0',
      setup(ctx) {
        v1 = ctx.resource('s', (p: V1 | undefined) => p ?? { count: 0 })
      },
      cmd: { c: () => `${++v1.count}` },
    }),
  )
  assert.equal(await k.root.call(host.cmd, 'c', ''), '1')
  await k.use(
    host.plugin({
      name: 'mig',
      version: '2.0.0',
      // `previous` is whatever the live version stored: type it as the union of the shapes it can be, and migrate.
      setup(ctx) {
        v2 = ctx.resource('s', (p: V1 | V2 | undefined) =>
          p === undefined ? { count: 0, history: [] } : Object.assign(p, { history: 'history' in p ? p.history : [] }),
        )
      },
      cmd: {
        c: () => {
          v2.history.push('c')
          return `${++v2.count} ${v2.history.length}`
        },
      },
    }),
  )
  assert.equal(await k.root.call(host.cmd, 'c', ''), '2 1')
  assert.equal(v1 as unknown, v2, 'adopted: the same object, so writes v1 makes while it drains are not lost')
})

test("N-F4 a scope-bound host operation (Rollup's this.resolve) is exposed in the scope data; a root-level handler reaches it with ctx.data()", async () => {
  const k = createBundler(quiet())
  const alias = bundler.plugin({
    name: 'alias',
    version: '1.0.0',
    // '@/x' re-enters resolution as './x'. The host makes the call (K2 holds); the handler has no closure over the build.
    resolveId: (source, importer, ctx) =>
      source.startsWith('@/') ? ctx.data(build)!.resolve(`./${source.slice(2)}`, importer) : null,
  })
  const pin = bundler.plugin({
    name: 'pin',
    version: '1.0.0',
    resolveId: (source) => (source === './util.js' ? 'lib/util.js' : null),
  })
  await k.use([alias, pin])
  const out = await bundle(k, { 'main.js': "import '@/util.js'", 'lib/util.js': 'export const u = 1' }, 'main.js')
  assert.deepEqual(
    out.modules.map((m) => m.id),
    ['main.js', 'lib/util.js'],
  )
})

test("N-F11 config is not a plugin field: options stay in the factory's closure, and explain() stays JSON-clean (I1)", async () => {
  const k = createKernel(host, quiet())
  const withConfig = { name: 'cfg', version: '1', config: { include: /\.json$/ } }
  await assert.rejects(k.use(withConfig), { code: 'INVALID', message: /cfg: unknown key 'config'/ })
  const options = { suffix: '.json' }
  await k.use(
    host.plugin({ name: 'cfg', version: '1', run: (s: string) => (s.endsWith(options.suffix) ? `${s}!` : s) }),
  )
  assert.equal(await k.root.call(host.run, 'a.json'), 'a.json!')
  assert.deepEqual(jsonClean(k.explain()), [])
})
