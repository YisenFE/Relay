// Ported from the hot-reload and concurrency review (design-l0/reviews/hot-reload-breaker.md). Each block
// reproduces one finding; the assertions are the reviewer's, unchanged, and pin the guarantee the fix restores.
// Titles of R6 were reworded from the defect to the guarantee (the assertions are the same).
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred, hook, host, mk, provide, room, service, until, createKernel, type KernelError } from './fixture.ts'

// ----------------------------------------------------------------------------------------------------
// R1: an adopted resource is closed under an OLDER generation's in-flight call.
//
// Spec claims: G2 "In-flight calls finish on old code and old resources"; §4.6 "Old calls therefore
// never see a closed resource" (X14b); G4 "A declined value is closed after the old version's drain".
//
// Mechanism: ownership of an adopted Res moves to the new generation at commit. When that newer
// generation later retires (disable, or a reconfigure that declines the value), retire() drains only
// the holders of the NEWER generation's fragments. The older generation that is still pinned by an
// in-flight call is not consulted, so the shared value is closed under it.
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

const feed = (version: string, url: string, gate?: Promise<void>, made?: Conn[]) =>
  host.plugin({
    name: 'feed',
    version,
    setup(ctx) {
      const fresh = () => {
        const c = new Conn(url)
        made?.push(c)
        return c
      }
      const c = ctx.resource(
        'conn',
        (prev: Conn | undefined) => (prev?.url === url ? prev : fresh()),
        (x) => {
          x.close()
        },
      )
      return {
        cmd: {
          read: async () => {
            if (gate) await gate
            return `${c.url}:${c.open ? 'open' : 'CLOSED'}`
          },
        },
      }
    },
  })

test('R1a upgrade (adopt) then disable while a v1 call is in flight: the v1 call must still see an open resource', async () => {
  const { k, errors } = mk({ drain: 2000 })
  const gate = deferred()
  await k.use(feed('1.0.0', 'a', gate.promise))
  const inflight = k.root.call(host.cmd, 'read', 'x') // pins v1 and its connection
  await until(() => k.explain().inflight.length > 0)
  await k.use(feed('1.0.1', 'a')) // v2 adopts the connection (same url)
  await k.disable('feed') // v2 retires: it has no in-flight calls of its own, so it closes the connection now
  await new Promise((r) => setTimeout(r, 20))
  gate.resolve()
  assert.equal(await inflight, 'a:open', 'G2/X14b: the v1 call that is still draining must not see a closed resource')
  await k.settled()
  assert.deepEqual(errors, [])
})

test('R1b upgrade (adopt) then reconfigure (decline) while a v1 call is in flight: the v1 call must still see an open resource', async () => {
  const { k, errors } = mk({ drain: 2000 })
  const gate = deferred()
  const made: Conn[] = []
  await k.use(feed('1.0.0', 'a', gate.promise, made))
  const inflight = k.root.call(host.cmd, 'read', 'x')
  await until(() => k.explain().inflight.length > 0)
  await k.use(feed('1.0.1', 'a', undefined, made)) // adopt
  await k.use(feed('1.0.2', 'b', undefined, made)) // decline: 'a' is closed "after the old version's drain"
  await new Promise((r) => setTimeout(r, 20))
  const aOpenWhileV1Pinned = defined(made[0]).open
  gate.resolve()
  const out = await inflight
  assert.equal(aOpenWhileV1Pinned, true, 'connection a was closed while v1 (which uses it) still had a call in flight')
  assert.equal(out, 'a:open')
  await k.settled()
  assert.equal(defined(made[0]).open, false, 'after every holder drained, a is closed exactly once')
  assert.deepEqual(errors, [])
})

// ----------------------------------------------------------------------------------------------------
// R2: order drift while an upgrade stages.
//
// Spec claims: G1 "A call started before a commit sees only old taps"; G13 "Deterministic order,
// recomputed from declarations at every commit"; §7 "Registration time and activation time never
// affect it"; §8.3 step 1-4: nothing changes before the synchronous commit.
//
// Mechanism: use() calls this.rank(<prospective declarations>) BEFORE swap(), which mutates rec.rank on
// the live records. TapRec.rank is a getter over rec.rank, so every call made while the new version
// stages (setup may take up to setupTimeoutMs) runs the OLD taps in the NEW order. If the upgrade then
// rolls back, the order flips back: calls observed an order that was never committed.
const a = host.plugin({ name: 'a', version: '1.0.0', run: (s: string) => `${s}a` })
const b = (version: string, extra: { before?: string[] } = {}, setup?: () => Promise<void>) =>
  host.plugin({
    name: 'b',
    version,
    ...extra,
    run: (s: string) => `${s}b`,
    ...(setup
      ? {
          async setup() {
            await setup()
          },
        }
      : {}),
  })

test('R2a a call made while an upgrade that adds before:[a] is still staging runs the OLD taps in the OLD order', async () => {
  const { k, errors } = mk({ setup: 2000 })
  await k.use([a, b('1.0.0')])
  assert.equal(await k.root.call(host.run, '>'), '>ab')
  const gate = deferred()
  let staging = false
  const upgrading = k.use(
    b('1.0.1', { before: ['a'] }, async () => {
      staging = true
      await gate.promise
    }),
  )
  await until(() => staging)
  const during = await k.root.call(host.run, '>') // b@1.0.1 is not committed: its declarations must not apply yet
  gate.resolve()
  await upgrading
  assert.equal(await k.root.call(host.run, '>'), '>ba', 'after the commit the new edge applies')
  assert.equal(during, '>ab', 'before the commit, the live declarations decide the order (G1/G13)')
  assert.deepEqual(errors, [])
})

test('R2b a rolled-back upgrade must not have changed the order that calls observed while it staged', async () => {
  const { k } = mk({ setup: 2000 })
  await k.use([a, b('1.0.0')])
  const gate = deferred()
  let staging = false
  const upgrading = k.use(
    b('1.0.1', { before: ['a'] }, async () => {
      staging = true
      await gate.promise
      throw new Error('v1.0.1 cannot start')
    }),
  )
  await until(() => staging)
  const during = await k.root.call(host.run, '>')
  const rankDuring = k
    .explain()
    .plugins.map((p) => `${p.name}:${p.rank}`)
    .join(',')
  gate.resolve()
  await assert.rejects(upgrading, { code: 'UPGRADE_FAILED' })
  const after = await k.root.call(host.run, '>')
  assert.equal(after, '>ab')
  assert.equal(during, after, 'a failed upgrade changes nothing (G3), including the order seen while it staged')
  assert.equal(rankDuring, 'a:0,b:1', 'explain() showed ranks of declarations that were never committed')
})

// ----------------------------------------------------------------------------------------------------
// R3: a failed batch upgrade left the other batch members half-applied and silently pending.
//
// Spec claims: G3 "A failed upgrade changes nothing"; §9.3 "Nothing fails silently: a plugin whose
// dependencies are unmet is inactive with the reason"; K8 "never silent pending".
//
// Mechanism (as found): use() registered new records and rewrote non-live records BEFORE it awaited
// swap(upgrades), and a failing swap left those writes behind; the next unrelated lifecycle operation
// activated them. Fixed first by writing the other members only after the upgrades committed; since
// feishu-cc's M3 (kernel-spec §18.10) such a batch is refused before anything runs: a batch either
// upgrades live plugins or gives plugins that are not live their objects, never both.
const failing = (version: string, fail: boolean) =>
  host.plugin({
    name: 'a',
    version,
    setup() {
      if (fail) throw new Error(`a@${version} cannot start`)
    },
  })

test('R3a use([upgrade, new plugin]) is refused before anything runs: the new plugin is not installed, and an unrelated op does not activate it', async () => {
  const { k } = mk()
  const setups: string[] = []
  await k.use(failing('1.0.0', false))
  const n = host.plugin({
    name: 'n',
    version: '1.0.0',
    setup() {
      setups.push('n')
    },
  })
  await assert.rejects(k.use([failing('1.0.1', true), n]), { code: 'INVALID', message: /n is not running, a is/ })
  assert.deepEqual(
    k.explain().plugins.map((p) => `${p.name}@${p.version} ${p.state}`),
    ['a@1.0.0 active'],
  )
  await k.use(host.plugin({ name: 'unrelated', version: '1.0.0' }))
  assert.deepEqual(setups, [], 'n was activated as a side effect of an unrelated use(), after its batch was refused')
})

test('R3b use([upgrade, new version of a disabled plugin]) is refused before anything runs: the disabled plugin keeps its object and stays disabled', async () => {
  const { k } = mk()
  const setups: string[] = []
  const d = (version: string) =>
    host.plugin({
      name: 'd',
      version,
      setup() {
        setups.push(`d@${version}`)
      },
    })
  await k.use([failing('1.0.0', false), d('1.0.0')])
  await k.disable('d')
  setups.length = 0
  await assert.rejects(k.use([failing('1.0.1', true), d('1.0.1')]), {
    code: 'INVALID',
    message: /d is not running, a is/,
  })
  const shown = k.explain().plugins.find((p) => p.name === 'd')!
  assert.equal(`${shown.version} ${shown.state}`, '1.0.0 disabled')
  await k.use(host.plugin({ name: 'unrelated', version: '1.0.0' }))
  assert.deepEqual(
    setups,
    [],
    `d showed ${shown.state}@${shown.version} after the refused batch, then started as a side effect of an unrelated use()`,
  )
})

// ----------------------------------------------------------------------------------------------------
// R4: remove() then use() of the same name does not wait for the old generation's retirement.
//
// Spec claims: G15 "Re-activation waits for its own retirement ... such as a port or a lock" (X16);
// §8.6 remove(name) then use() replaces a plugin without handing its resources over.
//
// Mechanism: the retirement promise is tracked on the plugin record (rec.retiring). remove() deletes the
// record; the next use() creates a fresh record with an empty retiring set, so evaluate() activates the
// new generation immediately while the old one still holds its exclusive resource (the drain waits for an
// in-flight call). remove() then use() therefore failed exactly the way X16 guards against.
let bound = false
const port = (version: string, gate?: Promise<void>) =>
  host.plugin({
    name: 'port',
    version,
    setup() {
      if (bound) throw new Error('EADDRINUSE: port already bound')
      bound = true
      return {
        run: async (s: string) => {
          if (gate) await gate
          return s
        },
        dispose: () => {
          bound = false
        },
      }
    },
  })

test('R4 remove() then use() of a lower version while an old call drains: the new setup must not race the old dispose', async () => {
  const { k } = mk({ drain: 1000 })
  bound = false
  const gate = deferred()
  await k.use(port('2.0.0', gate.promise))
  const inflight = k.root.call(host.run, 'x')
  await until(() => k.explain().inflight.length > 0)
  await k.remove('port') // replace without a handoff
  setTimeout(() => {
    gate.resolve()
  }, 50)
  const installed = await k.use(port('1.0.0')).then(
    () => 'ok',
    (e: KernelError) => e.message,
  )
  await inflight
  await k.settled()
  assert.equal(installed, 'ok', 'G15: re-activating the same name must wait for the old generation to release the port')
})

test('R4 control: disable() then enable() in the same situation waits (X16) and succeeds', async () => {
  const { k } = mk({ drain: 1000 })
  bound = false
  const gate = deferred()
  await k.use(port('2.0.0', gate.promise))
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
  await k.settled()
  assert.equal(enabled, 'ok')
})

// ----------------------------------------------------------------------------------------------------
// R5: during an upgrade, the new version's setup() calling its own published hook sees NEITHER its own
// root taps NOR its predecessor's: a tap set that belongs to no version.
//
// Spec claims: §8.2 "A staging generation's own code (its setup(), or a call it makes) also sees its own
// fragments, instead of its live predecessor's (K3)"; §4.3 "At the root, the plugin object's own static
// keys ... and the fragment returned by setup() together form one fragment"; X17 an owner may tap its
// own published hook (a default handler).
//
// Mechanism: build() absorbs the static keys into a frag whose state is 'building' and which is not yet in
// node.frags; visible() needs state 'built'. visible() also hides the live predecessor from a staging
// viewer of the same plugin. So the root-level own tap is invisible to setup() on first activation, and on
// upgrade the plugin's own contribution vanishes entirely for that call (the K3 test only covers a
// non-root scope handler, where the root fragment is already built).
const route = hook.first<[path: string], string>('router/route', { keyed: true })

test("R5 a new version's setup() calling its own hook must see its own default tap (or at least its predecessor's), never neither", async () => {
  const k = createKernel(host, { onError: () => {} })
  const seen: string[] = []
  const router = (v: string) =>
    host.plugin({
      name: 'router',
      version: v,
      publishes: [route],
      taps: (tap) => [tap(route, { home: () => `home from v${v}` })], // X17: the owner's own default handler
      async setup(ctx) {
        seen.push(`v${v} setup sees: ${await ctx.call(route, 'home', '/')}`)
      },
    })
  await k.use(router('1.0.0'))
  await k.use(router('1.0.1'))
  assert.equal(await k.root.call(host.run, 'x'), 'x') // sanity: kernel healthy
  assert.deepEqual(seen, ['v1.0.0 setup sees: home from v1.0.0', 'v1.0.1 setup sees: home from v1.0.1'])
})

// ----------------------------------------------------------------------------------------------------
// R6: a call that is "drained" by a scope close cannot finish if it makes a nested call.
//
// Spec claims: §6 "Closing a scope drains before it disposes, like a reload does: in-flight calls at or
// below the scope keep their fragments until they finish"; G7 "A handler may upgrade or disable its own
// plugin, or close its own scope, and it finishes on intact old resources".
//
// Contrast: after a reload, an in-flight old tap may still call its own published hook (X3c). After a
// scope close the same nested call is refused with SCOPE_CLOSED (call() checks node.closing), while a
// service call from the same handler is still allowed (invokeService has no closing check). A command that
// closes its own room and then renders its reply through its own published hook fails.
test('R6a host closes a room while a command in it is in flight: the drained command may still call its own hook (as after a reload, X3c)', async () => {
  const { k, errors } = mk({ drain: 1000 })
  const render = hook.waterfall<string>('card/render')
  const gate = deferred()
  await k.use(
    host.plugin({
      name: 'card',
      version: '1.0.0',
      publishes: [render],
      room: () => ({
        cmd: {
          slow: async (s: string, ctx) => {
            await gate.promise
            return ctx.call(render, `card(${s})`)
          },
        },
      }),
    }),
  )
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const inflight = r1.call(host.cmd, 'slow', 'x')
  await until(() => k.explain().inflight.length > 0)
  await r1.close() // the in-flight call is drained ("keeps its fragments until it finishes")
  gate.resolve()
  const out = await inflight.catch((e: KernelError) => `${e.code} <- ${(e.cause as KernelError)?.code}`)
  assert.equal(out, 'card(x)', 'a drained call should be able to finish, as it can after a reload (X3c)')
  assert.deepEqual(errors, [])
})

test('R6b the same drained handler may use a service and call its hook alike (no hook/service asymmetry)', async () => {
  const { k } = mk({ drain: 1000 })
  const render = hook.waterfall<string>('card/render')
  const clock = service<{ now(): string }>('clock', { now: true })
  const gate = deferred()
  const results: string[] = []
  await k.use([
    host.plugin({ name: 'clock', version: '1.0.0', provides: [provide(clock, { now: () => 'noon' })] }),
    host.plugin({
      name: 'card',
      version: '1.0.0',
      publishes: [render],
      deps: [clock],
      room: () => ({
        cmd: {
          slow: async (s: string, ctx) => {
            await gate.promise
            results.push(`service: ${ctx.use(clock).now()}`)
            try {
              results.push(`hook: ${await ctx.call(render, s)}`)
            } catch (e) {
              results.push(`hook: ${(e as KernelError).code}`)
            }
            return s
          },
        },
      }),
    }),
  ])
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  const inflight = r1.call(host.cmd, 'slow', 'x')
  await until(() => k.explain().inflight.length > 0)
  await r1.close()
  gate.resolve()
  await inflight
  assert.deepEqual(results, ['service: noon', 'hook: x'])
})

// ----------------------------------------------------------------------------------------------------
// R7: G15 (re-activation awaits its own retirement) inverts lock order with K6 (dispose may request
// lifecycle work).
//
// Spec claims: K6/G7 "retirement is detached: dispose() may request lifecycle work" (test K6 detached);
// G15 "Enabling a plugin again waits until its previous generation has released what it held".
//
// Mechanism: enable() runs inside the lifecycle queue and, in evaluate(), awaits rec.retiring. The
// retirement's dispose() awaits kernel.use(fallback), which is queued BEHIND the enable. Neither can
// proceed until disposeTimeoutMs abandons the dispose: the enable stalls for the full dispose timeout and a
// TIMEOUT is reported against a dispose that did nothing wrong.
test("R7 disable(p) + enable(p) where p's dispose installs a fallback: no stall, no spurious dispose TIMEOUT", async () => {
  const { k, errors } = mk({ dispose: 1500 })
  const p = host.plugin({
    name: 'p',
    version: '1.0.0',
    setup: () => ({
      // e.g. hand traffic to a fallback while p is down (K6: dispose may request lifecycle work)
      // after first flushing its connection asynchronously (any await before the lifecycle request)
      dispose: async (why) => {
        if (why !== 'disable') return
        await new Promise((r) => setTimeout(r, 20)) // flush / close the connection
        await k.use(host.plugin({ name: 'fallback', version: '1.0.0' }))
      },
    }),
  })
  await k.use(p)
  await k.disable('p')
  const t0 = Date.now()
  await k.enable('p') // evaluate() awaits p's retirement, whose dispose awaits a use() queued behind this enable
  const ms = Date.now() - t0
  await k.settled()
  assert.deepEqual(
    errors.map((e) => `${e.code} ${e.phase}`),
    [],
    'the dispose was reported as timed out although only the kernel blocked it',
  )
  assert.ok(ms < 500, `enable() stalled ${ms} ms (disposeTimeoutMs = 1500)`)
})

// ----------------------------------------------------------------------------------------------------
// R9: when a hook's ownership moves inside one batch upgrade, the new owner cannot call it in setup().
//
// Spec claims: §8.4 "an owner may call its hook during its own setup(), while it is still staging (K3)";
// validation accepts the batch because it checks the prospective set.
//
// Mechanism: publisherOf(id) scans records in insertion order and checks r.def (live) before
// r.staging.def, so while [a@2 (drops X), b@2 (publishes X)] stages, the owner of X is still a, and b@2's
// setup gets NOT_OWNER, which fails the whole upgrade.
test('R9 ownership of a hook moves from a to b in one batch: b@2 may call it during its own setup', async () => {
  const { k } = mk()
  const x = hook.waterfall<string>('x/h')
  await k.use([
    host.plugin({ name: 'a', version: '1.0.0', publishes: [x] }),
    host.plugin({ name: 'b', version: '1.0.0', taps: (tap) => [tap(x, (s: string) => `${s}!`)] }),
  ])
  let warmed: string | undefined
  const res = await k
    .use([
      host.plugin({ name: 'a', version: '2.0.0' }),
      host.plugin({
        name: 'b',
        version: '2.0.0',
        publishes: [x],
        taps: (tap) => [tap(x, (s: string) => `${s}!`)],
        async setup(ctx) {
          warmed = await ctx.call(x, 'warm')
        },
      }),
    ])
    .then(
      () => 'ok',
      (e) => `${e.code}: ${e.message}`,
    )
  assert.equal(res, 'ok')
  assert.equal(typeof warmed, 'string')
})

// ----------------------------------------------------------------------------------------------------
// R8: the reviewer showed G1 overclaimed batch atomicity ("even for a batch use([a, b])"). G1 is narrowed, not
// extended: the live upgrades of one batch commit together; other members activate one at a time, in rank order.
test('R8 (G1 narrowed) the upgrades of one batch commit together; fresh installs in a batch activate one at a time in rank order', async () => {
  const { k } = mk({ setup: 2000 })
  const p = (name: string, version: string, extra: object = {}) =>
    host.plugin({ name, version, ...extra, run: (s: string) => `${s}${name}${version[0]}` })
  await k.use([p('a', '1.0.0'), p('b', '1.0.0')])
  const gate = deferred()
  let staging = false
  const upgrading = k.use([
    p('a', '2.0.0'),
    p('b', '2.0.0', {
      async setup() {
        staging = true
        await gate.promise
      },
    }),
  ])
  await until(() => staging)
  assert.equal(await k.root.call(host.run, '>'), '>a1b1', 'a@2 is staged, but not committed while b@2 still stages')
  gate.resolve()
  await upgrading
  assert.equal(await k.root.call(host.run, '>'), '>a2b2')
  const gate2 = deferred()
  let installing = false
  const both = k.use([
    p('c', '1.0.0'),
    p('d', '1.0.0', {
      after: ['c'],
      async setup() {
        installing = true
        await gate2.promise
      },
    }),
  ])
  await until(() => installing)
  assert.equal(
    await k.root.call(host.run, '>'),
    '>a2b2c1',
    'fresh installs are not one unit: c is live while d still sets up',
  )
  gate2.resolve()
  await both
  assert.equal(await k.root.call(host.run, '>'), '>a2b2c1d1')
})

test('R6c a context captured by a finished call is refused once its scope closed: SCOPE_CLOSED while the scope drains, STALE once disposed', async () => {
  const { k } = mk({ drain: 1000 })
  const render = hook.waterfall<string>('card/render')
  const gate = deferred()
  let later!: () => Promise<string>
  await k.use(
    host.plugin({
      name: 'card',
      version: '1.0.0',
      publishes: [render],
      room: () => ({
        cmd: {
          arm: (s: string, ctx) => {
            later = () => ctx.call(render, s)
            return s
          },
          slow: async (s: string) => {
            await gate.promise
            return s
          },
        },
      }),
    }),
  )
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  await r1.call(host.cmd, 'arm', 'x') // e.g. a timer set by the handler, firing after the handler returned
  const draining = r1.call(host.cmd, 'slow', 'y') // keeps the room's fragment from being disposed
  await until(() => k.explain().inflight.length > 0)
  await r1.close()
  await assert.rejects(later(), { code: 'SCOPE_CLOSED' }) // not a drained call: no new work on a closed scope
  gate.resolve()
  assert.equal(await draining, 'y')
  await k.settled()
  await assert.rejects(later(), { code: 'STALE' })
})

test('R12 after root.close(), a use() of a retiring name rejects at once (SCOPE_CLOSED), without first waiting for the retirement', async () => {
  const { k } = mk({ drain: 2000 })
  const gate = deferred()
  await k.use(
    host.plugin({
      name: 'p',
      version: '1.0.0',
      run: async (s: string) => {
        await gate.promise
        return s
      },
    }),
  )
  const inflight = k.root.call(host.run, 'x') // holds p's generation: its retirement drains for up to 2 s
  await until(() => k.explain().inflight.length > 0)
  await k.root.close()
  const t0 = Date.now()
  await assert.rejects(k.use(host.plugin({ name: 'p', version: '1.0.1' })), { code: 'SCOPE_CLOSED' })
  assert.ok(Date.now() - t0 < 100, `use() waited ${String(Date.now() - t0)} ms`)
  gate.resolve()
  await inflight
  await k.settled()
})
