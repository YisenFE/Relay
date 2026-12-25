// One named failure scenario per kernel mechanism that the shared scenarios do not already pin down.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { createKernel, defineHost, hook, KernelError, provide, scope, service } from '@excitedjs/dreamux-kernel'

const errorsOf = () => {
  const errors: KernelError[] = []
  return { errors, onError: (e: KernelError) => void errors.push(e), drainTimeoutMs: 200, disposeTimeoutMs: 200 }
}
const area = scope<{ id: string }>('area')
const spot = scope<{ id: string }>('spot', { parent: area })
const ev = hook.notify<[n: number]>('ev')
const par = hook.parallel<[n: number]>('par')
const wf = hook.waterfall<string>('wf')
const col = hook.collect<[], string>('col')
const strict = hook.notify<[n: number]>('strict', { errors: 'throw' })
const host = defineHost({ ev, par, wf, col, strict, area, spot })
const P = (name: string, extra: object = {}) => ({ name, version: '1.0.0', ...extra })

test('K7 per-kind failure policy: notify/parallel/collect isolate and report; waterfall/first fail fast; errors:"throw" overrides', async () => {
  const q = errorsOf()
  const k = createKernel(host, q)
  const ran: string[] = []
  await k.use([
    host.plugin(
      P('a', {
        ev: () => {
          throw new Error('a broke')
        },
        par: async () => {
          throw new Error('a par')
        },
        col: () => {
          throw new Error('a col')
        },
        wf: () => {
          throw new Error('a wf')
        },
        strict: () => {
          throw new Error('a strict')
        },
      }),
    ),
    host.plugin(
      P('b', {
        ev: () => void ran.push('b ev'),
        par: () => void ran.push('b par'),
        col: () => 'from b',
        wf: (s: string) => {
          ran.push('b wf')
          return s + 'b'
        },
        strict: () => void ran.push('b strict'),
      }),
    ),
  ])
  await k.root.call(ev, 1) // resolves: an observer's bug does not break the others
  await k.root.call(par, 1)
  assert.deepEqual(await k.root.call(col), ['from b'])
  assert.deepEqual(ran, ['b ev', 'b par'])
  assert.deepEqual(
    q.errors.map((e) => [e.plugin, e.hook, (e.cause as Error).message]),
    [
      ['a', 'ev', 'a broke'],
      ['a', 'par', 'a par'],
      ['a', 'col', 'a col'],
    ],
  )
  await assert.rejects(k.root.call(wf, ''), { plugin: 'a', hook: 'wf' })
  await assert.rejects(k.root.call(strict, 1), { plugin: 'a', hook: 'strict' })
  assert.deepEqual(ran, ['b ev', 'b par']) // fail-fast: b never ran for wf/strict
})

test('K7 per-call timeout and AbortSignal: attributed to the plugin that was running; handler sees ctx.signal', async () => {
  const k = createKernel(host, errorsOf())
  let sawAbort = false
  await k.use(
    host.plugin(
      P('slowpoke', {
        wf: (s: string, ctx: { signal: AbortSignal }) =>
          new Promise<string>((res) => {
            ctx.signal.addEventListener('abort', () => {
              sawAbort = true
            })
            setTimeout(() => {
              res(s)
            }, 500)
          }),
      }),
    ),
  )
  await assert.rejects(k.root.call(wf.with({ timeout: 20 }), 'x'), (e: KernelError) => {
    assert.deepEqual([e.code, e.plugin, e.hook], ['TIMEOUT', 'slowpoke', 'wf'])
    return true
  })
  assert.equal(sawAbort, true)
  const ctrl = new AbortController()
  const p = k.root.call(wf.with({ signal: ctrl.signal }), 'y')
  ctrl.abort(new Error('user cancelled'))
  await assert.rejects(p, (e: KernelError) => e.code === 'ABORTED' && /user cancelled/.test(e.message))
})

test('K8 fail loud on static mistakes: unknown key, misplaced dispose, duplicate publisher/provider, the removed conflicts field, unknown plugin', async () => {
  const q = errorsOf()
  const k = createKernel(host, q)
  const s = service<{ n(): number }>('num', { n: true })
  const pub = hook.notify('x/pub')
  await assert.rejects(k.use(P('typo', { eev: () => {} }) as never), {
    code: 'INVALID',
    message: /typo: unknown key 'eev'/,
  })
  await assert.rejects(k.use(P('misplaced', { dispose: () => {} }) as never), {
    message: /'dispose' belongs in the fragment returned by setup/,
  })
  await k.use([host.plugin(P('p1', { publishes: [pub], provides: [provide(s, { n: () => 1 })] }))])
  await assert.rejects(k.use(host.plugin(P('p2', { publishes: [pub] }))), {
    code: 'CONFLICT',
    message: /hook x\/pub is published by both p1 and p2/,
  })
  await assert.rejects(k.use(host.plugin(P('p3', { provides: [s] }))), {
    code: 'CONFLICT',
    message: /service num is provided by both p1 and p3/,
  })
  await assert.rejects(k.use(P('p4', { conflicts: ['p1'] })), {
    code: 'INVALID',
    message: /p4: unknown key 'conflicts'/,
  })
  await assert.rejects(k.use([host.plugin(P('dup')), host.plugin(P('dup'))]), { code: 'CONFLICT' })
  await assert.rejects(k.disable('nope'), { code: 'UNKNOWN_PLUGIN' })
  // @ts-expect-error not a host hook
  await assert.rejects(k.root.call(hook.notify('nobody/publishes'), 1), { code: 'UNKNOWN_HOOK' })
  assert.deepEqual(
    k.explain().plugins.map((p) => p.name),
    ['p1'],
  ) // every rejection left the kernel untouched
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['typo', 'misplaced', 'p2', 'p3', 'p4', 'dup'],
  )
})

test('K8 dynamic mistakes surface as states: missing publisher, kind mismatch, undeclared service/binding', async () => {
  const q = errorsOf()
  const k = createKernel(host, q)
  const shared = hook.waterfall<string>('lib/shared')
  const sharedAsCollect = hook.collect<[string], string>('lib/shared') // a tapper built against another contract version
  const s = service<{ n(): number }>('svc', { n: true })
  await k.use([
    host.plugin({ ...P('tapper'), taps: (tap) => [tap(shared, (v) => v + '!')] }),
    host.plugin({ ...P('stale'), taps: (tap) => [tap(sharedAsCollect, () => 'x')] }),
    host.plugin(
      P('greedy', {
        ev: (_n: number, ctx: { use: (x: unknown) => unknown }) => {
          ctx.use(s)
        },
      }),
    ),
  ])
  const st = () => Object.fromEntries(k.explain().plugins.map((p) => [p.name, `${p.state}: ${p.reason ?? ''}`]))
  assert.equal(st()['tapper'], 'degraded: taps lib/shared, which no installed plugin publishes')
  await k.use(
    host.plugin({ name: 'lib', version: '1.4.0', publishes: [shared], wf: async (v, ctx) => ctx.call(shared, v) }),
  )
  assert.equal(st()['tapper'], 'active: ')
  assert.equal(st()['stale'], 'degraded: taps lib/shared as collect, but lib publishes it as waterfall')
  assert.equal(await k.root.call(wf, 'hi'), 'hi!') // the mismatched tap is skipped, not run with wrong semantics
  await k.root.call(ev, 1)
  assert.equal((q.errors.at(-1)!.cause as KernelError).code, 'UNDECLARED')
  await assert.rejects(
    k.use(
      host.plugin(
        P('binder', {
          provides: [s],
          setup: () => ({ provides: [provide(service<{ x(): number }>('other', { x: true }), { x: () => 1 })] }),
        }),
      ),
    ),
    { code: 'ACTIVATION_FAILED', message: /binds service other without declaring it/ },
  )
})

// Issue 18: `taps` is only the callback `(tap) => [tap(h, fn)]`, so its handlers get the plugin's strict ctx (T6).
test('Q6a a plain array in taps is refused (INVALID at use(); from a fragment, ACTIVATION_FAILED), and the message shows the callback form', async () => {
  const k = createKernel(host, errorsOf())
  const pub = hook.waterfall<string>('lib/pub')
  const spec = { type: 'tap', hook: pub, value: (s: string) => s }
  await assert.rejects(k.use(P('old', { taps: [spec] }) as never), {
    code: 'INVALID',
    message: /old: 'taps' is a callback: taps: \(tap\) => \[tap\(hook, handler\)\]/,
  })
  assert.deepEqual(
    k.explain().rejected.map((r) => r.name),
    ['old'],
  )
  // A fragment's shape is read at activation, like any fragment mistake (K8 'binder').
  await assert.rejects(k.use(P('old-frag', { setup: () => ({ taps: [spec] }) }) as never), {
    code: 'ACTIVATION_FAILED',
    message: /old-frag: 'taps' is a callback: taps: \(tap\) => \[tap\(hook, handler\)\]/,
  })
})

test('Q6b the taps callback runs once per use() of the plugin object, when use() reads it, not once per build: a re-enable reuses what was read, and each version registers its taps once', async () => {
  const k = createKernel(host, errorsOf())
  const pub = hook.waterfall<string>('lib/pub')
  let calls = 0
  const tapper = (version: string) =>
    host.plugin({
      name: 'tapper',
      version,
      taps: (tap) => {
        calls++
        return [tap(pub, (s) => `${s}+${version}`)]
      },
    })
  await k.use([
    host.plugin({ name: 'lib', version: '1.0.0', publishes: [pub], wf: (s, ctx) => ctx.call(pub, s) }),
    tapper('1.0.0'),
  ])
  assert.equal(await k.root.call(wf, 'x'), 'x+1.0.0')
  await k.disable('tapper')
  await k.enable('tapper')
  await k.use(tapper('1.1.0'))
  assert.equal(await k.root.call(wf, 'x'), 'x+1.1.0')
  assert.equal(k.explain().taps.filter((t) => t.plugin === 'tapper').length, 1)
  assert.equal(calls, 2, 'once for each use() of a tapper object')
})

test('K3 a plugin-published keyed hook: same primitives as host hooks; the owner may call it during its own setup', async () => {
  const route = hook.first<[path: string], string>('router/route', { keyed: true })
  const k = createKernel(host, errorsOf())
  let bootAnswer: string | undefined
  await k.use([
    host.plugin({ ...P('pages'), taps: (tap) => [tap(route, { home: () => 'home page', about: () => 'about page' })] }),
    host.plugin({
      name: 'router',
      version: '1.0.0',
      publishes: [route],
      async setup(ctx) {
        bootAnswer = await ctx.call(route, 'home', '/')
      }, // before its own commit
      async wf(path, ctx) {
        return (await ctx.call(route, path.slice(1), path)) ?? 'not found'
      },
    }),
  ])
  assert.equal(bootAnswer, 'home page')
  assert.equal(await k.root.call(wf, '/about'), 'about page')
  assert.equal(await k.root.call(wf, '/nope'), 'not found')
  assert.deepEqual(k.explain().hooks.find((h) => h.id === 'router/route')!.keys, ['home', 'about'])
})

test('K2 runtime ownership also covers a structurally identical hook the types cannot tell apart', async () => {
  const mine = hook.waterfall<string>('mine/h')
  const theirs = hook.waterfall<string>('theirs/h') // same kind and types: interchangeable for TypeScript
  const k = createKernel(host, errorsOf())
  let caught: unknown
  await k.use([
    host.plugin(P('theirs', { publishes: [theirs] })),
    host.plugin({
      name: 'mine',
      version: '1.0.0',
      publishes: [mine],
      async wf(v, ctx) {
        try {
          await ctx.call(theirs, v)
        } catch (e) {
          caught = e
        }
        return v
      },
    }),
  ])
  await k.root.call(wf, 'x')
  assert.equal((caught as KernelError).code, 'NOT_OWNER')
})

test('K5 scopes: parent kinds enforced; one plugin failing a scope setup does not keep the scope from opening (isolated, visible)', async () => {
  const q = errorsOf()
  const k = createKernel(host, q)
  await k.use([
    host.plugin(
      P('picky', {
        area: (a: { id: string }) => {
          if (a.id === 'bad') throw new Error('no bad areas')
        },
      }),
    ),
    host.plugin(P('easy', { area: () => ({ col: () => 'easy here' }) })),
  ])
  // @ts-expect-error data shape is checked too
  await assert.rejects(k.root.open(spot, { nope: 1 }), {
    code: 'INVALID',
    message: /spot scopes open under area, not root/,
  })
  const bad = await k.root.open(area, { id: 'bad' }, 'bad')
  assert.deepEqual(await bad.call(col), ['easy here'])
  const node = defined(k.explain().scopes.children[0])
  assert.deepEqual(
    [node.fragments, node.failed],
    [['easy'], [{ plugin: 'picky', reason: 'picky failed in setup @ root/area:bad: no bad areas' }]],
  )
  assert.equal(defined(q.errors[0]).phase, 'setup')
  await assert.rejects(k.root.open(area, { id: 'bad' }, 'bad'), { code: 'CONFLICT' })
})

test('K6 plugin lifecycle requested from inside a running lifecycle operation fails loud (REENTRANT) instead of deadlocking', async () => {
  const q = errorsOf()
  const k = createKernel(host, q)
  const installer = service<{ install(): Promise<void> }>('installer', { install: true }) // e.g. a host capability exposed as a service
  await k.use(
    host.plugin(
      P('host-bridge', {
        provides: [
          provide(installer, {
            install: async () => {
              await k.use(host.plugin(P('late')))
            },
          }),
        ],
      }),
    ),
  )
  const eager = host.plugin({
    name: 'eager',
    version: '1.0.0',
    deps: [installer],
    async setup(ctx) {
      await ctx.use(installer).install()
    },
  })
  await assert.rejects(k.use(eager), (e: KernelError) => {
    assert.equal(e.code, 'ACTIVATION_FAILED')
    assert.match(
      e.message,
      /'use' requested while 'use' is running \(from one of its handlers\); it would wait for itself/,
    )
    return true
  })
  await k.use(host.plugin(P('late'))) // the kernel is not wedged, and the same request from outside a handler works
  assert.equal(k.explain().plugins.find((p) => p.name === 'late')!.state, 'active')
})

test('K5 scope open/close are not plugin lifecycle operations: a scope handler may open another scope (no REENTRANT, no deadlock)', async () => {
  const q = errorsOf()
  const k = createKernel(host, q)
  const opener = service<{ open(): Promise<unknown> }>('opener', { open: true })
  await k.use([
    host.plugin(
      P('host-bridge', { provides: [provide(opener, { open: () => k.root.open(area, { id: 'nested' }, 'nested') })] }),
    ),
    host.plugin({
      name: 'eager',
      version: '1.0.0',
      deps: [opener],
      area: async (a, ctx) => {
        if (a.id === 'outer') await ctx.use(opener).open()
      },
    }),
  ])
  await k.root.open(area, { id: 'outer' }, 'outer') // eager's area handler opens a sibling scope while this one is opening
  assert.deepEqual(q.errors, [])
  assert.deepEqual(
    k
      .explain()
      .scopes.children.map((c) => c.path)
      .sort(),
    ['root/area:nested', 'root/area:outer'],
  )
})

test('K6 a handler may upgrade its own plugin or close its own scope: no self-wait, retirement follows the handler', async () => {
  const q = errorsOf() // drainTimeoutMs 200
  const k = createKernel(host, q)
  const log: string[] = []
  const ops = service<{ reload(): Promise<void>; leave(): Promise<void> }>('ops', { reload: true, leave: true }) // host capabilities exposed as a service
  let areaScope!: Awaited<ReturnType<typeof k.root.open>>
  const admin = (v: string) =>
    host.plugin({
      name: 'admin',
      version: v,
      deps: [ops],
      setup: () => ({ dispose: (r) => void log.push(`dispose admin@${v} ${r}`) }),
      async wf(s, ctx) {
        if (v === '1') {
          await ctx.use(ops).reload()
          log.push('handler continues on v1')
        }
        return s + v
      },
      area: () => ({
        async ev(_n, ctx) {
          await ctx.use(ops).leave()
          log.push('after leave')
        },
        dispose: (r) => void log.push(`dispose area ${r}`),
      }),
    })
  await k.use([
    host.plugin(
      P('bridge', {
        provides: [
          provide(ops, {
            reload: async () => {
              await k.use(admin('2'))
            },
            leave: () => areaScope.close(),
          }),
        ],
      }),
    ),
    admin('1'),
  ])
  const t0 = Date.now()
  assert.equal(await k.root.call(wf, 'x'), 'x1') // `/reload` of itself, from its own handler
  await k.settled()
  assert.deepEqual(log, ['handler continues on v1', 'dispose admin@1 upgrade'])
  assert.equal(await k.root.call(wf, 'y'), 'y2')
  areaScope = await k.root.open(area, { id: 'a' }, 'a')
  await areaScope.call(ev, 1) // `/leave`: closes the scope it is running in
  await k.settled()
  assert.deepEqual(log.slice(2), ['after leave', 'dispose area close'])
  assert.ok(Date.now() - t0 < 200, 'no drain-timeout stall')
  assert.deepEqual(q.errors, [])
})

test('K6 retirement runs detached from the operation that started it: dispose() may request lifecycle work', async () => {
  const q = errorsOf()
  const k = createKernel(host, q)
  const fallback = host.plugin(P('fallback', { wf: (s: string) => s + ' (fallback)' }))
  // e.g. a primary that, when switched off, asks the host to install its fallback
  await k.use(
    host.plugin(
      P('primary', {
        setup: () => ({
          dispose: async () => {
            await k.use(fallback)
          },
        }),
        wf: (s: string) => s + ' (primary)',
      }),
    ),
  )
  await k.disable('primary')
  await k.settled()
  assert.deepEqual(q.errors, [])
  assert.equal(await k.root.call(wf, 'x'), 'x (fallback)')
})

test('K4 order is derived from declarations only: stable across reload and independent of registration order', async () => {
  const seq = (k: ReturnType<typeof createKernel<typeof host.members>>) => k.root.call(wf, '')
  const mk = (name: string, v = '1.0.0', extra: object = {}) =>
    host.plugin({ name, version: v, ...extra, wf: (s: string) => s + name })
  const k = createKernel(host, errorsOf())
  await k.use([mk('c'), mk('a', '1.0.0', { after: ['c'] }), mk('b')])
  assert.equal(await seq(k), 'bca')
  await k.use(mk('c', '2.0.0')) // reload c: its taps keep their position
  await k.disable('b')
  await k.enable('b')
  assert.equal(await seq(k), 'bca')
})

test("K3 a staging version calling its own published hook sees its own new taps, never its live predecessor's (no mixed set)", async () => {
  const route = hook.first<[path: string], string>('router/route', { keyed: true })
  const k = createKernel(host, errorsOf())
  const answers: string[] = []
  const router = (v: string) =>
    host.plugin({
      name: 'router',
      version: v,
      publishes: [route],
      taps: (tap) => [tap(route, { home: () => `home from v${v}` })],
      async area(_a, ctx) {
        answers.push(`v${v} area setup sees: ${await ctx.call(route, 'home', '/')}`)
      },
    })
  await k.use(router('1'))
  await k.root.open(area, { id: 'a' }, 'a')
  await k.use(router('2')) // v2's area handler runs while v2 is staging and v1 is still live
  assert.deepEqual(answers, ['v1 area setup sees: home from v1', 'v2 area setup sees: home from v2'])
})

test('K5 resources: only while a fragment is built, one per key; after an abandoned setup nothing is opened, and a late async value is closed', async () => {
  const k = createKernel(host, { ...errorsOf(), setupTimeoutMs: 50 })
  const closed: string[] = []
  await k.use(
    host.plugin(
      P('keeper', {
        wf: (s: string, c: any) => {
          try {
            c.resource('y', () => 1)
          } catch (e) {
            return `${s}:${(e as KernelError).code}`
          }
          return s
        },
      }),
    ),
  )
  assert.equal(await k.root.call(wf, 'in a hook handler'), 'in a hook handler:INVALID')
  await assert.rejects(
    k.use(
      host.plugin(
        P('twice', {
          setup: (ctx: any) => {
            ctx.resource('k', () => 1)
            ctx.resource('k', () => 2)
          },
        }),
      ),
    ),
    { code: 'ACTIVATION_FAILED', message: /resource 'k' is registered twice/ },
  )
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const late: unknown[] = []
  await assert.rejects(
    k.use(
      host.plugin(
        P('slow', {
          async setup(ctx: any) {
            try {
              await ctx.resource(
                'conn',
                async () => {
                  await gate
                  return 'late-conn'
                },
                (v: string) => closed.push(v),
              )
            } catch (e) {
              late.push(e)
            } // outlives the 50ms timeout
            try {
              ctx.resource('later', () => {
                closed.push('never opened')
                return 'x'
              })
            } catch (e) {
              late.push(e)
            }
          },
        }),
      ),
    ),
    { code: 'ACTIVATION_FAILED', message: /did not settle within 50ms/ },
  )
  release()
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(closed, ['late-conn']) // not leaked: the value that arrived after the timeout was closed at once
  assert.deepEqual(
    late.map((e) => (e as KernelError).code),
    ['ABORTED', 'ABORTED'],
  ) // and a later resource() is refused before anything opens
})

test('K4 a named before/after edge beats the pre/post preference, transitively and deterministically', async () => {
  const mk = (name: string, extra: object, order?: 'pre' | 'post') =>
    host.plugin({
      name,
      version: '1.0.0',
      ...extra,
      wf: order ? { order, handler: (s: string) => s + name } : (s: string) => s + name,
    })
  const plugins = [
    mk('a', {}, 'pre'),
    mk('m', { before: ['a'] }),
    mk('z', { before: ['m'] }, 'post'),
    mk('b', {}, 'pre'),
  ]
  for (const list of [plugins, [...plugins].reverse()]) {
    const k = createKernel(host, errorsOf())
    for (const p of list) await k.use(p)
    assert.equal(await k.root.call(wf, ''), 'bzma') // b (pre, free) first; z before m before a despite a being pre and z post
  }
})

test('K8 before/after naming a plugin that is not installed is soft, but visible: explain().plugins[].unresolved', async () => {
  const k = createKernel(host, errorsOf())
  await k.use(host.plugin(P('minifier', { before: ['banenr'], after: ['lint'] })))
  assert.deepEqual(defined(k.explain().plugins[0]).unresolved, ['banenr', 'lint'])
  await k.use(host.plugin(P('lint')))
  assert.deepEqual(k.explain().plugins.find((p) => p.name === 'minifier')!.unresolved, ['banenr'])
})

test('K8 a same-name use() replaces the installed plugin whatever the version: lower, equal or after remove()', async () => {
  const k = createKernel(host, errorsOf())
  await k.use(host.plugin({ name: 'store', version: '3.1.0', wf: (s: string) => s + '3' }))
  assert.deepEqual(await k.use(host.plugin({ name: 'store', version: '0.0.1', wf: (s: string) => s + '0' })), [
    { name: 'store', version: '0.0.1', state: 'active' },
  ])
  assert.equal(await k.root.call(wf, ''), '0')
  await k.use(host.plugin({ name: 'store', version: '0.0.1', wf: (s: string) => s + '0b' })) // same version: a reload (the dev loop)
  assert.equal(await k.root.call(wf, ''), '0b')
  await k.remove('store')
  await k.use(host.plugin({ name: 'store', version: '0.0.1', wf: (s: string) => s + '0c' }))
  assert.equal(await k.root.call(wf, ''), '0c')
  assert.deepEqual(k.explain().rejected, [])
})

// K13 (a cap on the kernel size) is not kept in the package (implementation ticket 02): with about 100 lines of headroom it
// lets a new 20-line mechanism through and stops only a legitimate fix, whose author then raises the number. What keeps a
// mechanism out of the kernel is a ticket with a named failure. The size is still printed.
test('K11 no code generation; K12 kernel is domain-free; size report', async () => {
  const dir = new URL('../src/', import.meta.url).pathname
  const files = (await readdir(dir)).filter((f) => f.endsWith('.ts'))
  // The raw count: non-blank, non-comment source lines. (Upstream also printed a count normalized by the TypeScript
  // printer; TypeScript 7's main entry has none, so that number is gone. See PROVENANCE.md and kernel spec §14.1.)
  let loc = 0
  for (const f of files) {
    const src = await readFile(join(dir, f), 'utf8')
    assert.doesNotMatch(src, /new Function\(|\beval\(/, `${f} generates code`)
    // Every word as a substring (case-insensitive); 'turn' also inside identifiers (turnId, onTurnStart), except in 'return'.
    const words = src.match(/dreamux|team|agent|channel|feishu|codex|room|session|bundl|chunk|(?<!re)turn/gi)
    assert.equal(words, null, `${f} mentions ${words}`)
    let inBlock = false
    for (const raw of src.split('\n')) {
      const line = raw.trim()
      if (inBlock) {
        if (line.includes('*/')) inBlock = false
        continue
      }
      if (line === '' || line.startsWith('//')) continue
      if (line.startsWith('/*')) {
        if (!line.includes('*/')) inBlock = true
        continue
      }
      loc++
    }
  }
  console.log(`kernel: ${files.length} files, ${loc} raw non-blank non-comment lines`)
})
