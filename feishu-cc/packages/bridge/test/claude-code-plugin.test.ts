// The `claude-code` plugin's skeleton at the host seam (M6 ticket 25; brief seam 1; spec §7.2 "适配插件的结构和测试",
// "谁持有会话", "状态库"): the bridge started through its one entry on the plugin's fixture (test/claude-code-world.ts),
// the mod's hello, registrations and leaves sent over the socket, and what came of them read from the answers, the core,
// the plugin's store and the kernel. The members' own rules are test/claude-code-members.test.ts's; here, that the
// endpoints run them in one transaction of the core's with the core's actions and the store.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HELLO_PATH, PROTOCOL_VERSION } from '@feishu-cc/mod/protocol'
import manifest from '../package.json' with { type: 'json' }
import { bindings, delivery, inbound, sessions, sync, takeover, transaction, type Store } from '../src/host/contract.ts'
import { adapt } from '../src/plugins/claude-code/adapter.ts'
import { type Generation, launchKey, MEMBERS_KEY } from '../src/plugins/claude-code/generation.ts'
import { plugin } from '../src/plugins/claude-code/index.ts'
import { BROKEN_READ, machine } from './fixtures/machine.ts'
import { CONFIG_DIR, realRoot, registrationOf, type World, world } from './claude-code-world.ts'
import { FakeClock, scratch } from './helpers.ts'

/** The fake clock's start, as the bridge's clock shows it. */
const T = Date.UTC(2026, 11, 9, 8, 0, 0)

/** Registers `sessionId` as taken over, binds its topic, and claims a message there: its key, `sent`. */
async function sent(w: World, key: string, sessionId = 's-1'): Promise<string> {
  w.via().takeover.set(sessionId, true, 'test')
  const topic = w.bind(sessionId)
  assert.deepEqual(await w.via().inbound.claim(w.message(key, topic)), { outcome: 'first', state: 'sent' })
  return `${key}~1`
}

/** Where the message `key` stands in the core. */
function stateOf(w: World, key: string): string | undefined {
  return w.via().inbound.get(key)?.state
}

test("index.ts makes the plugin on its real ports, without activating it: named claude-code, versioned as the bridge, reading the claude section, depending on the core's transaction, sessions, delivery, takeover, sync and inbound", () => {
  const made = plugin.factory({
    config: { claude: { config_dirs: ['~/.claude'] } },
    store: {} as Store,
    log: { write: () => undefined },
    clock: new FakeClock(),
    report: () => undefined,
    current: Promise.resolve(),
    cacheDir: '/cache/claude-code',
    installed: () => [],
    status: () => assert.fail('no plugin asked'),
  })
  assert.deepEqual(plugin.sections, ['claude'])
  assert.deepEqual([made.name, made.version], ['claude-code', manifest.version])
  assert.ok('deps' in made && 'setup' in made)
  assert.deepEqual(made.deps, [transaction, sessions, delivery, takeover, sync, inbound, bindings])
})

test('the plugin on its real ports reads real processes: the test process registers and holds; a pid with no process is unverified', async (t) => {
  const w = world(t, {}, [realRoot(scratch(t, '/p'), ['reach'])])
  await w.start()
  assert.deepEqual(await w.register(registrationOf('i-1', process.pid, T)), {
    kind: 'holder',
    takeover: false,
    usedAt: T,
  })
  assert.deepEqual(await w.register(registrationOf('i-2', 2_147_483_647, T, { sessionId: 's-2' })), {
    kind: 'unverified',
  })
})

test('the host knows the plugin as the adapter of claude-code: its handlers hang at the root, and the core is told it runs', async (t) => {
  const w = world(t)
  await w.start()
  const roots = w
    .explain()
    .taps.filter((tap) => tap.plugin === 'claude-code')
    .map((tap) => [tap.hook, tap.key, tap.scope])
  assert.deepEqual(
    roots.sort((a, b) => String(a).localeCompare(String(b))),
    [
      ['agent.adapter', 'claude-code', 'root'],
      ['local.endpoint', '/hello', 'root'],
      ['local.endpoint', '/sessions', 'root'],
      ['local.endpoint', '/sessions/{id}/leave', 'root'],
      ['session.forgotten', undefined, 'root'],
      ['local.endpoint', '/sessions/{id}/poll', 'root'],
      ['local.endpoint', '/sessions/{id}/commands/{cmd}/start', 'root'],
      ['local.endpoint', '/sessions/{id}/commands/{cmd}/done', 'root'],
      ['local.endpoint', '/sessions/{id}/events', 'root'],
      ['local.endpoint', '/terminal-command', 'root'],
      ['takeover.changed', undefined, 'root'],
      ['binding.changed', undefined, 'root'],
      ['session.registered', undefined, 'root'],
      ['session.state', undefined, 'root'],
    ].sort((a, b) => String(a).localeCompare(String(b))),
  )
  assert.deepEqual(
    w.lines('core.adapter-changed').map((line) => line['detail']),
    [{ agent: 'claude-code', running: true }],
  )
})

test("POST /hello answers the bridge's protocol version and its own version, whatever the mod's; a body that is no hello is a 500", async (t) => {
  const w = world(t)
  await w.start()
  const answer = { protocol: PROTOCOL_VERSION, bridgeVersion: manifest.version }
  assert.deepEqual(await w.call(HELLO_PATH, { protocol: PROTOCOL_VERSION, modVersion: '0.0.0' }), answer)
  assert.deepEqual(await w.call(HELLO_PATH, { protocol: PROTOCOL_VERSION + 1, modVersion: '9.9.9' }), answer)
  assert.equal((await w.request(HELLO_PATH, { protocol: 'three' })).status, 500)
})

test("agent.adapter: another agent's key is no one's, so the core gets undefined (every op of the plugin's own has its function now)", async (t) => {
  const w = world(t)
  await w.start()
  assert.equal(await w.adapter('other-agent', { op: 'cancel', sessionId: 's-1', promptId: 'p-1' }), undefined)
})

test("agent.adapter's dispatch: a request goes to its op's function, with the generation it came to, and is answered with what that gives; an op with none, nothing", () => {
  const generation = { name: 'a generation' } as unknown as Generation
  const asked: unknown[] = []
  const ops = {
    classify: (to: Generation, request: { readonly text: string }) => {
      asked.push(to)
      return { refuse: request.text }
    },
  }
  const signal = new AbortController().signal
  assert.deepEqual(adapt(generation, { op: 'classify', sessionId: null, text: '/resume' }, signal, ops), {
    refuse: '/resume',
  })
  assert.deepEqual(asked, [generation])
  assert.equal(adapt(generation, { op: 'resume', sessionId: 's-1' }, signal, ops), undefined)
})

test('a registration of a running process is taken: the first member holds, the session is registered attached with what it said, and what it ran with is kept by session', async (t) => {
  const w = world(t)
  await w.start()
  assert.deepEqual(await w.register(registrationOf('i-1', 101, T, { configDirEnv: '/u/other', cwd: '/w/a' })), {
    kind: 'holder',
    takeover: false,
    usedAt: T,
  })
  const session = w.via().sessions.get('s-1')
  assert.deepEqual(
    [session?.agent, session?.configDir, session?.cwd, session?.transcriptPath, session?.kind, session?.liveness],
    ['claude-code', CONFIG_DIR, '/w/a', `${CONFIG_DIR}/projects/p/s-1.jsonl`, 'terminal', 'attached'],
  )
  assert.deepEqual([session?.name, session?.capabilities], [null, []])
  assert.deepEqual(w.stored().get(launchKey('s-1')), { configDirEnv: '/u/other', cwd: '/w/a' })
  w.via().takeover.set('s-1', true, 'test')
  assert.deepEqual(await w.register(registrationOf('i-1', 101, T, { configDirEnv: '/u/other', cwd: '/w/a' })), {
    kind: 'holder',
    takeover: true,
    usedAt: T,
  })
})

test('a background session registers as one: kind bg', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T, { launch: { kind: 'background', jobId: 'a1b2c3d4' } }))
  assert.equal(w.via().sessions.get('s-1')?.kind, 'bg')
})

test('what a process ran with is written again only when it changed, its CLAUDE_CONFIG_DIR or its directory', async (t) => {
  const w = world(t)
  await w.start()
  const key = launchKey('s-1')
  await w.register(registrationOf('i-1', 101, T))
  assert.equal(w.updatedAt(key), T)
  w.clock.advance(1000)
  await w.register(registrationOf('i-1', 101, T))
  assert.equal(w.updatedAt(key), T, 'the same again: not written')
  await w.register(registrationOf('i-1', 101, T, { configDirEnv: '/u/other' }))
  assert.deepEqual([w.updatedAt(key), w.stored().get(key)], [T + 1000, { configDirEnv: '/u/other', cwd: '/work' }])
  w.clock.advance(1000)
  const gone = { configDirEnv: '/u/other', cwd: '/w/b' }
  await w.register(registrationOf('i-1', 101, T, gone))
  assert.equal(w.updatedAt(key), T + 1000, 'the terminal went there with cd: the session was not opened there')
  const transcriptPath = `${CONFIG_DIR}/projects/-w-b/s-1.jsonl`
  await w.register(registrationOf('i-1', 101, T, { ...gone, transcriptPath }))
  assert.deepEqual([w.updatedAt(key), w.stored().get(key)], [T + 2000, { configDirEnv: '/u/other', cwd: '/w/b' }])
})

test('a member used earlier stands by, told the holder’s pid and the takeover; one used later holds', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  w.via().takeover.set('s-1', true, 'test')
  assert.deepEqual(await w.register(registrationOf('i-2', 102, T - 1)), {
    kind: 'standby',
    usedAt: T - 1,
    holderPid: 101,
    takeover: true,
  })
  assert.deepEqual(await w.register(registrationOf('i-3', 103, T + 1)), {
    kind: 'holder',
    takeover: true,
    usedAt: T + 1,
  })
})

test('a process gone or unreadable makes no member and nothing in the core: unverified', async (t) => {
  const w = world(t)
  await w.start()
  machine.gone.add(101)
  machine.unreadable.add(102)
  assert.deepEqual(await w.register(registrationOf('i-1', 101, T)), { kind: 'unverified' })
  assert.deepEqual(await w.register(registrationOf('i-2', 102, T)), { kind: 'unverified' })
  assert.equal(w.via().sessions.get('s-1'), undefined)
  assert.deepEqual(w.stored().get(MEMBERS_KEY), { places: [], newest: [], configDirs: [] })
  assert.equal(w.stored().has(launchKey('s-1')), false)
})

test('a newer load of the mod in the process takes its member over: what the older instance confirmed is unknown, and the older is answered replaced', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const id = await sent(w, 'om_1')
  assert.deepEqual(w.via().delivery.confirm(id, 'i-1', true), { decision: 'execute' })
  assert.deepEqual(await w.register(registrationOf('i-2', 101, T, { loadSeq: 2 })), {
    kind: 'holder',
    takeover: true,
    usedAt: T,
  })
  assert.equal(stateOf(w, 'om_1'), 'unknown')
  assert.deepEqual(await w.register(registrationOf('i-1', 101, T)), { kind: 'replaced' })
})

test('an older load that registers before it heard it was replaced is answered replaced, and the use it carries counts for its process’s member', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-3', 102, T + 5))
  await w.register(registrationOf('i-2', 101, T, { loadSeq: 2 }))
  const use = { useSeq: 1, fresh: true, observedAt: T }
  assert.deepEqual(await w.register(registrationOf('i-1', 101, T, use)), { kind: 'replaced' })
  assert.deepEqual(
    await w.register(registrationOf('i-3', 102, T + 5)),
    { kind: 'standby', usedAt: T + 5 },
    'process 101, used now, is chosen: its newest instance holds once it registers',
  )
  assert.deepEqual(await w.register(registrationOf('i-2', 101, T, { loadSeq: 2 })), {
    kind: 'holder',
    takeover: false,
    usedAt: T + 6,
  })
})

test('a member whose process ended is dropped as a registration settles the session: what its instance confirmed is unknown', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const id = await sent(w, 'om_1')
  assert.deepEqual(w.via().delivery.confirm(id, 'i-1', true), { decision: 'execute' })
  machine.gone.add(101)
  assert.deepEqual(await w.register(registrationOf('i-2', 102, T - 1)), {
    kind: 'holder',
    takeover: true,
    usedAt: T - 1,
  })
  assert.equal(stateOf(w, 'om_1'), 'unknown')
})

test('a leave from the newest instance: its member is no longer eligible and what it confirmed is unknown, so the other member holds once it registers; a leave from any other changes nothing', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T - 1))
  const id = await sent(w, 'om_1')
  assert.deepEqual(w.via().delivery.confirm(id, 'i-1', true), { decision: 'execute' })
  assert.deepEqual(await w.leave('i-9'), {})
  assert.deepEqual(await w.leave('i-1', 's-2'), {})
  assert.equal(stateOf(w, 'om_1'), 'submitting')
  assert.equal(((await w.register(registrationOf('i-2', 102, T - 1))) as { kind: string }).kind, 'standby')
  assert.deepEqual(await w.leave('i-1'), {})
  assert.equal(stateOf(w, 'om_1'), 'unknown')
  assert.equal(((await w.register(registrationOf('i-2', 102, T - 1))) as { kind: string }).kind, 'holder')
})

test('the members are stored whole under one key: a session none of whose members is left is not kept, nor are processes on no session; the config dirs stay', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-1', 101, T, { sessionId: 's-2', configDir: '/u/two' }))
  assert.deepEqual(w.stored().get(MEMBERS_KEY), {
    places: [
      {
        sessionId: 's-2',
        holder: '101 started',
        members: [
          {
            pid: 101,
            configDir: '/u/two',
            process: '101 started',
            instanceId: 'i-1',
            instances: ['i-1'],
            usedAt: T,
            useSeq: 0,
            left: false,
          },
        ],
      },
    ],
    newest: [{ process: '101 started', instanceId: 'i-1', loadSeq: 1 }],
    configDirs: [CONFIG_DIR, '/u/two'],
  })
})

test('a registration whose transaction throws leaves nothing behind: a 500, the core and the store as before, and the members rebuilt from the store', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  const before = w.stored().get(MEMBERS_KEY)
  machine.breaks.add(101)
  const answer = await w.request('/sessions', registrationOf('i-2', 102, T + 1, { cwd: '/w/b' }))
  assert.equal(answer.status, 500)
  machine.breaks.delete(101)
  assert.match(JSON.stringify(w.lines('endpoint.failed')), new RegExp(BROKEN_READ))
  assert.deepEqual(w.stored().get(MEMBERS_KEY), before)
  assert.deepEqual(w.stored().get(launchKey('s-1')), { configDirEnv: null, cwd: '/work' })
  assert.equal(w.via().sessions.get('s-1')?.cwd, '/work')
  assert.deepEqual(
    await w.register(registrationOf('i-1', 101, T)),
    { kind: 'holder', takeover: false, usedAt: T },
    'i-2, used later, is no member: the members are the store’s',
  )
})

test('each generation rebuilds the members from the store: after an upgrade and after a restart the stored holder is chosen, not holding, until it registers again', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  assert.deepEqual(await w.register(registrationOf('i-2', 102, T - 1)), {
    kind: 'standby',
    usedAt: T - 1,
    holderPid: 101,
    takeover: false,
  })
  await w.reload({ dirs: ['~/.claude', '/u/two'] })
  assert.deepEqual(await w.register(registrationOf('i-2', 102, T - 1)), { kind: 'standby', usedAt: T - 1 })
  assert.deepEqual(await w.register(registrationOf('i-1', 101, T)), { kind: 'holder', takeover: false, usedAt: T })
  await w.restart()
  assert.deepEqual(await w.register(registrationOf('i-2', 102, T - 1)), { kind: 'standby', usedAt: T - 1 })
  assert.deepEqual(await w.register(registrationOf('i-1', 101, T)), { kind: 'holder', takeover: false, usedAt: T })
})

test('a forgotten session’s key of what its process ran with goes; another session’s stays', async (t) => {
  const w = world(t)
  await w.start()
  await w.register(registrationOf('i-1', 101, T))
  await w.register(registrationOf('i-2', 102, T, { sessionId: 's-2' }))
  w.via().sessions.forget('s-1')
  await w.idle()
  assert.equal(w.stored().has(launchKey('s-1')), false)
  assert.equal(w.stored().has(launchKey('s-2')), true)
})
