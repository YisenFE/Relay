import assert from 'node:assert/strict'
import { test } from 'node:test'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { chat, createChat, handle, openSession, say } from './hosts/chat/host.ts'
import { card } from './hosts/chat/plugins/card.ts'
import { greeter } from './hosts/chat/plugins/greeter.ts'
import { linkButton } from './hosts/chat/plugins/link-button.ts'
import { memoryKv } from './hosts/chat/plugins/memory-kv.ts'
import { notes } from './hosts/chat/plugins/notes.ts'
import { tools } from './hosts/chat/plugins/tools.ts'

const quiet = () => {
  const errors: KernelError[] = []
  return { errors, onError: (e: KernelError) => void errors.push(e) }
}

test('C1 room-scoped taps are disposed with the room; per-message hooks exist only for their message', async () => {
  const log: string[] = []
  const k = createChat(quiet())
  await k.use(greeter({ greeting: 'hi' }, log))
  const a = await openSession(k, 'r1', 'alice')
  const b = await openSession(k, 'r2', 'bob')

  assert.equal(await handle(a.session, say('alice', 'one')), 'echo: one')
  assert.equal(await handle(b.session, say('bob', 'two')), 'echo: two')
  assert.equal(await handle(a.session, say('alice', '/hello')), 'hi, alice (#2 in r1)')
  assert.deepEqual(log, ['r1:one', 'r2:two', 'r1:/hello']) // each room's tap saw only its own messages

  // Per-message hook: only messages ending in '!' get a reply tap, and it dies with the message scope.
  assert.equal(await handle(a.session, say('alice', 'wow!')), 'echo: wow! (excited)')
  assert.equal(await handle(a.session, say('alice', 'calm')), 'echo: calm')
  assert.equal(k.explain().taps.filter((t) => t.scope.includes('message:')).length, 0)

  const roomTaps = () =>
    k
      .explain()
      .taps.filter((t) => t.plugin === 'greeter')
      .map((t) => `${t.hook}${t.key ? '#' + t.key : ''}@${t.scope}`)
  assert.deepEqual(roomTaps(), [
    'command#hello@root/room:r1',
    'command#hello@root/room:r2',
    'inbound@root/room:r1',
    'inbound@root/room:r2',
  ])
  await a.room.close() // resolves once closed to new work; the fragment retires in the background
  await k.settled()
  assert.deepEqual(log.slice(-1), ['dispose r1 close after 4'])
  assert.deepEqual(roomTaps(), ['command#hello@root/room:r2', 'inbound@root/room:r2'])
  assert.equal(await handle(b.session, say('bob', '/hello')), 'hi, bob (#2 in r2)')
  await assert.rejects(handle(a.session, say('alice', 'late')), { code: 'SCOPE_CLOSED' })
})

test('C2 keyed first hook: command by name, first handler wins; explain and ctx.keys list the keys', async () => {
  const k = createChat(quiet())
  const core = chat.plugin({
    name: 'core-commands',
    version: '1.0.0',
    command: {
      help: (_args, _msg, ctx) =>
        `core help: ${ctx
          .keys(chat.command)
          .map((c) => '/' + c)
          .join(' ')}`,
      ping: () => 'pong',
    },
  })
  const fancy = chat.plugin({
    name: 'fancy-help',
    version: '1.0.0',
    command: { help: { order: 'pre', handler: () => 'fancy help' } },
  })
  const shy = chat.plugin({
    name: 'shy',
    version: '1.0.0',
    command: { ping: () => null, whoami: (_args, msg) => msg.user },
  })
  await k.use([shy, fancy, core])
  const { session } = await openSession(k, 'r', 'ann')
  assert.equal(await handle(session, say('ann', '/help')), 'fancy help') // 'pre' beats plugin rank
  assert.equal(await handle(session, say('ann', '/ping')), 'pong') // core-commands ranks before shy
  assert.equal(await handle(session, say('ann', '/whoami')), 'ann')
  assert.equal(await handle(session, say('ann', '/nope')), 'unknown command /nope')
  await k.disable('fancy-help')
  assert.equal(await handle(session, say('ann', '/help')), 'core help: /help /ping /whoami')
  const cmd = k.explain().hooks.find((h) => h.id === 'command')!
  assert.deepEqual(cmd, {
    id: 'command',
    owner: '#host',
    kind: 'first',
    keyed: true,
    errors: 'throw',
    keys: ['help', 'ping', 'whoami'],
  })
})

test('C3 collect: tools contributed per session', async () => {
  const k = createChat(quiet())
  await k.use(tools)
  const a = await openSession(k, 'r', 'alice')
  const b = await a.room.open(chat.session, { id: 'r-bob', user: 'bob' }, 'bob')
  assert.deepEqual(
    (await a.session.call(chat.tools)).map((t) => t.name),
    ['search', 'history:alice'],
  )
  assert.deepEqual(
    (await b.call(chat.tools)).map((t) => t.name),
    ['search', 'history:bob'],
  )
  assert.deepEqual(
    (await a.room.call(chat.tools)).map((t) => t.name),
    ['search'],
  ) // no session at room level
  await a.session.close()
  assert.deepEqual(
    (await b.call(chat.tools)).map((t) => t.name),
    ['search', 'history:bob'],
  )
})

test('C4 service kv: consumer INACTIVE with a reason until a provider is enabled, then it activates', async () => {
  const k = createChat(quiet())
  await k.use(notes())
  const state = () => k.explain().plugins.find((p) => p.name === 'notes')!
  assert.equal(state().state, 'inactive')
  assert.equal(state().reason, 'missing provider for service kv')
  assert.deepEqual(k.explain().services, [{ token: 'kv', consumers: ['notes'], boundAt: [] }])
  const { session } = await openSession(k, 'r', 'ann')
  assert.equal(await handle(session, say('ann', '/note milk')), 'unknown command /note') // not silently half-running

  await k.use(memoryKv())
  assert.equal(state().state, 'active')
  assert.equal(state().reason, undefined)
  assert.equal(await handle(session, say('ann', '/note milk')), 'noted')
  assert.equal(await handle(session, say('ann', '/recall')), 'milk')
  assert.deepEqual(k.explain().services, [
    { token: 'kv', provider: 'memory-kv', providerState: 'active', consumers: ['notes'], boundAt: ['root'] },
  ])
})

test('C5 card publishes card/render (waterfall); link-button taps it', async () => {
  const k = createChat(quiet())
  await k.use([linkButton(), card()])
  const { session } = await openSession(k, 'r', 'ann')
  const out = JSON.parse(await handle(session, say('ann', '/card Weekly report')))
  assert.deepEqual(out, {
    title: 'Weekly report',
    body: 'for ann',
    buttons: [{ label: 'Open', url: 'https://example.test/Weekly%20report' }],
  })
  const hook = k.explain().hooks.find((h) => h.id === 'card/render')!
  assert.deepEqual(hook, {
    id: 'card/render',
    owner: 'card',
    ownerState: 'active',
    kind: 'waterfall',
    keyed: false,
    errors: 'throw',
    keys: [],
  })
})
