// The session endpoints of the local interface at the host seam (brief, "在哪里测"; spec §5.2 "本机接口", §7.2): the
// bridge started through its one entry with both tokens given (or the mod token read from install.json), its plugin
// root pointed at test/fixtures/endpoint-plugins/, whose `endpointer` taps `local.endpoint` with a template for each
// way a handler answers, and driven over the Unix socket and by saving config.yaml.

import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { Agent } from 'node:http'
import { connect, type Socket } from 'node:net'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { RETRY_MS } from '../src/host/fault.ts'
import { localEndpoint } from '../src/host/contract.ts'
import { BODY_LIMIT_BYTES, matchTemplate } from '../src/host/endpoints.ts'
import { FROM_INSTALL } from '../src/host/install-file.ts'
import { runFiles } from '../src/host/paths.ts'
import { calls, holding, SLOW_MS } from './fixtures/endpoint-plugins/endpointer/index.ts'
import {
  APP_ID,
  atEnd,
  Exits,
  FakeClock,
  fakeEvents,
  FEISHU_SECTION,
  logLines,
  polled,
  post,
  scratch,
  sleep,
  stopAtEnd,
  type Reply,
  until,
} from './helpers.ts'

const ROOT = fileURLToPath(new URL('fixtures/endpoint-plugins/', import.meta.url))
const ALL = ['anchor', 'endpointer']
const MOD = 'mod-token'
const ADMIN = 'admin-token'

/** What a test sets in config.yaml: the plugins on (the others turned off), and claude.config_dirs. */
interface Settings {
  readonly on: readonly string[]
  readonly dirs?: readonly string[]
}

function yaml(settings: Settings): string {
  const off = ALL.filter((name) => !settings.on.includes(name))
  return [
    'takeover:',
    '  default_new: false',
    'claude:',
    `  config_dirs: ${JSON.stringify(settings.dirs ?? ['~/.claude'])}`,
    ...(off.length === 0 ? [] : ['plugins:', ...off.map((name) => `  ${name}: false`)]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

function world(t: TestContext, settings: Settings | string, mod: BridgeOptions['tokens']['mod'] = MOD) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [ROOT],
    clock,
    tokens: { mod, admin: () => ADMIN },
    events,
    exit: exits.exit,
  }
  const configFile = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(configFile, typeof settings === 'string' ? settings : yaml(settings))
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const socket = runFiles(options.dirs.state).socket
  const logFile = join(options.dirs.logs, 'bridge.log')
  const lines = (event: string) => logLines(logFile).filter((line) => line['event'] === event)
  calls.length = 0
  holding.count = 0
  let bridge: Bridge | undefined
  return {
    clock,
    events,
    exits,
    socket,
    lines,
    logFile,
    installFile: join(options.dirs.config, 'install.json'),
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      return made
    },
    /** One request with the mod token (or `token`), `body` its body. */
    send: (path: string, body = '{}', token = MOD, agent: Agent | false = false): Promise<Reply> =>
      post(socket, path, token, 'POST', body, agent),
    /** Writes the configuration, has the poll find it (helpers.ts, polled), lets the debounce run out, and waits for the reload. */
    reload: async (next: Settings): Promise<void> => {
      writeFileSync(configFile, yaml(next))
      polled(clock, logFile)
      clock.advance(DEBOUNCE_MS)
      assert.ok(bridge)
      await bridge.idle()
    },
  }
}

/** The answer's body, parsed. */
function body(reply: Reply): unknown {
  return JSON.parse(reply.body)
}

/** The value at `key` of `value` when it is an object; undefined otherwise. */
function field(value: unknown, key: string): unknown {
  return typeof value === 'object' && value !== null ? Reflect.get(value, key) : undefined
}

/**
 * A held poll's answer: its status, and whether the release signal answered it. A 200 with `released: true` came from
 * the release signal, never from the drain: once the drain aborts a call the kernel rejects it at once (500 ABORTED),
 * whatever the handler gives after, and logs `endpoint.failed`. So the tests check this, not the time, which a loaded
 * machine stretches past the drain (ticket 52).
 */
function releasedReply(reply: Reply | undefined): [number | undefined, unknown] {
  return [reply?.status, reply === undefined ? undefined : field(body(reply), 'released')]
}

test('a request with the mod token reaches the handler of its template, with the path parameters and the parsed body, and its value is the answer', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  const poll = await w.send('/sessions/s%2F1/poll', '{"seq":7}')
  assert.equal(poll.status, 200)
  assert.deepEqual(body(poll), { object: 1, params: { id: 's/1' }, body: '{"seq":7}', released: false })
  const start = await w.send('/sessions/s1/commands/c%201/start', '["a",null]')
  assert.deepEqual(
    [start.status, body(start)],
    [200, { object: 1, params: { id: 's1', cmd: 'c 1' }, body: '["a",null]' }],
  )
  assert.deepEqual(calls, [
    { template: '/sessions/{id}/poll', body: '{"seq":7}' },
    { template: '/sessions/{id}/commands/{cmd}/start', body: '["a",null]' },
  ])
})

test('outside /admin/ only the mod token is taken: none, a wrong one and the admin token get 401 and reach no handler; the mod token gets 401 at /admin/status', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  for (const token of [undefined, 'wrong', ADMIN, `${MOD}x`])
    assert.equal((await post(w.socket, '/sessions/s1/poll', token)).status, 401, String(token))
  assert.deepEqual(calls, [], 'no handler was called')
  assert.equal((await post(w.socket, '/admin/status', MOD)).status, 401)
  assert.equal((await post(w.socket, '/admin/status', ADMIN)).status, 200)
  assert.equal((await w.send('/sessions/s1/poll')).status, 200)
})

test('a path no template matches is 404; a handler that answers nothing, throws, or answers what is not JSON is 500, logged', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  for (const path of [
    '/nope',
    '/sessions/s1/unknown',
    '/sessions//poll',
    '/sessions/s1/poll/more',
    '/sessions/%E0%A4%A/poll',
  ])
    assert.deepEqual([(await w.send(path)).status, path], [404, path])
  assert.equal((await post(w.socket, '/sessions/s1/poll', MOD, 'PUT')).status, 404, 'only POST')
  assert.deepEqual(calls, [], 'no handler was called')
  const answers = []
  for (const path of ['/empty', '/throws', '/cycle']) {
    const reply = await w.send(path)
    answers.push([path, reply.status, body(reply)])
  }
  assert.deepEqual(answers, [
    ['/empty', 500, { error: 'NO_ANSWER' }],
    ['/throws', 500, { error: 'HANDLER' }],
    ['/cycle', 500, { error: 'UNSERIALIZABLE' }],
  ])
  const logged = w.lines('endpoint.failed')
  assert.deepEqual(
    logged.map((line) => [line['level'], line['detail']]),
    [
      ['error', { path: '/empty', template: '/empty', code: 'NO_ANSWER' }],
      ['error', { path: '/throws', template: '/throws', code: 'HANDLER' }],
      ['error', { path: '/cycle', template: '/cycle', code: 'UNSERIALIZABLE' }],
    ],
  )
  assert.equal(logged[0]?.['error'], undefined)
  assert.match(String(logged[1]?.['error']), /the endpointer throws/)
  assert.equal((await w.send('/sessions/s1/poll')).status, 200, 'the bridge serves on')
})

test('a body over 4 MiB is 413 and one that is not JSON 400, neither reaching the handler; exactly 4 MiB is taken', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  const exact = `"${'x'.repeat(BODY_LIMIT_BYTES - 2)}"`
  const taken = await w.send('/size', exact)
  assert.deepEqual([taken.status, body(taken)], [200, { length: BODY_LIMIT_BYTES - 2 }])
  calls.length = 0
  const over = await w.send('/size', `"${'x'.repeat(BODY_LIMIT_BYTES - 1)}"`)
  assert.deepEqual([over.status, body(over)], [413, { error: 'TOO_LARGE' }])
  for (const text of ['', 'not json', '{"a":', '{}x']) {
    const reply = await w.send('/size', text)
    assert.deepEqual([reply.status, body(reply), text], [400, { error: 'NOT_JSON' }, text])
  }
  assert.deepEqual(calls, [], 'no handler was called')
  assert.equal(BODY_LIMIT_BYTES, 4 * 1024 * 1024)
})

/** Sends `count` polls held until the release signal, and waits until the handlers hold them all. */
async function held(
  w: ReturnType<typeof world>,
  count: number,
  agent: Agent | false = false,
): Promise<Promise<Reply>[]> {
  const polls = Array.from({ length: count }, async (_, index) =>
    w.send(`/sessions/s${String(index)}/poll`, '{"wait":true}', MOD, agent),
  )
  await until(() => holding.count === count)
  return polls
}

test('once an upgrade of the plugin commits, the 20 polls it held answer at once with nothing new, and the next request reaches the new object', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  const polls = await held(w, 20)
  await w.reload({ on: ['endpointer'], dirs: ['~/.claude', '~/.other'] })
  const answers = await Promise.all(polls)
  // released: true, and no 500, says the release signal answered them, not the drain (releasedReply)
  assert.deepEqual(
    answers.map((reply) => body(reply)),
    Array.from({ length: 20 }, (_, index) => ({
      object: 1,
      params: { id: `s${String(index)}` },
      body: '{"wait":true}',
      released: true,
    })),
    'the old object answered them',
  )
  const after = await w.send('/sessions/s1/poll')
  assert.deepEqual(body(after), { object: 2, params: { id: 's1' }, body: '{}', released: false })
  const again = await held(w, 1)
  assert.equal(holding.count, 1, 'a poll after the upgrade is held again: its signal is a new one')
  w.events.emit('SIGTERM')
  assert.equal((await again[0])?.status, 200)
})

test('once the session endpoints are closed, as stopping closes them, the release signal stays aborted: an upgrade after it gives the calls no new one', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  const bridge = await w.start()
  bridge.endpoints?.close()
  await w.reload({ on: ['endpointer'], dirs: ['~/.claude', '~/.other'] })
  const poll = w.send('/sessions/s1/poll', '{"wait":true}')
  await until(() => calls.length === 1)
  await sleep(50)
  assert.equal(holding.count, 0, 'the poll was not held: its signal is the aborted one')
  assert.deepEqual(body(await poll), { object: 2, params: { id: 's1' }, body: '{"wait":true}', released: true })
})

test('a reload that leaves the plugin as it was releases nothing', async (t) => {
  const w = world(t, { on: ['endpointer', 'anchor'] })
  await w.start()
  const polls = await held(w, 1)
  await w.reload({ on: ['endpointer'] })
  await sleep(50)
  assert.equal(holding.count, 1, 'turning another plugin off left the poll held')
  w.events.emit('SIGTERM')
  assert.equal((await polls[0])?.status, 200)
})

test('a plugin the configuration turns off answers the polls it held at once, and its paths are 404 after', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  const polls = await held(w, 1)
  await w.reload({ on: [] })
  const reply = await polls[0]
  assert.deepEqual(releasedReply(reply), [200, true])
  assert.equal((await w.send('/sessions/s1/poll')).status, 404)
})

/** An error whose stack has one frame, in the endpointer's directory: the fault boundary pins it on the endpointer. */
function thrownByEndpointer(): Error {
  const error = new Error('the endpointer faulted')
  error.stack = `Error: the endpointer faulted\n    at handler (${join(ROOT, 'endpointer', 'index.ts')}:1:1)`
  return error
}

test('a plugin the fault boundary pauses answers what it held at once; retried a minute later, its next upgrade releases again', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  const bridge = await w.start()
  const paused = await held(w, 1)
  w.events.emit('uncaughtException', thrownByEndpointer())
  const reply = await paused[0]
  assert.deepEqual(releasedReply(reply), [200, true], 'released before the drain ran out')
  assert.deepEqual(w.lines('endpoint.failed'), [])
  await bridge.idle()
  assert.equal((await w.send('/sessions/s1/poll')).status, 404, 'paused, it serves nothing')
  w.clock.advance(RETRY_MS)
  await bridge.idle()
  assert.deepEqual(body(await w.send('/sessions/s1/poll')), {
    object: 2,
    params: { id: 's1' },
    body: '{}',
    released: false,
  })
  const polls = await held(w, 1)
  await w.reload({ on: ['endpointer'], dirs: ['~/.claude', '~/.other'] })
  assert.deepEqual(releasedReply(await polls[0]), [200, true])
  assert.equal(field(body(await w.send('/sessions/s1/poll')), 'object'), 3)
})

test('a poll whose client went away is released without harm, and the bridge serves on', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  const { socket } = await raw(t, w.socket)
  socket.write(wire('/sessions/gone/poll', '{"wait":true}'))
  await until(() => holding.count === 1)
  socket.destroy()
  await sleep(20)
  await w.reload({ on: ['endpointer'], dirs: ['~/.claude', '~/.other'] })
  await until(() => holding.count === 0)
  assert.equal((await w.send('/sessions/s1/poll')).status, 200)
})

test('a body that ends only after the kernel closed while stopping is answered 404, its connection closed, and the bridge exits 0', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  const bridge = await w.start()
  const { socket, received } = await raw(t, w.socket)
  const request = wire('/sessions/late/poll', JSON.stringify({ pad: 'z'.repeat(2048) }))
  socket.write(request.slice(0, -1024))
  await sleep(20)
  const exit = w.exits.next()
  w.events.emit('SIGTERM')
  await until(() => bridge.store?.isOpen === false)
  socket.write(request.slice(-1024))
  assert.equal(await exit, 0)
  await until(() => received().includes('\r\n\r\n'))
  assert.match(received(), /^HTTP\/1\.1 404 /, 'the closed root has no key left')
  assert.match(received(), /connection: close/i)
})

test('stopping answers the 20 held polls, kept-alive connections and all, before the kernel closes: no 500 ABORTED, exit 0', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  const agent = new Agent({ keepAlive: true, maxSockets: 20 })
  atEnd(t, () => {
    agent.destroy()
  })
  const polls = await held(w, 20, agent)
  const exit = w.exits.next()
  w.events.emit('SIGTERM')
  const answers = await Promise.all(polls)
  assert.equal(await exit, 0)
  assert.deepEqual(
    answers.map((reply) => [...releasedReply(reply), reply.connection]),
    Array.from({ length: 20 }, () => [200, true, 'close']),
    'released before the drain ran out, each connection closed after its answer',
  )
  assert.deepEqual(w.lines('endpoint.failed'), [])
  const events = logLines(w.logFile).map((line) => line['event'])
  assert.deepEqual(events.slice(-2), ['bridge.stopping', 'bridge.stopped'])
})

test('the call carries no timeout: a handler that takes longer than the kernel drain answers as usual', async (t) => {
  assert.equal(localEndpoint.options, undefined, 'the hook carries no call options')
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  const reply = await w.send('/slow')
  assert.deepEqual([reply.status, body(reply)], [200, { slept: SLOW_MS }])
})

/**
 * A raw connection to the socket that keeps what comes back, destroyed when the test ends however it ends: one left
 * open keeps the bridge from stopping, and so the test file from ending.
 */
async function raw(t: TestContext, path: string): Promise<{ socket: Socket; received: () => string }> {
  const socket = connect(path)
  atEnd(t, () => {
    socket.destroy()
  })
  let text = ''
  socket.setEncoding('utf8')
  socket.on('data', (chunk: string) => {
    text += chunk
  })
  await new Promise((resolve) => socket.once('connect', resolve))
  return { socket, received: () => text }
}

/** An HTTP/1.1 POST of `body` to `path` with the mod token, as bytes on the wire. */
function wire(path: string, body: string): string {
  const length = Buffer.byteLength(body)
  return `POST ${path} HTTP/1.1\r\nhost: bridge\r\nauthorization: Bearer ${MOD}\r\ncontent-type: application/json\r\ncontent-length: ${String(length)}\r\n\r\n${body}`
}

/** The `n` of each call of `/order`, in the order the handlers were entered. */
function ordered(): number[] {
  return calls.filter((call) => call.template === '/order').map((call) => Number(field(JSON.parse(call.body), 'n')))
}

test('requests pipelined on one connection enter the handlers in the order they were read: 200 of them, none out of order', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  const { socket, received } = await raw(t, w.socket)
  const count = 200
  socket.write(
    Array.from({ length: count }, (_, n) => wire('/order', JSON.stringify({ n, pad: 'x'.repeat(2048) }))).join(''),
  )
  await until(() => (received().match(/HTTP\/1\.1 200/g) ?? []).length === count)
  assert.deepEqual(
    ordered(),
    Array.from({ length: count }, (_, n) => n),
  )
})

test('across connections a request enters its handler once its body is read, not when it began: the one finished first goes first', async (t) => {
  const w = world(t, { on: ['endpointer'] })
  await w.start()
  for (let round = 0; round < 20; round++) {
    calls.length = 0
    const early = await raw(t, w.socket)
    const late = await raw(t, w.socket)
    const first = wire('/order', JSON.stringify({ n: 1, pad: 'y'.repeat(2048) }))
    const cut = first.length - 1024
    early.socket.write(first.slice(0, cut))
    await sleep(5)
    late.socket.write(wire('/order', JSON.stringify({ n: 2 })))
    await until(() => ordered().length === 1)
    early.socket.write(first.slice(cut))
    await until(() => ordered().length === 2)
    assert.deepEqual(ordered(), [2, 1], `round ${String(round)}`)
  }
})

test('stalled, the bridge has no session endpoint: the mod token gets 404, any other 401', async (t) => {
  const w = world(t, `takeover:\n  default_new: maybe\n${FEISHU_SECTION}`)
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'config-invalid')
  assert.equal((await w.send('/sessions/s1/poll')).status, 404)
  assert.equal((await w.send('/hello')).status, 404)
  for (const token of [undefined, 'wrong', ADMIN])
    assert.equal((await post(w.socket, '/sessions/s1/poll', token)).status, 401, String(token))
})

test('install.json gives the mod token: none while it is not there, the new one once it changes and the old one 401, none while it is broken', async (t) => {
  const w = world(t, { on: ['endpointer'] }, FROM_INSTALL)
  await w.start()
  const statusOf = async (token: string): Promise<number> => (await w.send('/sessions/s1/poll', '{}', token)).status
  assert.equal(await statusOf('t1'), 401, 'no install.json: no mod token')
  writeFileSync(w.installFile, JSON.stringify({ token: 't1', configDirs: ['/x'] }))
  assert.equal(await statusOf('t1'), 200)
  assert.equal(await statusOf('t1'), 200)
  writeFileSync(w.installFile, JSON.stringify({ token: 't2', configDirs: ['/x'] }))
  assert.equal(await statusOf('t1'), 401, 'the old token is refused')
  assert.equal(await statusOf('t2'), 200)
  for (const broken of ['{"token":', '{"token":""}', '{"token":7}', '[]', 'null']) {
    writeFileSync(w.installFile, broken)
    assert.equal(await statusOf('t2'), 401, broken)
  }
  rmSync(w.installFile)
  mkdirSync(w.installFile)
  assert.equal(await statusOf('t2'), 401, 'a directory cannot be read as the file')
  rmSync(w.installFile, { recursive: true })
  assert.equal(await statusOf('t2'), 401)
  assert.equal((await post(w.socket, '/admin/status', ADMIN)).status, 200, '/admin/ works without it')
  const install = logLines(w.logFile)
    .filter((line) => String(line['event']).startsWith('install.'))
    .map((line) => [line['event'], field(line['detail'], 'problem') ?? null])
  assert.deepEqual(install, [
    ['install.missing', null],
    ['install.loaded', null],
    ['install.loaded', null],
    ['install.invalid', '不是 JSON'],
    ['install.invalid', '没有 token（非空字符串）'],
    ['install.invalid', '读不了（EISDIR）'],
    ['install.missing', null],
  ])
})

test('a stalled bridge reads install.json all the same', async (t) => {
  const w = world(t, `takeover:\n  default_new: maybe\n${FEISHU_SECTION}`, FROM_INSTALL)
  await w.start()
  assert.equal((await w.send('/sessions/s1/poll', '{}', 't1')).status, 401)
  writeFileSync(w.installFile, JSON.stringify({ token: 't1' }))
  assert.equal((await w.send('/sessions/s1/poll', '{}', 't1')).status, 404)
})

test('a template matches a path segment by segment, a parameter any one non-empty segment, decoded', () => {
  assert.deepEqual(matchTemplate('/sessions/{id}/poll', '/sessions/a%20b/poll'), { id: 'a b' })
  assert.deepEqual(matchTemplate('/a/{x}/{y}', '/a/1/2'), { x: '1', y: '2' })
  assert.deepEqual(matchTemplate('/hello', '/hello'), {})
  for (const path of [
    '/sessions/a/poll/',
    '/sessions/a/pol',
    '/sessions//poll',
    '/sessions/%zz/poll',
    'sessions/a/poll',
  ])
    assert.equal(matchTemplate('/sessions/{id}/poll', path), undefined, path)
  assert.equal(matchTemplate('/{}', '/x'), undefined, 'a segment {} names no parameter, so it is literal')
  assert.deepEqual(matchTemplate('/{}', '/{}'), {})
})
