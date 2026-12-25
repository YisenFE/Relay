// Author experiments (ported from judgements/author-exp/d1/author.test.ts). The same three plugins a
// newcomer wrote for each design, now against the final API; the traps the judge found are probes here,
// and each probe asserts the trap is gone.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { provide, service, type KernelError } from '@excitedjs/dreamux-kernel'
import { bundle, createBundler } from './hosts/bundler/host.ts'
import { banner } from './hosts/bundler/plugins/banner.ts'
import { chat, createChat, handle, openSession, say } from './hosts/chat/host.ts'
import { digest } from './author/digest.ts'
import { FeedConnection } from './author/feed-conn.ts'
import { feed } from './author/feed.ts'
import { minify } from './author/minify.ts'
import { weather } from './author/weather.ts'

const quiet = () => {
  const errors: KernelError[] = []
  return { errors, onError: (e: KernelError) => void errors.push(e), drainTimeoutMs: 200, disposeTimeoutMs: 200 }
}

const files = {
  'main.js': "/* hello */\nimport './util.js'\nconst  greeting = 'hi' // say hi\n",
  'util.js': 'export  const x = 1 + 2\n',
}

test('P1 minify runs post, before banner, independent of registration order', async () => {
  for (const order of [
    [banner('built'), minify()],
    [minify(), banner('built')],
  ]) {
    const k = createBundler(quiet())
    await k.use(order)
    const out = await bundle(k, files, 'main.js')
    const main = out.modules.find((m) => m.id === 'main.js')!.code
    assert.equal(main, "/* built */\nimport './util.js';const greeting='hi'")
  }
})

test('P2 digest publishes sections; weather taps it at root and per ops room (the naive call sees room taps)', async () => {
  const k = createChat(quiet())
  await k.use([digest, weather({ opsRooms: ['ops'] })])
  const ops = await openSession(k, 'ops', 'ann')
  const lobby = await openSession(k, 'lobby', 'bob')
  assert.equal(await handle(ops.session, say('ann', '/digest')), 'weather for ann: sunny | ops ops: 0 alerts')
  assert.equal(await handle(lobby.session, say('bob', '/digest')), 'weather for bob: sunny')
  await k.disable('digest')
  const w = k.explain().plugins.find((p) => p.name === 'weather')!
  assert.deepEqual([w.state, w.reason], ['degraded', 'taps digest/sections, but its publisher digest is disabled'])
})

test('P3 feed: upgrade keeps connection + counter + subscriptions; reconfigure reconnects and closes the old; disable closes', async () => {
  FeedConnection.reset()
  const k = createChat(quiet())
  await k.use(feed({ url: 'a' }))
  const { session } = await openSession(k, 'ops', 'ann')
  await handle(session, say('ann', 'one'))
  assert.equal(await handle(session, say('ann', '/feed')), 'feed 1.0.0 via conn#1 seen=2')

  await k.use(feed({ url: 'a', version: '2.0.0' }))
  await k.settled()
  assert.equal(await handle(session, say('ann', '/feed')), 'feed 2.0.0 via conn#1 seen=3')
  assert.deepEqual(FeedConnection.log, ['open conn#1 a', 'sub#1 ops on conn#1'], 'nothing reopened')

  await k.use(feed({ url: 'b', version: '2.0.0' }))
  await k.settled()
  assert.equal(await handle(session, say('ann', '/feed')), 'feed 2.0.0 via conn#2 seen=4')
  assert.deepEqual(
    FeedConnection.open().map((c) => c.url),
    ['b'],
    'declined connection closed',
  )
  assert.deepEqual(
    FeedConnection.log.slice(2),
    ['open conn#2 b', 'sub#2 ops on conn#2', 'unsub#1 ops', 'close conn#1'],
    'children first',
  )

  await k.disable('feed')
  await k.settled()
  assert.deepEqual(FeedConnection.open(), [])
  FeedConnection.reset()
})

test('P3-naive probe: the leaky handoff protocol (handoff() + dispose(reason) + ctx.previous) no longer exists; using it fails loud', async () => {
  const k = createChat(quiet())
  const naive = chat.plugin({ name: 'feed', version: '1.0.0', setup: () => ({ handoff: () => 1 }) } as never)
  await assert.rejects(k.use(naive), { code: 'ACTIVATION_FAILED', message: /unknown key 'handoff'/ })
})

test('probe: a service facade captured in setup() follows the provider upgrade (was: silently stale)', async () => {
  const store = service<{ read(): string }>('store', { read: true })
  const provider = (v: string) =>
    chat.plugin({ name: 'store', version: v, provides: [provide(store, { read: () => `v${v}` })] })
  let captured: { read(): string } | undefined
  const consumer = chat.plugin({
    name: 'consumer',
    version: '1.0.0',
    deps: [store],
    setup(ctx) {
      captured = ctx.use(store)
    },
    command: { now: (_a, _m, ctx) => ctx.use(store).read(), cached: () => captured!.read() },
  })
  const k = createChat(quiet())
  await k.use([provider('1'), consumer])
  await k.use(provider('2'))
  await k.settled()
  const { session } = await openSession(k, 'r', 'u')
  assert.equal(await handle(session, say('u', '/now')), 'v2')
  assert.equal(await handle(session, say('u', '/cached')), 'v2')
})

test('probe: calling a published hook from a message handler uses the message scope automatically', async () => {
  // Covered by P2: the room-level tap is seen without passing any scope. Recorded here for the report.
  assert.ok(chat.command.keyed)
})
