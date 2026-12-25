// Adversarial hot-reload tests for D1 (declarative fragments). Each test asserts the behaviour the brief
// requires; a red test is a finding. See ../../correctness.md for the discussion.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  deferred,
  host,
  hook,
  mk,
  provide,
  room,
  service,
  sleep,
  tick,
  until,
  within,
  type KernelError,
} from './fixture.ts'

test('X1 reload during an in-flight call: old call keeps old taps AND old resources (root + room), new calls see only new', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  const log: string[] = []
  const p = (v: string, wait?: Promise<void>) =>
    host.plugin({
      name: 'p',
      version: v,
      setup() {
        const conn = { open: true }
        return {
          run: async (s: string) => {
            if (wait) await wait
            return `${s}|root${v}:${conn.open ? 'open' : 'CLOSED'}`
          },
          dispose: (r) => {
            conn.open = false
            log.push(`dispose root${v} ${r}`)
          },
        }
      },
      room(r) {
        const conn = { open: true }
        return {
          run: (s: string) => `${s}|${r.id}${v}:${conn.open ? 'open' : 'CLOSED'}`,
          dispose: () => {
            conn.open = false
            log.push(`dispose ${r.id}${v}`)
          },
        }
      },
    })
  await k.use(p('1', gate.promise))
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const inflight = r1.call(host.run, 'A')
  await until(() => k.explain().inflight.length > 0)
  await k.use(p('2'))
  assert.equal(await r1.call(host.run, 'B'), 'B|root2:open|r12:open')
  assert.deepEqual(log, [], 'nothing of v1 disposed while a call holds it')
  gate.resolve()
  assert.equal(await inflight, 'A|root1:open|r11:open')
  await k.settled()
  assert.deepEqual(log.sort(), ['dispose r11', 'dispose root1 upgrade'])
  assert.deepEqual(errors, [])
})

test('X2a closing a scope while a scope-level tap is in flight: its scope resource is not disposed under it', async () => {
  const { k, errors } = mk({ drain: 1000 })
  const gate = deferred()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room() {
        const conn = { open: true }
        return {
          run: async (s: string) => {
            await gate.promise
            return `${s}:${conn.open ? 'open' : 'CLOSED'}`
          },
          dispose: () => {
            conn.open = false
            log.push('dispose')
          },
        }
      },
    }),
  )
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const inflight = r1.call(host.run, 'x')
  await tick()
  await r1.close()
  await sleep(20)
  assert.deepEqual(log, [], 'dispose waits for the in-flight call')
  gate.resolve()
  assert.equal(await inflight, 'x:open')
  await k.settled()
  assert.deepEqual(log, ['dispose'])
  assert.deepEqual(errors, [])
})

test('X2b a scope closes while an upgrade is still building that scope (async scope handler): upgrade succeeds, each fragment disposed once', async () => {
  const { k, errors } = mk()
  const log: string[] = []
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      async room(r) {
        await sleep(30)
        return { run: (s: string) => `${s}|${r.id}@${v}`, dispose: (why) => void log.push(`${r.id}@${v} ${why}`) }
      },
    })
  await k.use(p('1'))
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const r2 = await k.root.open(room, { id: 'r2' }, 'r2')
  const upgrading = k.use(p('2'))
  await sleep(10) // the upgrade is now awaiting inside r1's handler
  const closing = r1.close()
  await upgrading
  await closing
  await k.settled()
  assert.equal(await r2.call(host.run, 'x'), 'x|r2@2')
  const counts = new Map<string, number>()
  for (const l of log) {
    const key = defined(l.split(' ')[0])
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  assert.ok(
    [...counts.values()].every((n) => n === 1),
    `each fragment disposed exactly once: ${log.join(', ')}`,
  )
  assert.ok(log.includes('r1@1 upgrade') || log.includes('r1@1 close'))
  assert.deepEqual(errors, [])
})

test('X2c a scope opened while an upgrade is staging is served by exactly one version afterwards, and no old fragment leaks', async () => {
  const { k, errors } = mk()
  const live = new Set<string>()
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      async setup() {
        await sleep(30)
        return {}
      },
      room(r) {
        live.add(`${r.id}@${v}`)
        return { run: (s: string) => `${s}@${v}`, dispose: () => void live.delete(`${r.id}@${v}`) }
      },
    })
  await k.use(p('1'))
  const upgrading = k.use(p('2'))
  await sleep(5)
  const r9 = await k.root.open(room, { id: 'r9' }, 'r9')
  await upgrading
  await k.settled()
  assert.equal(await r9.call(host.run, 'x'), 'x@2')
  assert.deepEqual([...live], ['r9@2'])
  assert.deepEqual(errors, [])
})

test('X3a a tap reloads its own plugin and awaits it: no deadlock, and it finishes on intact old resources', async () => {
  const { k, errors } = mk({ drain: 2000 })
  let kernelRef: typeof k
  const p = (v: string) =>
    host.plugin({
      name: 'self',
      version: v,
      setup() {
        const conn = { open: true }
        return {
          cmd: {
            reload: async () => {
              await kernelRef.use(p(String(Number(v) + 1)))
              return `v${v} after reload: ${conn.open ? 'open' : 'CLOSED'}`
            },
          },
          dispose: () => {
            conn.open = false
          },
        }
      },
    })
  kernelRef = k
  await k.use(p('1'))
  const t0 = Date.now()
  const out = await within(k.root.call(host.cmd, 'reload', 'x'), 3000)
  const ms = Date.now() - t0
  assert.equal(out, 'v1 after reload: open')
  assert.ok(ms < 500, `took ${ms}ms (drain timeout is 2000ms)`)
  await k.settled()
  assert.equal(defined(k.explain().plugins[0]).version, '2')
  assert.deepEqual(errors, [])
})

test("X3b host upgrades P while P's tap is in flight, and that tap then awaits an unrelated lifecycle op: no deadlock", async () => {
  const { k, errors } = mk({ drain: 2000 })
  const gate = deferred()
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      cmd: {
        install: async () => {
          await gate.promise
          await k.use(host.plugin({ name: 'q', version: '1' }))
          return `p${v} installed q`
        },
      },
    })
  await k.use(p('1'))
  const inflight = k.root.call(host.cmd, 'install', 'x')
  await until(() => k.explain().inflight.length > 0)
  const upgrading = k.use(p('2'))
  await tick()
  gate.resolve()
  const t0 = Date.now()
  const [a, b] = await Promise.all([within(inflight, 3000), within(upgrading, 3000)])
  assert.equal(a, 'p1 installed q')
  assert.notEqual(b, 'TIMEOUT')
  assert.ok(Date.now() - t0 < 500, `took ${Date.now() - t0}ms`)
  assert.deepEqual(errors, [])
})

test('X3c an in-flight old tap calls its own published hook after the swap: the nested call sees one consistent (new) tap set', async () => {
  const { k, errors } = mk()
  const inner = hook.waterfall<string>('p/inner')
  const gate = deferred()
  const p = (v: string, wait?: Promise<void>) =>
    host.plugin({
      name: 'p',
      version: v,
      publishes: [inner],
      taps: (tap) => [tap(inner, (s: string) => `${s}+p${v}`)],
      run: async (s: string, ctx: any) => {
        if (wait) await wait
        return ctx.call(inner, `${s}>`)
      },
    })
  const q = host.plugin({ name: 'q', version: '1', taps: (tap) => [tap(inner, (s: string) => `${s}+q`)] })
  await k.use([p('1', gate.promise), q])
  const inflight = k.root.call(host.run, 'A')
  await until(() => k.explain().inflight.length > 0)
  await k.use(p('2'))
  gate.resolve()
  assert.equal(await inflight, 'A>+p2+q')
  assert.deepEqual(errors, [])
})

test('X15 disable while the plugin has a tap in the middle of a waterfall: the in-flight call still completes with it', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  const log: string[] = []
  await k.use([
    host.plugin({
      name: 'a',
      version: '1',
      run: async (s: string) => {
        await gate.promise
        return `${s}a`
      },
    }),
    host.plugin({
      name: 'b',
      version: '1',
      setup: () => ({ run: (s: string) => `${s}b`, dispose: (r) => void log.push(`b ${r}`) }),
    }),
  ])
  const inflight = k.root.call(host.run, '>')
  await until(() => k.explain().inflight.length > 0)
  await k.disable('b')
  gate.resolve()
  assert.equal(await inflight, '>ab')
  await k.settled()
  assert.deepEqual(log, ['b disable'])
  assert.deepEqual(errors, [])
})

test('X16 disable then immediately re-enable a plugin holding an exclusive resource, while an old call drains', async () => {
  const { k, errors } = mk({ drain: 1000 })
  let taken = false
  const gate = deferred()
  const p = host.plugin({
    name: 'port',
    version: '1',
    setup() {
      if (taken) throw new Error('port already bound')
      taken = true
      return {
        run: async (s: string) => {
          await gate.promise
          return s
        },
        dispose: () => {
          taken = false
        },
      }
    },
  })
  await k.use(p)
  const inflight = k.root.call(host.run, 'x')
  await until(() => k.explain().inflight.length > 0)
  await k.disable('port')
  setTimeout(() => {
    gate.resolve()
  }, 50)
  const enabled = await k.enable('port').then(
    () => 'ok',
    (e: KernelError) => e.message,
  )
  await inflight
  assert.equal(enabled, 'ok', "re-enable must not race the old generation's disposal")
  assert.deepEqual(
    errors.map((e) => e.message),
    [],
  )
})

test('X6a a consumer that captures a service in setup reaches the NEW provider after the provider is upgraded', async () => {
  const { k } = mk()
  const kv = service<{ get(): string }>('kv', { get: true })
  const provider = (v: string) =>
    host.plugin({
      name: 'kv',
      version: v,
      provides: [kv],
      setup() {
        let disposed = false
        return {
          provides: [
            provide(kv, {
              get: () => {
                if (disposed) throw new Error(`kv v${v} used after dispose`)
                return `v${v}`
              },
            }),
          ],
          dispose: () => {
            disposed = true
          },
        }
      },
    })
  const consumer = host.plugin({
    name: 'c',
    version: '1',
    deps: [kv],
    setup(ctx) {
      const store = ctx.use(kv)
      return { cmd: { get: () => store.get() } }
    },
  })
  await k.use([provider('1'), consumer])
  assert.equal(await k.root.call(host.cmd, 'get', 'x'), 'v1')
  await k.use(provider('2'))
  await k.settled()
  const got = await k.root
    .call(host.cmd, 'get', 'x')
    .catch((e: KernelError) => `ERR ${(e.cause as Error)?.message ?? e.message}`)
  assert.equal(got, 'v2')
})

test('X6b a service call started outside any hook call (timer/background) pins the provider: upgrade does not dispose it mid-call', async () => {
  const { k } = mk({ drain: 1000 })
  const kv = service<{ slow(): Promise<string> }>('kv', { slow: true })
  const gate = deferred()
  const provider = (v: string) =>
    host.plugin({
      name: 'kv',
      version: v,
      provides: [kv],
      setup() {
        const conn = { open: true }
        return {
          provides: [
            provide(kv, {
              slow: async () => {
                await gate.promise
                return conn.open ? `v${v} open` : `v${v} CLOSED`
              },
            }),
          ],
          dispose: () => {
            conn.open = false
          },
        }
      },
    })
  let background!: () => Promise<string>
  const consumer = host.plugin({
    name: 'c',
    version: '1',
    deps: [kv],
    setup(ctx) {
      background = () => ctx.use(kv).slow()
      return {}
    },
  })
  await k.use([provider('1'), consumer])
  const inflight = background()
  await tick()
  await k.use(provider('2'))
  await sleep(20)
  gate.resolve()
  assert.equal(await inflight, 'v1 open')
})

test('X6c in-flight consumer call through a hook holds the old provider until it completes', async () => {
  const { k } = mk({ drain: 1000 })
  const kv = service<{ slow(): Promise<string> }>('kv', { slow: true })
  const gate = deferred()
  const provider = (v: string) =>
    host.plugin({
      name: 'kv',
      version: v,
      provides: [kv],
      setup() {
        const conn = { open: true }
        return {
          provides: [
            provide(kv, {
              slow: async () => {
                await gate.promise
                return conn.open ? `v${v} open` : `v${v} CLOSED`
              },
            }),
          ],
          dispose: () => {
            conn.open = false
          },
        }
      },
    })
  const consumer = host.plugin({
    name: 'c',
    version: '1',
    deps: [kv],
    cmd: { get: (_s: string, ctx: any) => ctx.use(kv).slow() },
  })
  await k.use([provider('1'), consumer])
  const inflight = k.root.call(host.cmd, 'get', 'x')
  await until(() => k.explain().inflight.length > 0)
  await k.use(provider('2'))
  await sleep(20)
  gate.resolve()
  assert.equal(await inflight, 'v1 open')
  assert.equal(await k.root.call(host.cmd, 'get', 'x'), 'v2 open')
})

test('X14 failed upgrade after a resource handoff: the old version keeps a working resource after rollback', async () => {
  const { k } = mk()
  class Conn {
    open = true
    close() {
      this.open = false
    }
  }
  const conn = service<{ isOpen(): boolean }>('conn', { isOpen: true })
  let first: Conn | undefined
  const p = (v: string, failIn?: string) =>
    host.plugin({
      name: 'conn',
      version: v,
      provides: [conn],
      setup(ctx) {
        // the documented pattern (kernel-spec.md §5): adopt the live connection through ctx.resource
        const c = ctx.resource(
          'conn',
          (previous: Conn | undefined) => previous ?? new Conn(),
          (c) => {
            c.close()
          },
        )
        first ??= c
        return { provides: [provide(conn, { isOpen: () => c.open })] }
      },
      room(r) {
        if (r.id === failIn) throw new Error(`v${v} cannot start in ${r.id}`)
      },
    })
  await k.use(p('1'))
  await k.root.open(room, { id: 'r1' }, 'r1')
  await assert.rejects(k.use(p('2', 'r1')), { code: 'UPGRADE_FAILED' })
  await k.settled()
  assert.equal(defined(k.explain().plugins[0]).version, '1')
  assert.equal(first!.open, true, 'v1 is still the active version, so its connection must still be open')
  await k.disable('conn')
  await k.settled()
  assert.equal(first!.open, false, 'and v1 still owns it: disabling v1 closes it')
})

test('X14b a declined resource (reconfigure to another endpoint) is closed by the old version after the swap, not before', async () => {
  const { k } = mk({ drain: 1000 })
  class Conn {
    open = true
    readonly url: string
    constructor(url: string) {
      this.url = url
    }
    close() {
      this.open = false
    }
  }
  const made: Conn[] = []
  const gate = deferred()
  const p = (url: string) =>
    host.plugin({
      name: 'feed',
      version: '1',
      setup(ctx) {
        const c = ctx.resource(
          'conn',
          (previous: Conn | undefined) =>
            previous?.url === url ? previous : defined(made[made.push(new Conn(url)) - 1]),
          (c) => {
            c.close()
          },
        )
        return {
          cmd: {
            read: async () => {
              await gate.promise
              return `${c.url}:${c.open ? 'open' : 'CLOSED'}`
            },
          },
        }
      },
    })
  await k.use(p('a'))
  const inflight = k.root.call(host.cmd, 'read', 'x') // pins the old version and its connection
  await until(() => k.explain().inflight.length > 0)
  await k.use(p('b')) // declines 'a'
  assert.deepEqual(
    made.map((c) => `${c.url}:${c.open}`),
    ['a:true', 'b:true'],
    'the old connection stays open while v1 still serves a call',
  )
  gate.resolve()
  assert.equal(await inflight, 'a:open')
  await k.settled()
  assert.deepEqual(
    made.map((c) => `${c.url}:${c.open}`),
    ['a:false', 'b:true'],
  )
})

test('X17 an owner may tap its own published hook (e.g. a default handler / a /help command on its own command hook)', async () => {
  const { k } = mk()
  const inner = hook.waterfall<string>('p/inner')
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      publishes: [inner],
      taps: (tap) => [tap(inner, (s: string) => `${s}+self`)],
      run: (s: string, ctx: any) => ctx.call(inner, s),
    }),
  )
  assert.equal(defined(k.explain().plugins[0]).state, 'active')
  assert.equal(await k.root.call(host.run, 'x'), 'x+self')
})
