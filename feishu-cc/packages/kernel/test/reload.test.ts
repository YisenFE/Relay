import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hook, KernelError, provide, service } from '@excitedjs/dreamux-kernel'
import { chat, createChat, handle, openSession, say } from './hosts/chat/host.ts'
import { card } from './hosts/chat/plugins/card.ts'
import { render } from './hosts/chat/plugins/card-api.ts'
import { greeter } from './hosts/chat/plugins/greeter.ts'
import { linkButton } from './hosts/chat/plugins/link-button.ts'
import { memoryKv } from './hosts/chat/plugins/memory-kv.ts'
import { notes } from './hosts/chat/plugins/notes.ts'

const quiet = (o: { drainTimeoutMs?: number; disposeTimeoutMs?: number } = {}) => {
  const errors: KernelError[] = []
  return {
    errors,
    onError: (e: KernelError) => void errors.push(e),
    drainTimeoutMs: o.drainTimeoutMs ?? 1000,
    disposeTimeoutMs: o.disposeTimeoutMs ?? 1000,
  }
}
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}
async function until(check: () => boolean, ms = 1000) {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('condition not reached')
    await new Promise((r) => setImmediate(r))
  }
}

test('H1 disable removes taps/services/published hooks/resources in every live scope; dependents get an explicit state; re-enable restores', async () => {
  const log: string[] = []
  const event = hook.notify<[text: string]>('hub/event')
  const store = service<{ read(): string }>('hub/store', { read: true })
  const hub = chat.plugin({
    name: 'hub',
    version: '1.0.0',
    publishes: [event],
    provides: [store],
    setup() {
      log.push('hub setup root')
      const timer = setInterval(() => {}, 60_000) // a live resource owned by the root fragment
      return {
        provides: [provide(store, { read: () => 'stored' })],
        dispose: (r) => {
          clearInterval(timer)
          log.push(`hub dispose root ${r}`)
        },
      }
    },
    room(r) {
      log.push(`hub setup ${r.id}`)
      return {
        inbound: async (msg, ctx) => {
          await ctx.call(event, msg.text)
        },
        dispose: (why) => void log.push(`hub dispose ${r.id} ${why}`),
      }
    },
    session(s) {
      return {
        tools: () => ({ name: `hub:${s.user}`, description: '' }),
        dispose: (why) => void log.push(`hub dispose ${s.user} ${why}`),
      }
    },
  })
  let listenerSetups = 0
  const heard: string[] = []
  const listener = chat.plugin({
    name: 'listener',
    version: '1.0.0',
    setup() {
      listenerSetups++
    },
    taps: (tap) => [tap(event, (text) => void heard.push(text))],
  })
  const user = chat.plugin({
    name: 'user',
    version: '1.0.0',
    deps: [store],
    command: { read: (_a, _m, ctx) => ctx.use(store).read() },
  })

  const k = createChat(quiet())
  await k.use([hub, listener, user])
  const a = await openSession(k, 'r1', 'alice')
  const b = await openSession(k, 'r2', 'bob')
  await handle(a.session, say('alice', 'ping'))
  assert.deepEqual(heard, ['ping'])
  assert.equal(await handle(b.session, say('bob', '/read')), 'stored')
  const hubTaps = () =>
    k
      .explain()
      .taps.filter((t) => t.plugin === 'hub')
      .map((t) => t.scope)
  assert.deepEqual(hubTaps(), [
    'root/room:r1',
    'root/room:r2',
    'root/room:r1/session:alice',
    'root/room:r2/session:bob',
  ])

  log.length = 0
  await k.disable('hub')
  assert.deepEqual(hubTaps(), []) // gone at commit
  await k.settled() // resources are released by background retirement
  assert.deepEqual(log, [
    'hub dispose alice disable',
    'hub dispose bob disable',
    'hub dispose r1 disable',
    'hub dispose r2 disable',
    'hub dispose root disable',
  ])
  assert.deepEqual(hubTaps(), [])
  const ex = k.explain()
  const st = (n: string) => ex.plugins.find((p) => p.name === n)!
  assert.deepEqual([st('hub').state, st('listener').state, st('user').state], ['disabled', 'degraded', 'degraded'])
  assert.equal(st('listener').reason, 'taps hub/event, but its publisher hub is disabled')
  assert.equal(st('user').reason, 'provider hub of service hub/store is disabled')
  assert.equal(ex.hooks.find((h) => h.id === 'hub/event')!.ownerState, 'disabled')
  assert.deepEqual(
    ex.services.find((s) => s.token === 'hub/store'),
    { token: 'hub/store', provider: 'hub', providerState: 'disabled', consumers: ['user'], boundAt: [] },
  )
  assert.deepEqual(
    (await a.session.call(chat.tools)).map((t) => t.name),
    [],
  )
  // A dependent's call into the missing service fails loudly, attributed to the dependent.
  await assert.rejects(handle(b.session, say('bob', '/read')), (e: KernelError) => {
    assert.equal(e.plugin, 'user')
    assert.equal((e.cause as KernelError).code, 'INACTIVE')
    assert.match((e.cause as KernelError).message, /service hub\/store unavailable to user: provider hub is disabled/)
    return true
  })

  log.length = 0
  await k.enable('hub')
  assert.deepEqual(log, ['hub setup root', 'hub setup r1', 'hub setup r2']) // rebuilt in every live scope
  assert.deepEqual(hubTaps(), [
    'root/room:r1',
    'root/room:r2',
    'root/room:r1/session:alice',
    'root/room:r2/session:bob',
  ])
  assert.deepEqual(
    k.explain().plugins.map((p) => p.state),
    ['active', 'active', 'active'],
  )
  await handle(a.session, say('alice', 'again'))
  assert.deepEqual(heard, ['ping', '/read', 'again']) // nothing was heard while hub was disabled
  assert.equal(await handle(b.session, say('bob', '/read')), 'stored')
  assert.equal(listenerSetups, 1) // dependents were never restarted
  await k.root.close()
  await k.settled()
})

test('H2 upgrade while a tap is in flight: in-flight finishes on old code, later calls use new code, no call sees a mixed tap set', async () => {
  const log: string[] = []
  const gate = deferred()
  const slow = (v: string, wait?: Promise<void>) =>
    chat.plugin({
      name: 'slow',
      version: v,
      reply: async (text) => {
        if (wait) await wait
        return `${text} slow@${v}`
      },
    })
  const suffix = (v: string) =>
    chat.plugin({
      name: 'suffix',
      version: v,
      setup: () => ({ dispose: (r) => void log.push(`dispose suffix@${v} ${r}`) }),
      reply: {
        order: 'post',
        handler: (text) => {
          log.push(`suffix@${v} handled ${text}`)
          return `${text} suffix@${v}`
        },
      },
    })
  const k = createChat(quiet())
  await k.use([slow('1', gate.promise), suffix('1')])
  const { session } = await openSession(k, 'r', 'ann')

  const first = handle(session, say('ann', 'A'))
  await until(() => k.explain().inflight.some((c) => c.hook === 'reply'))
  assert.deepEqual(k.explain().inflight.find((c) => c.hook === 'reply')!.plugins, ['slow', 'suffix'])

  await k.use([slow('2'), suffix('2')]) // one batch: both swap in the same synchronous commit; resolves at commit
  assert.deepEqual(
    k.explain().retiring.map((r) => `${r.plugin}@${r.version}:${r.heldBy}`),
    ['slow@1:1', 'suffix@1:1'],
  )
  assert.equal(await handle(session, say('ann', 'B')), 'echo: B slow@2 suffix@2')
  assert.deepEqual(log, ['suffix@2 handled echo: B slow@2']) // old fragments are not disposed while a call still holds them

  gate.resolve()
  assert.equal(await first, 'echo: A slow@1 suffix@1') // entirely old: v1 of both, although both were swapped mid-call
  await k.settled()
  assert.deepEqual(k.explain().retiring, [])
  assert.deepEqual(log.slice(1), ['suffix@1 handled echo: A slow@1', 'dispose suffix@1 upgrade'])
})

test('H2b a call that outlives the drain timeout is aborted (documented policy), then the old version is disposed', async () => {
  const log: string[] = []
  const q = quiet({ drainTimeoutMs: 30 })
  const stuck = (v: string) =>
    chat.plugin({
      name: 'stuck',
      version: v,
      setup: () => ({ dispose: (r) => void log.push(`dispose ${v} ${r}`) }),
      reply: (text, _msg, ctx) =>
        new Promise<string>((resolve) => {
          if (v === '2') {
            resolve(`${text} v2`)
            return
          }
          ctx.signal.addEventListener('abort', () => log.push(`v1 saw abort: ${(ctx.signal.reason as Error).message}`))
        }),
    })
  const k = createChat(q)
  await k.use(stuck('1'))
  const { session } = await openSession(k, 'r', 'ann')
  const hung = handle(session, say('ann', 'x'))
  await until(() => k.explain().inflight.length > 0)
  await k.use(stuck('2'))
  assert.equal(await handle(session, say('ann', 'y')), 'echo: y v2') // new calls run while the old one drains
  await assert.rejects(hung, (e: KernelError) => {
    assert.equal(e.code, 'ABORTED')
    assert.equal(e.plugin, 'stuck')
    assert.match(e.message, /reply aborted after 30ms drain: retiring stuck \(upgrade\)/)
    return true
  })
  await k.settled()
  assert.deepEqual(log, ['v1 saw abort: reply aborted after 30ms drain: retiring stuck (upgrade)', 'dispose 1 upgrade'])
})

test('H3 reloading the owner of a published hook keeps other plugins taps without re-running their setup, order unchanged', async () => {
  let linkSetups = 0
  const k = createChat(quiet())
  const extra = chat.plugin({
    name: 'badge',
    version: '1.0.0',
    taps: (tap) => [tap(render, { order: 'pre', handler: (c) => ({ ...c, body: `[new] ${c.body}` }) })],
  })
  await k.use([card(), linkButton({ onSetup: () => linkSetups++ }), extra])
  const { session } = await openSession(k, 'r', 'ann')
  const tapsOnRender = () => k.explain().taps.filter((t) => t.hook === 'card/render')
  const before = tapsOnRender()
  assert.deepEqual(
    before.map((t) => `${t.plugin}:${t.order}`),
    ['badge:pre', 'link-button:normal'],
  )
  assert.deepEqual(JSON.parse(await handle(session, say('ann', '/card hi'))).title, 'hi')

  await k.use(card({ version: '2.0.0', upper: true }))
  assert.equal(linkSetups, 1)
  assert.deepEqual(tapsOnRender(), before)
  assert.deepEqual(JSON.parse(await handle(session, say('ann', '/card hi'))), {
    title: 'HI',
    body: '[new] for ann',
    buttons: [{ label: 'Open', url: 'https://example.test/HI' }],
  })
})

test('H4 reloading a service provider: consumers are not restarted, in-flight calls complete on the old impl, later calls reach the new one', async () => {
  let notesSetups = 0
  const gate = deferred()
  const k = createChat(quiet())
  await k.use([memoryKv({ label: 'v1:', gate: gate.promise }), notes({ onSetup: () => notesSetups++ })])
  const { session } = await openSession(k, 'r', 'ann')
  const saved = handle(session, say('ann', '/note milk'))
  assert.equal(await saved, 'noted')
  const inflight = handle(session, say('ann', '/recall')) // blocks inside kv v1's get()
  await until(() => k.explain().inflight.some((c) => c.plugins.includes('memory-kv')))

  await k.use(memoryKv({ version: '2.0.0', label: 'v2:' }))
  assert.equal(await handle(session, say('ann', '/recall')), 'v2:milk') // new impl, data handed off
  assert.deepEqual(k.explain().retiring, [
    { plugin: 'memory-kv', version: '1.0.0', scope: 'root', reason: 'upgrade', heldBy: 1 },
  ]) // held by the in-flight read
  gate.resolve()
  assert.equal(await inflight, 'v1:milk')
  await k.settled()
  assert.equal(notesSetups, 1)
  assert.equal(k.explain().plugins.find((p) => p.name === 'notes')!.state, 'active')
})

test('H5 a plugin owning a live resource: state handoff old -> new through ctx.resource; dispose/close bounded by a timeout', async () => {
  class FakeConnection {
    readonly id: number
    open = true
    private readonly handle: ReturnType<typeof setInterval>
    constructor(id: number) {
      this.id = id
      this.handle = setInterval(() => {}, 60_000)
    }
    close() {
      clearInterval(this.handle)
      this.open = false
    }
  }
  const conn = service<{ describe(): string }>('conn', { describe: true })
  const all: FakeConnection[] = []
  const connPlugin = (v: string) =>
    chat.plugin({
      name: 'conn',
      version: v,
      provides: [conn],
      setup(ctx) {
        // Adopt the previous version's live connection; the kernel then does not close it on upgrade.
        const c = ctx.resource(
          'connection',
          (previous: FakeConnection | undefined) =>
            previous ?? defined(all[all.push(new FakeConnection(all.length + 1)) - 1]),
          (c) => {
            c.close()
          },
        )
        return { provides: [provide(conn, { describe: () => `conn#${c.id} ${c.open ? 'open' : 'CLOSED'} via v${v}` })] }
      },
    })
  const peek = chat.plugin({
    name: 'peek',
    version: '1',
    deps: [conn],
    command: { conn: (_a, _m, ctx) => ctx.use(conn).describe() },
  })
  const q = quiet({ disposeTimeoutMs: 30 })
  const k = createChat(q)
  await k.use([connPlugin('1'), peek])
  const { session } = await openSession(k, 'r', 'ann')
  assert.equal(await handle(session, say('ann', '/conn')), 'conn#1 open via v1')
  await k.use(connPlugin('2'))
  await k.settled() // v1 retired and disposed: it must not have closed the connection v2 adopted
  assert.equal(await handle(session, say('ann', '/conn')), 'conn#1 open via v2')
  assert.deepEqual(k.explain().scopes.resources, ['conn:connection'])
  await k.disable('conn')
  await k.settled()
  assert.deepEqual(
    all.map((c) => c.open),
    [false],
  ) // v2 owned it, so v2's disposal closed it
  assert.equal(all.length, 1)

  // A dispose that never settles does not hang the kernel: it is abandoned after the timeout and reported.
  const hung = chat.plugin({
    name: 'hung',
    version: '1',
    setup: () => ({ dispose: () => new Promise<void>(() => {}) }),
  })
  await k.use(hung)
  const t0 = Date.now()
  await k.disable('hung')
  await k.settled()
  assert.ok(Date.now() - t0 < 500)
  const err = q.errors.find((e) => e.plugin === 'hung')!
  assert.equal(err.code, 'TIMEOUT')
  assert.equal(err.phase, 'dispose')
  assert.match(err.message, /dispose\(disable\) of hung @ root did not settle within 30ms; abandoned/)
})

test('H6 a new version whose setup throws is rolled back: old version stays active; error names plugin and phase', async () => {
  const log: string[] = []
  const flaky = (v: string, failIn?: string) =>
    chat.plugin({
      name: 'flaky',
      version: v,
      setup: () => ({ dispose: (r) => void log.push(`dispose root@${v} ${r}`) }),
      room(r) {
        if (r.id === failIn) throw new Error(`v${v} cannot start in ${r.id}`)
        return { command: { ver: () => `flaky@${v}` }, dispose: (why) => void log.push(`dispose ${r.id}@${v} ${why}`) }
      },
    })
  const q = quiet()
  const k = createChat(q)
  await k.use(flaky('1'))
  const a = await openSession(k, 'r1', 'ann')
  const b = await openSession(k, 'r2', 'bob')
  await assert.rejects(k.use(flaky('2', 'r2')), (e: KernelError) => {
    assert.equal(e.code, 'UPGRADE_FAILED')
    assert.equal(e.plugin, 'flaky')
    assert.equal(e.phase, 'upgrade')
    assert.deepEqual({ ...e.culprit }, { plugin: 'flaky', hook: undefined, scope: 'root/room:r2', phase: 'setup' })
    assert.match(
      e.message,
      /upgrade of flaky@1→2 rolled back; old version\(s\) still active: flaky failed in setup @ root\/room:r2: v2 cannot start in r2/,
    )
    return true
  })
  // Everything v2 had already built was disposed as 'rollback'; nothing of v1 was touched.
  assert.deepEqual(log, ['dispose r1@2 rollback', 'dispose root@2 rollback'])
  const p = defined(k.explain().plugins[0])
  assert.deepEqual([p.version, p.state], ['1', 'active'])
  assert.match(p.lastError!, /rolled back/)
  assert.equal(await handle(a.session, say('ann', '/ver')), 'flaky@1')
  assert.equal(await handle(b.session, say('bob', '/ver')), 'flaky@1')
  assert.equal(defined(q.errors[0]).code, 'UPGRADE_FAILED')
})

test('H8 reconfigure at runtime has exactly the upgrade semantics (swap, resource handoff, rollback)', async () => {
  const log: string[] = []
  const k = createChat(quiet())
  await k.use(greeter({ greeting: 'hi' }, log))
  const { session } = await openSession(k, 'r1', 'ann')
  assert.equal(await handle(session, say('ann', '/hello')), 'hi, ann (#1 in r1)')

  await k.use(greeter({ greeting: 'yo' }, log)) // same name, new config: an upgrade
  assert.equal(await handle(session, say('ann', '/hello')), 'yo, ann (#2 in r1)') // per-room count handed off
  await k.settled()
  assert.deepEqual(
    log.filter((l) => l.startsWith('dispose')).map((l) => l.replace(/ after \d+$/, '')),
    ['dispose r1 upgrade'],
  )

  await assert.rejects(k.use(greeter({ greeting: '' }, log)), { code: 'UPGRADE_FAILED', phase: 'upgrade' })
  assert.equal(await handle(session, say('ann', '/hello')), 'yo, ann (#3 in r1)')
})
