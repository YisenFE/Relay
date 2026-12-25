// Added after implementation ticket 02's independent review: each test pins a spec clause (scopes, staging, §3.6, §6,
// §8.2-§8.4) that one of the reviewer's mutants showed no test guarded. The title names the mutant id(s) and the clause.
// Races between a scope's open/close and an upgrade's staging are made deterministic with deferred() gates inside the
// handlers, never with sleeps.
import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deferred, hook, host, KernelError, mk, msg, provide, room, service, tick, until } from './fixture.ts'

test('S-concurrent-same-name (§3.6 open: CONFLICT when the name is taken, also by an open still in progress): of two concurrent opens of one name, one opens and the other rejects', async () => {
  const { k, errors } = mk()
  await k.use(host.plugin({ name: 'p', version: '1', room: (r) => ({ run: (s: string) => `${s}|${r.id}` }) }))
  const both = await Promise.allSettled([
    k.root.open(room, { id: 'a' }, 'same'),
    k.root.open(room, { id: 'b' }, 'same'),
  ])
  assert.deepEqual(
    both.map((r) => (r.status === 'fulfilled' ? 'opened' : (r.reason as KernelError).code)),
    ['opened', 'CONFLICT'],
  )
  assert.deepEqual(
    k.explain().scopes.children.map((c) => c.path),
    ['root/room:same'],
  )
  assert.deepEqual(errors, [])
})

test('G10-open-attaches-under-closed (§3.6 open rejects with SCOPE_CLOSED when the parent is closing; §6 close): a child whose parent closes while it opens is not attached, and what it built is disposed once, with close', async () => {
  const { k, errors } = mk()
  const started = deferred()
  const gate = deferred()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      msg: async (m) => {
        started.resolve()
        await gate.promise
        return { fan: () => m.id, dispose: (why) => void log.push(`${m.id} ${why}`) }
      },
    }),
  )
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const opening = r.open(msg, { id: 'm' }, 'm').then(
    () => 'opened',
    (e: KernelError) => e.code,
  )
  await started.promise // the child is opening: its handler waits on the gate
  await r.close()
  gate.resolve()
  assert.equal(await opening, 'SCOPE_CLOSED')
  await k.settled()
  assert.deepEqual(log, ['m close'])
  assert.deepEqual(errors, [])
})

test('U6-close-while-child-opens (§3.6 close, §6, §8.2): a scope closed while a child of it is opening disposes what the child built before its own fragments, and settled() waits for both', async () => {
  const { k, errors } = mk()
  const started = deferred()
  const gate = deferred()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: (r) => ({ dispose: (why) => void log.push(`room ${r.id} ${why}`) }),
      msg: async (m) => {
        started.resolve()
        await gate.promise
        return { dispose: (why) => void log.push(`msg ${m.id} ${why}`) }
      },
    }),
  )
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const opening = r.open(msg, { id: 'm' }, 'm').then(
    () => 'opened',
    (e: unknown) => (e instanceof KernelError ? e.code : e),
  )
  await started.promise // the child is opening: its handler waits on the gate
  await r.close()
  const settled = k.settled().then(() => void log.push('settled')) // asked while the child's handler still runs
  await tick()
  gate.resolve()
  await settled
  assert.deepEqual(log, ['msg m close', 'room r close', 'settled'])
  assert.equal(await opening, 'SCOPE_CLOSED')
  assert.deepEqual(errors, [])
})

test("S-close-signal-not-aborted, C-scope-signal-not-followed (§3.6 close and §6: after the drain the scope signal aborts; a call follows its scope's signal): a nested call started during the drain that outlives it is aborted", async () => {
  const { k, errors } = mk()
  const inner = hook.first<[], string>('owner/inner')
  const gate = deferred() // holds the host's call at the room until the room is closing
  const late = deferred() // the nested call's tap answers only once this resolves
  let innerSignal: AbortSignal | undefined
  let nested: Promise<string> | undefined
  await k.use(
    host.plugin({
      name: 'owner',
      version: '1',
      publishes: [inner],
      taps: (tap) => [
        tap(inner, async (ctx) => {
          innerSignal = ctx.signal
          await late.promise
          return 'late'
        }),
      ],
      room: () => ({
        note: async (_s: string, ctx) => {
          await gate.promise
          // Allowed while this call drains (R6a); not awaited, so it outlives this call and the drain.
          nested = ctx.call(inner).then(
            (v) => `resolved ${v}`,
            (e: KernelError) => e.code,
          )
        },
      }),
    }),
  )
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const calling = r.call(host.note, 'x')
  await until(() => k.explain().inflight.length === 1)
  await r.close()
  gate.resolve()
  await calling
  await k.settled() // the drain ended (the host's call finished), the scope signal aborted, the fragments were disposed
  const abortedBySettled = innerSignal?.aborted
  late.resolve()
  const out = await nested
  assert.deepEqual([abortedBySettled, out], [true, 'ABORTED'])
  assert.deepEqual(errors, [])
})

test('G10-closing-scope-fails-upgrade (§8.4 G10: a scope closed during staging is skipped, not failed): a new version whose handler throws in a scope that closed while it built there still upgrades', async () => {
  const { k, errors } = mk()
  const started = deferred()
  const gate = deferred()
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      room: async (r) => {
        if (v === '2' && r.id === 'gone') {
          started.resolve()
          await gate.promise
          throw new Error('the scope went away')
        }
        return { run: (s: string) => `${s}|${r.id}@${v}` }
      },
    })
  await k.use(p('1'))
  const gone = await k.root.open(room, { id: 'gone' }, 'gone')
  const stay = await k.root.open(room, { id: 'stay' }, 'stay')
  const upgrading = k.use(p('2')).then(
    (s) => s.map((x) => `${x.name}@${x.version} ${x.state}`),
    (e: KernelError) => e.code,
  )
  await started.promise // p@2 is building in 'gone'
  await gone.close()
  gate.resolve()
  assert.deepEqual(await upgrading, ['p@2 active'])
  assert.equal(await stay.call(host.run, 'x'), 'x|stay@2')
  await k.settled()
  assert.deepEqual(errors, [])
})

test('G11-attach-retiring, F-attach-reason (§8.4 G11: each fragment disposed exactly once; §8.5 disable: released with disable): a fragment that finishes building after its plugin was disabled is disposed once, with reason disable', async () => {
  const { k, errors } = mk()
  const started = deferred()
  const gate = deferred()
  const log: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: async (r) => {
        started.resolve()
        await gate.promise
        return { run: (s: string) => `${s}|p`, dispose: (why) => void log.push(`${r.id} ${why}`) }
      },
    }),
  )
  const opening = k.root.open(room, { id: 'r' }, 'r')
  await started.promise // p@1 is building in 'r'
  await k.disable('p')
  gate.resolve()
  const r = await opening
  await k.settled()
  assert.deepEqual(log, ['r disable'])
  assert.equal(await r.call(host.run, 'x'), 'x', 'a disabled plugin serves nothing in the scope')
  assert.deepEqual(errors, [])
})

test("F-attach-discarded (§8.2 a discarded generation's fragments are released with rollback, deepest first; §8.4 G3, G11): a fragment still building in a scope opened during an upgrade that then fails is disposed with rollback before its parent, and before use() rejects", async () => {
  const { k, errors } = mk()
  const oldStarted = deferred()
  const oldGate = deferred()
  const newStarted = deferred()
  const newGate = deferred()
  const log: string[] = []
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      setup: () => ({ dispose: (why) => void log.push(`root@${v} ${why}`) }),
      room: async (r) => {
        if (v === '2' && r.id === 'old') {
          oldStarted.resolve()
          await oldGate.promise
          throw new Error('p@2 fails in old')
        }
        if (v === '2' && r.id === 'new') {
          newStarted.resolve()
          await newGate.promise
        }
        return { run: (s: string) => `${s}|${r.id}@${v}`, dispose: (why) => void log.push(`${r.id}@${v} ${why}`) }
      },
    })
  await k.use(p('1'))
  await k.root.open(room, { id: 'old' }, 'old')
  const upgrading = k
    .use(p('2'))
    .then(
      () => 'upgraded',
      (e: KernelError) => e.code,
    )
    .finally(() => void log.push('use() settled'))
  await oldStarted.promise // the swap waits in 'old'
  const opening = k.root.open(room, { id: 'new' }, 'new')
  await newStarted.promise // the new scope builds p@2 itself (its root fragment exists)
  oldGate.resolve() // p@2 fails in 'old': the upgrade rolls back while p@2 still builds in 'new'
  await tick()
  assert.deepEqual(log, [], 'the rollback waits for the build in new')
  newGate.resolve()
  assert.equal(await upgrading, 'UPGRADE_FAILED')
  const s = await opening
  await k.settled()
  assert.deepEqual(log, ['new@2 rollback', 'root@2 rollback', 'use() settled'])
  assert.equal(await s.call(host.run, 'x'), 'x|new@1')
  assert.deepEqual(
    errors.map((e) => e.code),
    ['UPGRADE_FAILED'],
  )
})

test('G3-open-failure-ignored (§8.3 step 3: a fragment that failed in a scope opened during staging fails the upgrade; §8.4 G3, G10): the upgrade rolls back and the new scope is served by the live version', async () => {
  const { k, errors } = mk()
  const oldStarted = deferred()
  const oldGate = deferred()
  const holdStarted = deferred()
  const holdGate = deferred()
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      room: async (r) => {
        if (v === '2' && r.id === 'new') throw new Error('p@2 fails in new')
        if (v === '2' && r.id === 'old') {
          oldStarted.resolve()
          await oldGate.promise
        }
        return { fan: () => `p${v}` }
      },
    })
  // q ranks after p (independent plugins rank by name), so it runs in 'new' after p@2 failed there, and keeps 'new'
  // opening until the swap has made its last check: the swap never sees 'new' attached.
  const q = host.plugin({
    name: 'q',
    version: '1',
    room: async (r) => {
      if (r.id === 'new') {
        holdStarted.resolve()
        await holdGate.promise
      }
    },
  })
  await k.use([p('1'), q])
  await k.root.open(room, { id: 'old' }, 'old')
  const upgrading = k.use(p('2')).then(
    () => 'upgraded',
    (e: KernelError) => e.code,
  )
  await oldStarted.promise
  const opening = k.root.open(room, { id: 'new' }, 'new')
  await holdStarted.promise
  oldGate.resolve()
  const upgrade = await upgrading
  holdGate.resolve()
  const s = await opening
  assert.equal(upgrade, 'UPGRADE_FAILED')
  assert.deepEqual(await s.call(host.fan, 'x'), ['p1'], 'the new scope is served by exactly one version: the live one')
  assert.equal(k.explain().plugins.find((x) => x.name === 'p')?.version, '1')
  assert.deepEqual(
    errors.map((e) => e.code),
    ['UPGRADE_FAILED'],
  )
})

test("G5-scope-bindings-invisible (§4.3 a binding is visible at its scope and below; §6 a call sees its scope's bindings and its ancestors'): a binding made in a room reaches a consumer called in that room", async () => {
  const { k, errors } = mk()
  const per = service<{ name(): string }>('per-room', { name: true })
  await k.use(
    host.plugin({
      name: 'prov',
      version: '1',
      provides: [per],
      room: (r) => ({ provides: [provide(per, { name: () => `bound in ${r.id}` })] }),
    }),
  )
  await k.use(
    host.plugin({
      name: 'cons',
      version: '1',
      deps: [per],
      room: () => ({ run: (_s: string, ctx) => ctx.use(per).name() }),
    }),
  )
  const r = await k.root.open(room, { id: 'r1' }, 'r1')
  assert.equal(await r.call(host.run, 'x').catch((e: KernelError) => e.code), 'bound in r1')
  assert.deepEqual(errors, [])
})

test("G5-staging-prefers-live-binding (§8.2 visibility, K3: a staging version's code sees its own fragments): while one batch moves a service from a to b, b@2's scope handler reaches b@2's binding, not a@1's", async () => {
  const { k, errors } = mk()
  const moving = service<{ who(): string }>('moving', { who: true })
  const seen: (string | undefined)[] = []
  await k.use([
    host.plugin({ name: 'a', version: '1', provides: [provide(moving, { who: () => 'a1' })] }),
    host.plugin({ name: 'b', version: '1' }),
  ])
  await k.root.open(room, { id: 'r' }, 'r')
  await k.use([
    host.plugin({ name: 'a', version: '2' }),
    host.plugin({
      name: 'b',
      version: '2',
      provides: [provide(moving, { who: () => 'b2' })],
      optional: [moving],
      room: (_r, ctx) => {
        seen.push(ctx.use(moving)?.who())
      },
    }),
  ])
  assert.deepEqual(
    seen,
    ['b2'],
    'a@1 is still live and bound at the root while b@2 stages, but b@2 reaches its own binding',
  )
  assert.deepEqual(errors, [])
})

test("R9-prospective-for-all (§8.4 ownership, R9: only a staging version resolves owners from the batch, everyone else from the committed declarations): the committed owner's in-flight code may still call its hook while a batch that moves it stages", async () => {
  const { k, errors } = mk()
  const moved = hook.notify('shared/moved')
  const gate = deferred()
  const staging = deferred()
  const release = deferred()
  await k.use([
    host.plugin({
      name: 'a',
      version: '1',
      publishes: [moved],
      run: async (s: string, ctx) => {
        await gate.promise
        return ctx.call(moved).then(
          () => `${s} called`,
          (e: KernelError) => `${s} ${e.code}`,
        )
      },
    }),
    host.plugin({ name: 'b', version: '1' }),
  ])
  const calling = k.root.call(host.run, 'a@1')
  await until(() => k.explain().inflight.length === 1)
  const batch = k.use([
    host.plugin({ name: 'a', version: '2' }),
    host.plugin({
      name: 'b',
      version: '2',
      publishes: [moved],
      async setup() {
        staging.resolve()
        await release.promise
      },
    }),
  ])
  await staging.promise // the batch stages: b@2's setup runs
  gate.resolve()
  const out = await calling
  release.resolve()
  await batch
  assert.equal(out, 'a@1 called')
  assert.deepEqual(errors, [])
})

test("G14-discarded-staging-kept (§8.4 G3 a failed upgrade changes nothing, G14 nothing retained): after a failed batch that would have moved a hook, its owner's next version may still call it during its setup", async () => {
  const { k, errors } = mk()
  const x = hook.notify('owner/x')
  await k.use(host.plugin({ name: 'other', version: '1' })) // installed first: owners are looked up in install order
  await k.use(host.plugin({ name: 'owner', version: '1', publishes: [x] }))
  const failed = await k
    .use([
      host.plugin({ name: 'owner', version: '2' }),
      host.plugin({
        name: 'other',
        version: '2',
        publishes: [x],
        setup() {
          throw new Error('other@2 fails')
        },
      }),
    ])
    .then(
      () => 'upgraded',
      (e: KernelError) => e.code,
    )
  let warmed = 'setup did not run'
  const next = await k
    .use(
      host.plugin({
        name: 'owner',
        version: '3',
        publishes: [x],
        async setup(ctx) {
          warmed = await ctx.call(x).then(
            () => 'called',
            (e: KernelError) => e.code,
          )
        },
      }),
    )
    .then(
      (s) => s.map((p) => `${p.name}@${p.version} ${p.state}`),
      (e: KernelError) => e.code,
    )
  assert.deepEqual([failed, warmed, next], ['UPGRADE_FAILED', 'called', ['owner@3 active']])
  assert.deepEqual(
    errors.map((e) => e.code),
    ['UPGRADE_FAILED'],
  )
})

test('X-scope-inflight-zero (§10 explain().scopes[].inflight counts the calls running at that scope)', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: () => ({
        run: async (s: string) => {
          await gate.promise
          return `${s}!`
        },
      }),
    }),
  )
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const calling = r.call(host.run, 'x')
  await until(() => k.explain().inflight.length === 1)
  const { scopes } = k.explain()
  const during = [scopes.inflight, defined(scopes.children[0]).inflight]
  gate.resolve()
  assert.equal(await calling, 'x!')
  assert.deepEqual([during, defined(k.explain().scopes.children[0]).inflight], [[0, 1], 0])
  assert.deepEqual(errors, [])
})

test('UB-gap Runtime.close (§3.6 close: root.close() shuts the kernel down, every plugin disabled): a plugin whose first activation is running when the root closes ends disabled because the kernel closed, and nothing reports it as failed', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  let started = false
  const using = k.use(
    host.plugin({
      name: 'p',
      version: '1',
      async setup() {
        started = true
        await gate.promise
      },
    }),
  )
  await until(() => started)
  await k.root.close()
  gate.resolve()
  assert.deepEqual(await using, [{ name: 'p', version: '1', state: 'disabled', reason: 'kernel closed' }])
  await k.settled()
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.state, p.reason, p.lastError]),
    [['disabled', 'kernel closed', undefined]],
  )
  assert.deepEqual(errors, [])
})

test('SM-close-then-setup-fails (§3.6 close, §18.12, §18.14): a first activation whose setup fails after root.close() took it is no failure: not reported, and not counted in errors or lastError', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  let started = false
  const using = k.use(
    host.plugin({
      name: 'p',
      version: '1',
      async setup() {
        started = true
        await gate.promise
        throw new Error('boom')
      },
    }),
  )
  await until(() => started)
  await k.root.close()
  gate.resolve()
  assert.deepEqual(await using, [{ name: 'p', version: '1', state: 'disabled', reason: 'kernel closed' }])
  await k.settled()
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.state, p.reason, p.errors, p.lastError]),
    [['disabled', 'kernel closed', 0, undefined]],
  )
  assert.deepEqual(errors, [])
})

test('SM-closed-stays-closed (§3.6 close, §8.1): after root.close() every plugin is disabled because the kernel closed, and an operation the closed kernel still takes (disable, remove) does not change that', async () => {
  const { k, errors } = mk()
  await k.use([
    host.plugin({ name: 'a', version: '1' }),
    host.plugin({ name: 'b', version: '1' }),
    host.plugin({ name: 'c', version: '1' }),
  ])
  await k.disable('c')
  await k.root.close()
  const closed = [
    ['a', 'disabled', 'kernel closed'],
    ['b', 'disabled', 'kernel closed'],
    ['c', 'disabled', 'kernel closed'],
  ]
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.name, p.state, p.reason]),
    closed,
  )
  await k.disable('a')
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.name, p.state, p.reason]),
    closed,
  )
  await k.remove('c')
  assert.deepEqual(
    k.explain().plugins.map((p) => [p.name, p.state, p.reason]),
    closed.slice(0, 2),
  )
  await assert.rejects(k.enable('a'), { code: 'SCOPE_CLOSED' })
  await k.settled()
  assert.deepEqual(errors, [])
})

test("UB-gap Runtime.swap (§8.4 G10: a scope closed during staging is skipped): a room closed while an upgrade stages in another room never runs the new version's handler", async () => {
  const { k } = mk()
  const gate = deferred()
  let waiting = false
  const built: string[] = []
  const p = (v: string, slow: boolean) =>
    host.plugin({
      name: 'p',
      version: v,
      async room(r) {
        built.push(`${r.id}@${v}`)
        if (slow && r.id === 'r1') {
          waiting = true
          await gate.promise
        }
      },
    })
  await k.use(p('1', false))
  await k.root.open(room, { id: 'r1' }, 'r1')
  const r2 = await k.root.open(room, { id: 'r2' }, 'r2')
  const upgrading = k.use(p('2', true))
  await until(() => waiting)
  await r2.close()
  gate.resolve()
  await upgrading
  await k.settled()
  assert.deepEqual(built, ['r1@1', 'r2@1', 'r1@2'])
})

test('UB-branch Runtime.close (§3.6 close): a scope closed again while it closes, and once more afterwards, has its fragments disposed once', async () => {
  const { k } = mk()
  const disposed: string[] = []
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: (r) => ({
        dispose: (why) => {
          disposed.push(`${r.id}:${why}`)
        },
      }),
    }),
  )
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  await Promise.all([r1.close(), r1.close()])
  await r1.close()
  await k.settled()
  assert.deepEqual(disposed, ['r1:close'])
})

test('U6-open-skips-closing-scope (§3.6 close, §8.2): when a scope closes while one plugin builds its fragment there, the next plugin of the same open() builds none', async () => {
  const { k, errors } = mk()
  const started = deferred()
  const gate = deferred()
  const log: string[] = []
  await k.use([
    host.plugin({
      name: 'a',
      version: '1',
      msg: async () => {
        started.resolve()
        await gate.promise
        return { dispose: (why) => void log.push(`a ${why}`) }
      },
    }),
    host.plugin({
      name: 'b',
      version: '1',
      msg: () => {
        log.push('b built')
        return { dispose: (why) => void log.push(`b ${why}`) }
      },
    }),
  ])
  const r = await k.root.open(room, { id: 'r' }, 'r')
  const opening = r.open(msg, { id: 'm' }, 'm').then(
    () => 'opened',
    (e: unknown) => (e instanceof KernelError ? e.code : e),
  )
  await started.promise
  await r.close()
  gate.resolve()
  assert.equal(await opening, 'SCOPE_CLOSED')
  await k.settled()
  assert.deepEqual(log, ['a close'])
  assert.deepEqual(errors, [])
})

test('U6-open-skips-ended-generation (§8.2): when a plugin is disabled while another builds its fragment in an opening scope, the disabled one builds none there', async () => {
  const { k, errors } = mk()
  const started = deferred()
  const gate = deferred()
  const log: string[] = []
  await k.use([
    host.plugin({
      name: 'a',
      version: '1',
      room: async () => {
        started.resolve()
        await gate.promise
        return { dispose: () => undefined }
      },
    }),
    host.plugin({
      name: 'b',
      version: '1',
      room: () => {
        log.push('b built')
        return { dispose: (why) => void log.push(`b ${why}`) }
      },
    }),
  ])
  const opening = k.root.open(room, { id: 'r' }, 'r')
  await started.promise
  await k.disable('b')
  gate.resolve()
  await opening
  await k.settled()
  assert.deepEqual(log, [])
  assert.deepEqual(
    k.explain().scopes.children.map((c) => [c.path, c.fragments]),
    [['root/room:r', ['a']]],
  )
  assert.deepEqual(errors, [])
})

test('F-failed-generation-keeps-building (§8.3 check): once a staging version fails in a scope opened during its upgrade, a scope opened after that does not run its handler again', async () => {
  const { k } = mk()
  const started = deferred()
  const gate = deferred()
  const ran: string[] = []
  const p = (v: string) =>
    host.plugin({
      name: 'p',
      version: v,
      room: async (r) => {
        if (v === '1') return
        ran.push(r.id)
        if (r.id === 'bad') throw new Error('bad room')
        if (r.id === 'slow') {
          started.resolve()
          await gate.promise
        }
      },
    })
  await k.use(p('1'))
  await k.root.open(room, { id: 'slow' }, 'slow')
  const upgrading = k.use(p('2')).then(
    () => 'upgraded',
    (e: unknown) => (e instanceof KernelError ? e.code : e),
  )
  await started.promise // the swap builds version 2 in the slow room
  await k.root.open(room, { id: 'bad' }, 'bad') // version 2 fails here: the upgrade is lost
  await k.root.open(room, { id: 'later' }, 'later')
  gate.resolve()
  assert.equal(await upgrading, 'UPGRADE_FAILED')
  assert.deepEqual(ran, ['slow', 'bad'])
})

test('U6-sibling-order (§10 explain, §18.13): siblings are listed in the order their open() began, also when the first finishes last', async () => {
  const { k, errors } = mk()
  const gate = deferred()
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: async (r) => {
        if (r.id === 'a') await gate.promise
        return { dispose: () => undefined }
      },
    }),
  )
  const a = k.root.open(room, { id: 'a' }, 'a')
  await k.root.open(room, { id: 'b' }, 'b')
  assert.deepEqual(
    k.explain().scopes.children.map((c) => c.name),
    ['room:b'],
  ) // a is still opening: not shown
  gate.resolve()
  await a
  assert.deepEqual(
    k.explain().scopes.children.map((c) => c.name),
    ['room:a', 'room:b'],
  )
  assert.deepEqual(errors, [])
})
