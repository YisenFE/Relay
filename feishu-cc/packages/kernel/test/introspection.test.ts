import { defined } from './defined.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KernelError, service } from '@excitedjs/dreamux-kernel'
import { chat, createChat, handle, openSession, say } from './hosts/chat/host.ts'
import { card } from './hosts/chat/plugins/card.ts'
import { greeter } from './hosts/chat/plugins/greeter.ts'
import { linkButton } from './hosts/chat/plugins/link-button.ts'
import { memoryKv } from './hosts/chat/plugins/memory-kv.ts'
import { notes } from './hosts/chat/plugins/notes.ts'
import { deferred, host, mk, msg, provide, room, service as svc, until } from './fixture.ts'

test('I1 explain() is JSON and covers plugins, hooks, taps, services, scope tree, in-flight calls', async () => {
  const errors: KernelError[] = []
  const k = createChat({ onError: (e) => void errors.push(e) })
  let release!: () => void
  const gate = new Promise<void>((r) => (release = r))
  const waiter = chat.plugin({
    name: 'waiter',
    version: '1.0.0',
    command: {
      wait: async () => {
        await gate
        return 'done'
      },
    },
  })
  const orphan = chat.plugin({
    name: 'orphan',
    version: '0.1.0',
    deps: [service<{ ping(): void }>('nobody-provides-this', { ping: true })],
  })
  const broken = chat.plugin({
    name: 'broken',
    version: '1.0.0',
    setup() {
      throw new Error('bad config')
    },
  })
  await k.use([memoryKv(), notes(), card(), linkButton(), greeter({ greeting: 'hi' }), waiter, orphan])
  await assert.rejects(k.use(broken), { code: 'ACTIVATION_FAILED' })
  await assert.rejects(k.use({ name: 'typo', version: '1.0.0', comand: {} } as never), { code: 'INVALID' })
  const { session } = await openSession(k, 'r1', 'ann')
  const pending = handle(session, say('ann', '/wait'))
  await new Promise((r) => setImmediate(r))

  const ex = k.explain()
  assert.deepEqual(JSON.parse(JSON.stringify(ex)), ex) // plain JSON, nothing lost

  const byName = Object.fromEntries(ex.plugins.map((p) => [p.name, p]))
  assert.deepEqual(
    ex.plugins.map((p) => p.name),
    ['broken', 'card', 'greeter', 'link-button', 'memory-kv', 'notes', 'orphan', 'waiter'],
  )
  assert.deepEqual(Object.fromEntries(ex.plugins.map((p) => [p.name, [p.state, p.reason ?? '']])), {
    broken: [
      'failed',
      'activation of broken@1.0.0 failed and was rolled back: broken failed in setup @ root: bad config',
    ],
    card: ['active', ''],
    greeter: ['active', ''],
    'link-button': ['active', ''],
    'memory-kv': ['active', ''],
    notes: ['active', ''],
    orphan: ['inactive', 'missing provider for service nobody-provides-this'],
    waiter: ['active', ''],
  })
  assert.deepEqual(defined(byName['notes']).deps, ['service:kv'])
  assert.deepEqual(defined(byName['card']).publishes, ['card/render'])
  assert.deepEqual(defined(byName['memory-kv']).provides, ['kv'])
  assert.equal(defined(byName['broken']).errors, 1)
  assert.equal(defined(byName['waiter']).inflight, 1)

  assert.deepEqual(
    ex.hooks.map((h) => `${h.id}:${h.kind}:${h.owner}`),
    [
      'inbound:notify:#host',
      'command:first:#host',
      'tools:collect:#host',
      'reply:waterfall:#host',
      'card/render:waterfall:card',
    ],
  )
  assert.deepEqual(ex.hooks.find((h) => h.id === 'command')!.keys, ['card', 'hello', 'note', 'recall', 'wait']) // call order: rank, then scope depth

  assert.ok(
    ex.taps.some(
      (t) => t.hook === 'card/render' && t.plugin === 'link-button' && t.order === 'normal' && t.scope === 'root',
    ),
  )
  assert.ok(ex.taps.some((t) => t.hook === 'inbound' && t.plugin === 'greeter' && t.scope === 'root/room:r1'))

  assert.deepEqual(ex.services, [
    { token: 'kv', provider: 'memory-kv', providerState: 'active', consumers: ['notes'], boundAt: ['root'] },
    { token: 'nobody-provides-this', consumers: ['orphan'], boundAt: [] },
  ])

  assert.equal(ex.scopes.path, 'root')
  assert.deepEqual(ex.scopes.fragments, ['card', 'link-button', 'memory-kv', 'notes', 'waiter'])
  assert.deepEqual(ex.scopes.resources, ['memory-kv:data']) // resources are listed per scope, owner:key
  const room = defined(ex.scopes.children[0])
  assert.deepEqual([room.path, room.fragments, room.resources], ['root/room:r1', ['greeter'], ['greeter:seen']])
  const sess = defined(room.children[0])
  assert.equal(sess.path, 'root/room:r1/session:ann')
  assert.equal(defined(sess.children[0]).kind, 'message') // the in-flight message scope

  const call = ex.inflight.find((c) => c.hook === 'command')!
  assert.deepEqual([call.scope.startsWith('root/room:r1/session:ann/message:'), call.plugins], [true, ['waiter']])
  assert.deepEqual(
    ex.rejected.map((r) => r.name),
    ['typo'],
  )
  assert.match(defined(ex.rejected[0]).reason, /unknown key 'comand'/)

  release()
  assert.equal(await pending, 'done')
  assert.deepEqual(k.explain().inflight, [])
})

// ---------------------------------------------------------------- explain() details the host reads (§10)
// The host's status command and its circuit breaker read explain(); these pin what the UB review found unpinned.

test('UB-gap Runtime.explain §10 services[].boundAt: the scopes where the provider binds the service, not every scope where it has a fragment', async () => {
  const { k } = mk()
  const kv = svc<{ get(): string }>('kv', { get: true })
  await k.use(
    host.plugin({
      name: 'store',
      version: '1',
      provides: [provide(kv, { get: () => 'v' })],
      room: () => ({ run: (s: string) => s }),
    }),
  )
  await k.root.open(room, { id: 'r1' }, 'r1')
  assert.deepEqual(k.explain().services, [
    { token: 'kv', provider: 'store', providerState: 'active', consumers: [], boundAt: ['root'] },
  ])
})

test('UB-gap Runtime.explain §10 scopes[].fragments: listed in rank order, whatever order they were built in', async () => {
  const { k } = mk()
  const p = (name: string, v: string, after: string[] = []) =>
    host.plugin({ name, version: v, after, note: () => undefined })
  await k.use([p('a', '1'), p('b', '1', ['a'])])
  await k.use(p('a', '2')) // a's new fragment is built after b's
  assert.deepEqual(k.explain().scopes.fragments, ['a', 'b'])
})

test('UB-gap Runtime.explain §10 inflight[].ms: how long the call has been running', async () => {
  const { k } = mk()
  const gate = deferred()
  await k.use(
    host.plugin({
      name: 'slow',
      version: '1',
      note: async () => {
        await gate.promise
      },
    }),
  )
  const t0 = Date.now()
  const call = k.root.call(host.note, 'x')
  await until(() => k.explain().inflight.length > 0)
  await new Promise((r) => setTimeout(r, 20))
  const { ms } = defined(k.explain().inflight[0])
  const bound = Date.now() - t0
  gate.resolve()
  await call
  assert.ok(ms >= 15 && ms <= bound, `ms ${String(ms)}, elapsed ${String(bound)}`)
})

test('UB-gap Runtime.explain §10 taps: sorted by hook, then group (pre, normal, post), then plugin rank', async () => {
  const { k } = mk()
  // a ranks first; its normal tap is collected before b's pre tap, and b's post tap before c's normal one.
  await k.use([
    host.plugin({ name: 'a', version: '1', note: () => undefined, run: (s: string) => s }),
    host.plugin({
      name: 'b',
      version: '1',
      after: ['a'],
      note: { order: 'pre', handler: () => undefined },
      run: { order: 'post', handler: (s: string) => s },
    }),
    host.plugin({ name: 'c', version: '1', after: ['b'], run: (s: string) => s }),
  ])
  assert.deepEqual(
    k.explain().taps.map((t) => `${t.hook}:${t.plugin}:${t.order}`),
    ['note:b:pre', 'note:a:normal', 'run:a:normal', 'run:c:normal', 'run:b:post'],
  )
})

test('UB-gap Runtime.explain §10 taps: within a group, plugin rank comes before scope depth, and scope depth (outer first) before tree order', async () => {
  const { k } = mk()
  await k.use([
    host.plugin({ name: 'a', version: '1', room: () => ({ note: () => undefined }) }),
    host.plugin({
      name: 'b',
      version: '1',
      after: ['a'],
      note: () => undefined,
      room: () => ({ note: () => undefined }),
      msg: () => ({ note: () => undefined }),
    }),
  ])
  const r1 = await k.root.open(room, { id: 'r1' }, 'r1')
  await r1.open(msg, { id: 'm1' }, 'm1')
  await k.root.open(room, { id: 'r2' }, 'r2')
  // Collected in tree order: b@root, a@r1, b@r1, b@m1, a@r2, b@r2.
  assert.deepEqual(
    k.explain().taps.map((t) => `${t.plugin}@${t.scope}`),
    ['a@root/room:r1', 'a@root/room:r2', 'b@root', 'b@root/room:r1', 'b@root/room:r2', 'b@root/room:r1/msg:m1'],
  )
})

test('UB-gap Runtime.explain §10 scopes[].fragments: a fragment that only binds a service, only holds a resource, or only has dispose() is shown', async () => {
  const { k } = mk()
  const kv = svc<{ get(): string }>('kv', { get: true })
  await k.use([
    host.plugin({
      name: 'binds',
      version: '1',
      provides: [kv],
      setup: () => ({ provides: [provide(kv, { get: () => 'v' })] }),
    }),
    host.plugin({
      name: 'holds',
      version: '1',
      setup: (ctx) => {
        ctx.resource('conn', () => 1)
      },
    }),
    host.plugin({ name: 'cleans', version: '1', setup: () => ({ dispose: () => undefined }) }),
    host.plugin({ name: 'empty', version: '1', setup: () => undefined }),
  ])
  assert.deepEqual(k.explain().scopes.fragments, ['binds', 'cleans', 'holds'])
})

test('§10 taps and hooks[].keys: where hook, group, plugin rank and scope depth tie, taps are listed in scope tree order, and within one fragment in declaration order', async () => {
  const { k } = mk()
  const commands = (...keys: string[]) => Object.fromEntries(keys.map((key) => [key, () => key]))
  await k.use(
    host.plugin({
      name: 'p',
      version: '1',
      room: (r) => ({ cmd: r.id === 'r1' ? commands('x', 'y') : commands('z') }),
    }),
  )
  await k.root.open(room, { id: 'r1' }, 'r1')
  await k.root.open(room, { id: 'r2' }, 'r2')
  const { taps, hooks } = k.explain()
  assert.deepEqual(
    taps.map((t) => [t.key, t.scope]),
    [
      ['x', 'root/room:r1'],
      ['y', 'root/room:r1'],
      ['z', 'root/room:r2'],
    ],
  )
  assert.deepEqual(hooks.find((h) => h.id === 'cmd')?.keys, ['x', 'y', 'z'])
})
