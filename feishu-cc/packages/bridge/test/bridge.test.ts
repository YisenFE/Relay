// The host seam (brief, "在哪里测"): the bridge started through its one entry, with temporary directories, a fake
// clock, fake process events and a fake exit, and driven over its Unix socket.

import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import type { Kernel, Members } from '@excitedjs/dreamux-kernel'
import manifest from '../package.json' with { type: 'json' }
import { MIGRATIONS } from '../src/core/migrations.ts'
import { INBOUND_STATES } from '../src/core/model.ts'
import { userVersion } from '../src/core/store.ts'
import { Bridge, type BridgeOptions, newToken, STOP_LIMIT_MS, startBridge } from '../src/host/bridge.ts'
import { acquireLock, releaseLock } from '../src/host/lock.ts'
import { errorText } from '../src/host/log.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import { authorized } from '../src/host/server.ts'
import {
  atEnd,
  Exits,
  FakeClock,
  fakeEvents,
  FIXTURE_CONFIG,
  lockIsFree,
  logLines,
  post,
  scratch,
  sleep,
  stopAtEnd,
  until,
  writeConfig,
} from './helpers.ts'

const SUFFIX = '/s/run/bridge.sock'

/** The sessions of a store that holds none, with no session scope open. */
const NO_SESSIONS = { known: 0, liveness: { attached: 0, blocked: 0, detached: 0, unknown: 0 }, scopes: 0 }

/** The messages of a store that holds none: every state, each 0. */
const EMPTY_QUEUE = Object.fromEntries(INBOUND_STATES.map((state) => [state, 0]))

/** The host's capability plugin as the status lists it. */
const CORE_VIEW = { name: 'core', version: manifest.version, state: 'active', reason: null, held: null, report: null }

function setup(t: TestContext, overrides: Partial<BridgeOptions> = {}) {
  const dir = scratch(t, SUFFIX)
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const tokens: string[] = []
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [join(dir, 'plugins')],
    clock,
    tokens: {
      mod: undefined,
      admin: () => {
        tokens.push(`admin-${String(tokens.length + 1)}`)
        return tokens.at(-1) ?? ''
      },
    },
    events,
    exit: exits.exit,
    ...overrides,
  }
  writeConfig(options.dirs.config, FIXTURE_CONFIG)
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  return {
    dir,
    clock,
    events,
    exits,
    tokens,
    options,
    files: runFiles(options.dirs.state),
    store: storeFile(options.dirs.state),
    log: join(dir, 'l', 'bridge.log'),
  }
}

/** The kernel of a bridge that is not stalled. */
function kernelOf(bridge: Bridge): Kernel<Members> {
  assert.ok(bridge.kernel, 'the bridge has a kernel')
  return bridge.kernel
}

async function started(options: BridgeOptions): Promise<Bridge> {
  const bridge = await startBridge(options)
  assert.ok(bridge instanceof Bridge, 'the bridge started')
  return bridge
}

/** Stops a bridge the test left running, so that nothing outlives the test. */
async function stopped(world: ReturnType<typeof setup>): Promise<void> {
  const exit = world.exits.next()
  world.events.emit('SIGTERM')
  assert.equal(await exit, 0)
}

function mode(path: string): number {
  return statSync(path).mode & 0o777
}

function canConnect(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(path)
    socket.on('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.on('error', () => {
      resolve(false)
    })
  })
}

test('a started bridge holds the lock, writes bridge.pid and its admin token, and answers POST /admin/status', async (t) => {
  const world = setup(t)
  const bridge = await started(world.options)
  const { files } = world
  assert.equal(bridge.files.socket, files.socket)
  assert.equal(lockIsFree(files.lock), false, 'the lock is held')
  assert.equal(readFileSync(files.pid, 'utf8'), `${String(process.pid)}\n`)
  assert.equal(readFileSync(files.token, 'utf8'), 'admin-1')
  assert.deepEqual(world.tokens, ['admin-1'], 'one admin token per start')
  const reply = await post(files.socket, '/admin/status', 'admin-1')
  assert.equal(reply.status, 200)
  assert.deepEqual(JSON.parse(reply.body), {
    bridge: { version: manifest.version, pid: process.pid, startedAt: '2026-12-09T08:00:00.000Z', stalled: null },
    config: { loadedAt: '2026-12-09T08:00:00.000Z', pending: null, rejected: null, unstarted: null },
    plugins: [CORE_VIEW],
    sessions: NO_SESSIONS,
    queue: EMPTY_QUEUE,
    scope: { dirs: [], outside: [] },
    problems: [],
  })
  await stopped(world)
})

test('the state directory and run/ are 0700, the admin token 0600, the socket 0600', async (t) => {
  const world = setup(t)
  await started(world.options)
  const { files } = world
  assert.equal(mode(world.options.dirs.state), 0o700)
  assert.equal(mode(files.dir), 0o700)
  assert.equal(mode(files.token), 0o600)
  assert.equal(mode(files.socket), 0o600)
  assert.ok(statSync(files.socket).isSocket())
  await stopped(world)
})

test('a socket file and an admin token left behind are replaced, the token with a new one at 0600', async (t) => {
  const world = setup(t)
  const { files } = world
  await started(world.options)
  await stopped(world)
  writeFileSync(files.socket, 'left behind')
  writeFileSync(files.token, 'old', { mode: 0o644 })
  await started(world.options)
  assert.ok(statSync(files.socket).isSocket(), 'the leftover file was removed and the socket made anew')
  assert.equal(readFileSync(files.token, 'utf8'), 'admin-2')
  assert.equal(mode(files.token), 0o600)
  assert.equal((await post(files.socket, '/admin/status', 'admin-2')).status, 200)
  await stopped(world)
})

test('the admin token differs from one start to the next', async (t) => {
  const world = setup(t, {})
  const options = { ...world.options, tokens: { mod: undefined, admin: newToken } }
  const seen: string[] = []
  for (let run = 0; run < 2; run++) {
    await started(options)
    const token = readFileSync(world.files.token, 'utf8')
    assert.match(token, /^[0-9a-f]{64}$/)
    assert.equal((await post(world.files.socket, '/admin/status', token)).status, 200)
    seen.push(token)
    await stopped(world)
  }
  assert.notEqual(seen[0], seen[1])
})

test('of two bridges started at once, one takes the lock; the other leaves socket, token and pid alone', async (t) => {
  const world = setup(t)
  const results = await Promise.all([startBridge(world.options), startBridge(world.options)])
  const bridges = results.filter((r) => r instanceof Bridge)
  assert.equal(bridges.length, 1)
  assert.deepEqual(
    results.filter((r) => r === 'already-running'),
    ['already-running'],
  )
  assert.deepEqual(world.tokens, ['admin-1'], 'the second made no admin token')
  assert.equal(readFileSync(world.files.token, 'utf8'), 'admin-1')
  assert.equal(readFileSync(world.files.pid, 'utf8'), `${String(process.pid)}\n`)
  assert.equal((await post(world.files.socket, '/admin/status', 'admin-1')).status, 200, 'the first still answers')
  const lines = logLines(world.log)
  assert.equal(lines.filter((l) => l['event'] === 'bridge.already-running').length, 1)
  await stopped(world)
})

test('a bridge started while one runs resolves already-running, and the running one keeps its socket', async (t) => {
  const world = setup(t)
  await started(world.options)
  assert.equal(await startBridge(world.options), 'already-running')
  assert.ok(statSync(world.files.socket).isSocket())
  assert.equal((await post(world.files.socket, '/admin/status', 'admin-1')).status, 200)
  await stopped(world)
  const again = await started(world.options)
  assert.ok(again, 'once the first released the lock, a new one takes it')
  await stopped(world)
})

test('/admin/ answers 401 to every token but the admin token, and to none', async (t) => {
  const world = setup(t, {})
  await started({ ...world.options, tokens: { mod: 'mod-token', admin: () => 'admin-token' } })
  const socket = world.files.socket
  assert.equal((await post(socket, '/admin/status')).status, 401)
  assert.equal((await post(socket, '/admin/status', 'wrong')).status, 401)
  assert.equal((await post(socket, '/admin/status', 'mod-token')).status, 401)
  assert.equal((await post(socket, '/admin/status', 'admin-token')).status, 200)
  assert.equal((await post(socket, '/admin/other', 'admin-token')).status, 404)
  assert.equal((await post(socket, '/admin/status', 'admin-token', 'PUT')).status, 404)
  await stopped(world)
})

test('other paths take only the mod token: the admin token gets 401, the mod token 404 (no session endpoint yet)', async (t) => {
  const world = setup(t, {})
  await started({ ...world.options, tokens: { mod: 'mod-token', admin: () => 'admin-token' } })
  const socket = world.files.socket
  assert.equal((await post(socket, '/hello', 'admin-token')).status, 401)
  assert.equal((await post(socket, '/hello')).status, 401)
  assert.equal((await post(socket, '/hello', 'mod-token')).status, 404)
  await stopped(world)
})

test('without a mod token every path outside /admin/ answers 401, and /admin/ works as before', async (t) => {
  const world = setup(t)
  await started(world.options)
  const socket = world.files.socket
  for (const token of [undefined, 'admin-1', 'anything'])
    assert.equal((await post(socket, '/hello', token)).status, 401)
  assert.equal((await post(socket, '/admin/status', 'admin-1')).status, 200)
  await stopped(world)
})

test('a token is accepted only written exactly as Bearer <token>', () => {
  assert.equal(authorized('Bearer abc', 'abc'), true)
  for (const header of ['bearer abc', 'Bearer abcd', 'Bearer ab', 'abc', 'Bearer  abc', ''])
    assert.equal(authorized(header, 'abc'), false, header)
  assert.equal(authorized(undefined, 'abc'), false)
  assert.equal(authorized('Bearer abc', undefined), false)
})

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  test(`${signal} stops the bridge in order: no new connections, kernel closed and settled, files removed, lock released, exit 0`, async (t) => {
    const world = setup(t)
    const bridge = await started(world.options)
    const { files } = world
    const seen: Record<string, boolean> = {}
    await kernelOf(bridge).use({
      name: 'probe',
      version: '1',
      setup: () => ({
        dispose: async () => {
          seen['connects while disposing'] = await canConnect(files.socket)
          seen['token while disposing'] = existsSync(files.token)
          seen['pid while disposing'] = existsSync(files.pid)
          seen['lock free while disposing'] = lockIsFree(files.lock)
          seen['store open while disposing'] = bridge.store?.isOpen === true
        },
      }),
    } as never)
    world.exits.onExit = () => {
      seen['socket at exit'] = existsSync(files.socket)
      seen['token at exit'] = existsSync(files.token)
      seen['pid at exit'] = existsSync(files.pid)
      seen['lock free at exit'] = lockIsFree(files.lock)
      seen['store open at exit'] = bridge.store?.isOpen === true
      seen['store -wal at exit'] = existsSync(`${world.store}-wal`)
    }
    const exit = world.exits.next()
    world.events.emit(signal)
    world.events.emit(signal === 'SIGTERM' ? 'SIGINT' : 'SIGTERM')
    assert.equal(await exit, 0)
    assert.deepEqual(seen, {
      'connects while disposing': false,
      'token while disposing': true,
      'pid while disposing': true,
      'lock free while disposing': false,
      'store open while disposing': true,
      'socket at exit': false,
      'token at exit': false,
      'pid at exit': false,
      'lock free at exit': true,
      'store open at exit': false,
      'store -wal at exit': false,
    })
    world.clock.advance(STOP_LIMIT_MS)
    assert.deepEqual(
      world.exits.codes,
      [0],
      'a second signal while stopping changed nothing, and the limit was cancelled',
    )
    const events = logLines(world.log).map((l) => l['event'])
    assert.deepEqual(events.slice(-2), ['bridge.stopping', 'bridge.stopped'])
  })
}

test('stopping that takes past 10 s (by the clock) exits 1, and what finishes later exits nothing', async (t) => {
  const world = setup(t)
  const bridge = await started(world.options)
  const { files } = world
  let disposed = false
  await kernelOf(bridge).use({
    name: 'probe',
    version: '1',
    setup: () => ({
      dispose: () => {
        disposed = true
      },
    }),
  } as never)
  // A request whose body never comes: the server has taken it (it said 100 Continue), so stopping waits for it.
  const client = connect(files.socket)
  atEnd(t, () => client.destroy())
  client.write(
    'POST /admin/status HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer admin-1\r\nContent-Length: 10\r\nExpect: 100-continue\r\n\r\n',
  )
  let received = ''
  client.on('data', (chunk) => {
    received += String(chunk)
  })
  await until(() => received.includes('100 Continue'))
  world.events.emit('SIGTERM')
  await until(() => disposed)
  await until(() => !existsSync(files.socket))
  assert.deepEqual(world.exits.codes, [], 'stopping waits for the request it took')
  world.clock.advance(STOP_LIMIT_MS - 1)
  assert.deepEqual(world.exits.codes, [])
  world.clock.advance(1)
  assert.deepEqual(world.exits.codes, [1])
  client.destroy()
  await until(() => !existsSync(files.pid))
  await until(() => lockIsFree(files.lock))
  assert.deepEqual(world.exits.codes, [1], 'the stop that finished late exited nothing more')
  const events = logLines(world.log).map((l) => l['event'])
  assert.ok(events.includes('bridge.stop-timeout'))
  assert.ok(!events.includes('bridge.stopped'))
})

test('the log holds JSON lines with time, level, plugin (null for the host), session and event', async (t) => {
  const world = setup(t)
  await started(world.options)
  world.clock.advance(1500)
  await stopped(world)
  const lines = logLines(world.log)
  assert.equal(lines[0]?.['event'], 'config.loaded', 'step 3 comes before the bridge says it started')
  const [first, ...rest] = lines.filter((l) => String(l['event']).startsWith('bridge.'))
  assert.deepEqual(first, {
    time: '2026-12-09T08:00:00.000Z',
    level: 'info',
    plugin: null,
    session: null,
    event: 'bridge.started',
    detail: {
      version: manifest.version,
      pid: process.pid,
      startedAt: '2026-12-09T08:00:00.000Z',
      stalled: null,
      socket: world.files.socket,
    },
  })
  assert.deepEqual(
    rest.map((l) => [l['time'], l['level'], l['plugin'], l['event']]),
    [
      ['2026-12-09T08:00:01.500Z', 'info', null, 'bridge.stopping'],
      ['2026-12-09T08:00:01.500Z', 'info', null, 'bridge.stopped'],
    ],
  )
})

test('what the kernel reports to onError goes to the log as an error, with the error', async (t) => {
  const world = setup(t)
  const bridge = await started(world.options)
  const failing = {
    name: 'failing',
    version: '1',
    setup: () => {
      throw new Error('boom')
    },
  }
  await assert.rejects(kernelOf(bridge).use(failing), { code: 'ACTIVATION_FAILED' })
  const line = logLines(world.log).find((l) => l['event'] === 'kernel.error')
  assert.equal(line?.['level'], 'error')
  assert.equal(line['plugin'], null)
  assert.match(String(line['error']), /^KernelError: activation of failing@1 failed.*boom/)
  await stopped(world)
})

test('an error is logged by its stack, or its message when it has none, and anything else as a string', () => {
  const error = new Error('plain')
  assert.equal(errorText(error), error.stack)
  const bare = new Error('bare')
  delete bare.stack
  assert.equal(errorText(bare), 'bare')
  assert.equal(errorText('text'), 'text')
  assert.equal(errorText(42), '42')
})

test('a lock file that is not a database is an error, not a running bridge', (t) => {
  const dir = scratch(t, '')
  const path = join(dir, 'lock.db')
  writeFileSync(path, 'this is not an SQLite database, and it is long enough to be read as a header'.repeat(10))
  assert.throws(() => acquireLock(path), { code: 'ERR_SQLITE_ERROR' })
  const lock = acquireLock(join(dir, 'fresh.db'))
  assert.ok(lock, 'a fresh file takes the lock')
  assert.equal(acquireLock(join(dir, 'fresh.db')), undefined, 'a second connection of this process does not')
  releaseLock(lock)
})

/** A state store written by some other version of the code: WAL mode, at `version`. */
function storeAt(path: string, version: number): void {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA journal_mode = WAL; CREATE TABLE other (a); PRAGMA user_version = ${String(version)}`)
  db.close()
}

/** What POST /admin/status answers, parsed. */
async function statusOf(world: ReturnType<typeof setup>): Promise<unknown> {
  const reply = await post(world.files.socket, '/admin/status', 'admin-1')
  assert.equal(reply.status, 200)
  return JSON.parse(reply.body)
}

/**
 * The status a bridge started by `setup` answers, with `stalled` and `problems`. Its plugin root does not exist, so
 * its only plugin is `core`, and a stalled one has none.
 */
function expectedStatus(
  stalled: { reason: string; message: string } | null,
  problems: unknown[],
): Record<string, unknown> {
  const storeStall = stalled?.reason.startsWith('store-') === true
  return {
    bridge: { version: manifest.version, pid: process.pid, startedAt: '2026-12-09T08:00:00.000Z', stalled },
    config: { loadedAt: '2026-12-09T08:00:00.000Z', pending: null, rejected: null, unstarted: null },
    plugins: stalled === null ? [CORE_VIEW] : [],
    sessions: storeStall ? null : NO_SESSIONS,
    queue: storeStall ? null : EMPTY_QUEUE,
    scope: { dirs: stalled === null ? [] : null, outside: [] },
    problems,
  }
}

test('a first start creates the state store at the latest version, raises no notice, and closes it on stopping', async (t) => {
  const world = setup(t)
  const bridge = await started(world.options)
  assert.ok(bridge.store?.isOpen)
  assert.equal(userVersion(bridge.store), MIGRATIONS.length)
  assert.equal(bridge.stalled, null)
  assert.ok(existsSync(`${world.store}-wal`), 'open in WAL mode')
  assert.deepEqual(await statusOf(world), expectedStatus(null, []))
  await stopped(world)
  assert.equal(bridge.store.isOpen, false)
  assert.equal(existsSync(`${world.store}-wal`), false, 'the last connection closed, so SQLite removed the WAL')
  const again = await started(world.options)
  assert.ok(again.store?.isOpen, 'a restart opens the same store')
  assert.equal(logLines(world.log).filter((l) => l['level'] === 'warn').length, 0)
  await stopped(world)
})

test('a state store newer than the code stalls the bridge: it stays, answers status, installs nothing, and leaves the file', async (t) => {
  const world = setup(t)
  mkdirFor(world.store)
  storeAt(world.store, MIGRATIONS.length + 1000)
  const before = readFileSync(world.store)
  const bridge = await started(world.options)
  assert.equal(bridge.stalled?.reason, 'store-newer')
  assert.equal(bridge.kernel, undefined, 'no kernel was made, so no plugin can be installed')
  assert.equal(bridge.store, undefined)
  await bridge.suspend('core', { kind: 'paused', message: '停工时没有插件可停' })
  const { message } = bridge.stalled
  assert.match(message, /^状态库是更新的版本写的：/)
  assert.ok(message.includes(world.store))
  assert.ok(message.includes(String(MIGRATIONS.length + 1000)))
  assert.deepEqual(await statusOf(world), expectedStatus({ reason: 'store-newer', message }, []))
  assert.equal((await post(world.files.socket, '/hello', 'admin-1')).status, 401, 'other paths as before')
  const line = logLines(world.log).find((l) => l['event'] === 'bridge.stalled')
  assert.equal(line?.['level'], 'error')
  assert.deepEqual(line['detail'], { reason: 'store-newer', message, socket: world.files.socket })
  world.clock.advance(STOP_LIMIT_MS * 10)
  await sleep(20)
  assert.deepEqual(world.exits.codes, [], 'the stalled bridge does not exit by itself')
  await stopped(world)
  assert.deepEqual(readFileSync(world.store), before, 'the store is byte for byte as it was')
})

test('a state store that cannot be opened for its permissions stalls the bridge, saying why', async (t) => {
  for (const [mode, cause] of [
    [0o000, 'unable to open database file'],
    [0o444, 'EACCES: permission denied, access '],
  ] as const) {
    const world = setup(t)
    mkdirFor(world.store)
    storeAt(world.store, MIGRATIONS.length)
    chmodSync(world.store, mode)
    const bridge = await started(world.options)
    chmodSync(world.store, 0o600)
    assert.equal(bridge.stalled?.reason, 'store-unopenable', `mode ${mode.toString(8)}`)
    assert.equal(bridge.kernel, undefined)
    const { message } = bridge.stalled
    const suffix = mode === 0 ? '' : `'${world.store}'`
    assert.equal(message, `状态库打不开：${world.store}：${cause}${suffix}`, 'one sentence: the message, no stack')
    assert.deepEqual(await statusOf(world), expectedStatus({ reason: 'store-unopenable', message }, []))
    const line = logLines(world.log).find((l) => l['event'] === 'bridge.stalled')
    assert.deepEqual(line?.['detail'], { reason: 'store-unopenable', message, socket: world.files.socket })
    assert.match(String(line['error']), new RegExp(`^Error: ${cause}.*\\n    at `, 's'), 'the log keeps the stack')
    await stopped(world)
  }
})

test('a corrupt state store is set aside and a new one made; the bridge starts, with a notice in the log and the status', async (t) => {
  const world = setup(t)
  mkdirFor(world.store)
  writeFileSync(world.store, 'not an SQLite database, and long enough to be read as a header '.repeat(10))
  const bridge = await started(world.options)
  const aside = `${world.store}.corrupt-2026-12-09T08-00-00.000Z`
  assert.equal(bridge.stalled, null)
  assert.ok(bridge.kernel, 'it started as usual')
  assert.ok(bridge.store?.isOpen)
  assert.match(readFileSync(aside, 'utf8'), /^not an SQLite database/)
  const message = `状态库损坏，已改名留在 ${aside}，新建了一个空库：话题绑定、接管状态和排着的消息都没了`
  const problem = { time: '2026-12-09T08:00:00.000Z', event: 'store.rebuilt', message }
  assert.deepEqual(await statusOf(world), expectedStatus(null, [problem]))
  const line = logLines(world.log).find((l) => l['event'] === 'store.rebuilt')
  assert.equal(line?.['level'], 'warn')
  assert.deepEqual(line['detail'], { message, store: world.store, path: aside, problem: 'file is not a database' })
  await stopped(world)
})

function mkdirFor(file: string): void {
  mkdirSync(dirname(file), { recursive: true })
}

test('a state store that cannot be read for the counts leaves sessions and queue null, logged; the status answers', async (t) => {
  const world = setup(t)
  await started(world.options)
  const db = new DatabaseSync(world.store)
  db.exec('DROP TABLE sessions')
  db.close()
  const status = await statusOf(world)
  assert.deepEqual(status, { ...expectedStatus(null, []), sessions: null, queue: null })
  const line = logLines(world.log).find((l) => l['event'] === 'status.unreadable')
  assert.equal(line?.['level'], 'error')
  assert.match(String(line['error']), /no such table: sessions/)
  await stopped(world)
})
