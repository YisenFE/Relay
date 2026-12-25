// The dispatch queue and the session scopes at the host seam (brief, "在哪里测"; spec §5.2 "调用约定", §5.3, §5.4): the
// bridge started through its one entry, its plugin root pointed at test/fixtures/dispatch-plugins/, events posted
// straight to its dispatch queue and session scopes opened and closed through its port (the core's own events, and
// when it opens and closes them, are tested in test/wiring.test.ts), configuration changes and host notices driven by saving config.yaml, and what reached each plugin read
// from what it wrote to its store, with POST /admin/status.

import assert from 'node:assert/strict'
import { AsyncResource } from 'node:async_hooks'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { host, type InboundChange, OBSERVED_AT, type Session, type SessionUpdate } from '../src/host/contract.ts'
import { DISPATCH_LIMIT_MS, Dispatch } from '../src/host/dispatch.ts'
import { observed } from '../src/host/hooks.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import type { AdminStatus } from '../src/host/server.ts'
import type { SessionScopes } from '../src/host/session-scopes.ts'
import { BREAK } from './fixtures/dispatch-plugins/fragile/index.ts'
import { seen } from './fixtures/dispatch-plugins/hub/index.ts'
import { SLOW_BUILD_MS, SLOW_SESSION } from './fixtures/dispatch-plugins/sessioner/index.ts'
import { PROBE_MS } from './fixtures/dispatch-plugins/prober/index.ts'
import { HANG, HANG_MS } from './fixtures/dispatch-plugins/shifter/index.ts'
import { heard, probe } from './fixtures/heard.ts'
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
  until,
} from './helpers.ts'

const ROOT = fileURLToPath(new URL('fixtures/dispatch-plugins/', import.meta.url))
const ALL = ['fragile', 'hub', 'latecomer', 'listener', 'prober', 'sessioner', 'shifter', 'tap-a', 'tap-b']
const START = '2026-12-09T08:00:00.000Z'

/** What a test sets in config.yaml; the rest is as the defaults. */
interface Settings {
  /** The plugins on; the others of the plugin root are turned off. */
  readonly on: readonly string[]
  readonly defaultNew?: boolean
  readonly allowlist?: readonly string[]
  readonly dirs?: readonly string[]
  /** Adds a key the configuration does not know. */
  readonly extra?: boolean
}

function yaml(settings: Settings): string {
  const off = ALL.filter((name) => !settings.on.includes(name))
  return [
    'takeover:',
    `  default_new: ${String(settings.defaultNew ?? false)}`,
    'security:',
    `  allowlist: ${JSON.stringify(settings.allowlist ?? [])}`,
    'claude:',
    `  config_dirs: ${JSON.stringify(settings.dirs ?? ['~/.claude'])}`,
    ...(settings.extra === true ? ['extra: 1'] : []),
    ...(off.length === 0 ? [] : ['plugins:', ...off.map((name) => `  ${name}: false`)]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

/** A configuration that does not validate: the bridge stalls on it. */
const INVALID = `takeover:\n  default_new: maybe\n${FEISHU_SECTION}`

function world(t: TestContext, settings: Settings | string, corrupt = false) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [ROOT],
    clock,
    tokens: { mod: undefined, admin: () => 'admin' },
    events,
    exit: exits.exit,
  }
  const configFile = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(configFile, typeof settings === 'string' ? settings : yaml(settings))
  if (corrupt) {
    mkdirSync(options.dirs.state, { recursive: true })
    writeFileSync(
      storeFile(options.dirs.state),
      'not an SQLite database, and long enough to be read as a header '.repeat(10),
    )
  }
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const logFile = join(options.dirs.logs, 'bridge.log')
  const lines = (event: string) => logLines(logFile).filter((line) => line['event'] === event)
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
  }
  /** Writes the configuration, has the poll find it (helpers.ts, polled), and lets the debounce run out (test/reload.test.ts). */
  const save = (next: Settings | string): void => {
    writeFileSync(configFile, typeof next === 'string' ? next : yaml(next))
    polled(clock, logFile)
    clock.advance(DEBOUNCE_MS)
  }
  const status = async (): Promise<AdminStatus> => {
    const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
    assert.equal(reply.status, 200)
    const parsed: unknown = JSON.parse(reply.body)
    assert.ok(isStatus(parsed), reply.body)
    return parsed
  }
  /** The rows of `plugin` in the state store, by key, values parsed; through a connection of the test's own. */
  const rows = (plugin: string): Map<string, unknown> => {
    const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
    try {
      const found = db.prepare('SELECT key, value FROM plugin_kv WHERE plugin = ?').all(plugin)
      return new Map(found.map((row) => [String(row['key']), parsedJson(String(row['value']))]))
    } finally {
      db.close()
    }
  }
  return {
    clock,
    exits,
    lines,
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      return made
    },
    save,
    /** Saves `next` and waits until the reload it queued has run and what it sent has been handled. */
    reload: async (next: Settings | string): Promise<void> => {
      save(next)
      await started().idle()
    },
    status,
    rows,
    /** What `plugin` heard, in order. */
    heard: (plugin: string): unknown[] => heard(rows(plugin)),
    /** The host's dispatch queue, once the kernel is made. */
    dispatch: (): Dispatch => {
      const { dispatch } = started()
      assert.ok(dispatch, 'the kernel is made')
      return dispatch
    },
    /** The host's session scopes, once the kernel is made. */
    scopes: (): SessionScopes => {
      const { scopes } = started()
      assert.ok(scopes, 'the kernel is made')
      return scopes
    },
    /** The recent problems, as their events and messages. */
    problems: async (): Promise<string[][]> =>
      (await status()).problems.map((problem) => [problem.event, problem.message]),
  }
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'sessions', 'problems'].every((key) => key in value)
}

function parsedJson(text: string): unknown {
  return JSON.parse(text)
}

/** A session update whose content tells sessioner how long to take; a string content, none. */
function update(uuid: string, content: number | string = 'now'): SessionUpdate {
  return { kind: 'message_chunk', uuid, promptId: 'p1', committed: true, content }
}

/** The host.notice events `plugin` heard, as their kinds. */
function notices(entries: readonly unknown[]): unknown[] {
  return entries
    .filter((entry) => Array.isArray(entry) && entry[0] === 'host.notice')
    .map((entry) => noticeEvent(entry))
}

/** The first argument of a heard entry, the hook's id first. */
function argument(entry: unknown): unknown {
  if (!Array.isArray(entry)) return undefined
  const list: readonly unknown[] = entry
  return list[1]
}

function noticeEvent(entry: unknown): unknown {
  const notice = argument(entry)
  return typeof notice === 'object' && notice !== null && 'event' in notice ? notice.event : undefined
}

/**
 * The host's hooks that the core calls and waits for (tickets 33 and 40; `topic.create`, through the topic port, M5
 * ticket 18), and the session endpoints the socket server calls (ticket 32): in the same host, no observation hooks.
 */
const CALLED = [
  'agent.adapter',
  'card.action',
  'command.chat',
  'command.terminal',
  'inbound.rewrite',
  'inbound.veto',
  'local.endpoint',
  'menu.click',
  'topic.create',
]

/** A session as the core holds it, registered at the start, as session.registered hands it on. */
function registered(sessionId: string): Session {
  return {
    sessionId,
    agent: 'claude-code',
    configDir: '/home/u/.claude',
    cwd: '/w',
    transcriptPath: `/home/u/.claude/projects/w/${sessionId}.jsonl`,
    kind: 'terminal',
    name: null,
    capabilities: [],
    liveness: null,
    detachedSince: null,
    state: null,
    waitingFor: null,
    promptId: null,
    lastSeen: Date.parse(START),
    forgottenAt: null,
    holding: null,
    holdingSince: null,
  }
}

/** Collects the process's unhandled rejections while the test runs. */
function unhandled(t: TestContext): unknown[] {
  const seenRejections: unknown[] = []
  const listener = (reason: unknown): void => {
    seenRejections.push(reason)
  }
  process.on('unhandledRejection', listener)
  t.after(() => {
    process.off('unhandledRejection', listener)
  })
  return seenRejections
}

test('the contract module exports every observation hook spec §5.4 gives the host, beside the hooks the core calls and waits for, and the session scope kind', async (t) => {
  const ids = [
    'binding.changed',
    'config.changed',
    'host.notice',
    'inbound.state',
    'inbound.stuck',
    'session.forgotten',
    'session.liveness',
    'session.moved',
    'session.registered',
    'session.renamed',
    'session.state',
    'session.update',
    'takeover.changed',
    'turn.completed',
  ]
  assert.deepEqual(Object.keys(OBSERVED_AT).toSorted(), ids)
  const members = new Map(Object.values(host.members).map((member) => [member.id, member.type]))
  assert.deepEqual(
    [...members].toSorted(([a], [b]) => a.localeCompare(b)),
    [...ids, ...CALLED]
      .map((id) => [id, 'hook'])
      .concat([['session', 'scope']])
      .toSorted(([a = ''], [b = '']) => a.localeCompare(b)),
  )
  assert.equal(OBSERVED_AT['inbound.state'], 'either')
  assert.equal(OBSERVED_AT['session.update'], 'session')
  assert.equal(OBSERVED_AT['host.notice'], 'root')
  const w = world(t, { on: [] })
  const bridge = await w.start()
  const hooks = bridge.kernel?.explain().hooks.filter((h) => h.owner === '#host' && !CALLED.includes(h.id)) ?? []
  assert.deepEqual(
    hooks.map((h) => [h.id, h.kind, h.errors]).toSorted(([a = ''], [b = '']) => a.localeCompare(b)),
    ids.map((id) => [id, 'parallel', 'report']),
    'each a parallel hook whose errors are reported',
  )
  assert.deepEqual(
    bridge.kernel?.explain().hooks.find((h) => h.id === 'topic.create'),
    { id: 'topic.create', owner: '#host', kind: 'first', keyed: false, errors: 'throw', keys: [] },
    'topic.create: a first hook, not keyed, whose handler’s error goes back to the caller',
  )
})

test("one session's events reach the plugin in order, each after the one before ends; another session and the root do not wait", async (t) => {
  const w = world(t, { on: ['sessioner', 'listener'] })
  await w.start()
  const dispatch = w.dispatch()
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('u1', 3000))
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('u2'))
  dispatch.emit(observed['session.update'], { session: 's2' }, 's2', update('v1'))
  dispatch.emit(observed['session.registered'], 'root', registered('s3'))
  await until(() => w.heard('sessioner').includes('1:s2:v1:start') && w.heard('listener').length === 1)
  await sleep(20)
  assert.deepEqual(
    w
      .heard('sessioner')
      .map(String)
      .toSorted((a, b) => a.localeCompare(b)),
    ['1:s1:u1:start', '1:s2:v1:start'],
    'u2 waits for u1',
  )
  assert.deepEqual(w.heard('listener'), [['session.registered', registered('s3')]])
  assert.ok(w.clock.pending(DISPATCH_LIMIT_MS) > 0, 'u1 runs under its limit')
  w.clock.advance(3000)
  await dispatch.idle()
  assert.deepEqual(
    w.heard('sessioner').filter((entry) => String(entry).startsWith('1:s1')),
    ['1:s1:u1:start', '1:s1:u1:end', '1:s1:u2:start'],
  )
  // Only the limits: the configuration's poll (spec §16.1 "监听") keeps a timer set while the bridge runs.
  assert.equal(w.clock.pending(DISPATCH_LIMIT_MS), 0, 'the limit of each call handled in time is cancelled')
  assert.deepEqual(await w.problems(), [])
})

test('a handler past the 10 s limit: the queue sends the next event, the recent problems get one entry, nothing goes unhandled', async (t) => {
  const rejections = unhandled(t)
  const w = world(t, { on: ['sessioner'] })
  await w.start()
  const dispatch = w.dispatch()
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('slow', 15_000))
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('next'))
  await until(() => w.heard('sessioner').includes('1:s1:slow:start'))
  w.clock.advance(DISPATCH_LIMIT_MS - 1)
  await sleep(20)
  assert.deepEqual(w.heard('sessioner'), ['1:s1:slow:start'], 'not before the limit')
  w.clock.advance(1)
  await until(() => w.heard('sessioner').includes('1:s1:next:start'))
  assert.deepEqual(w.heard('sessioner'), ['1:s1:slow:start', '1:s1:slow:aborted', '1:s1:next:start'])
  assert.deepEqual(await w.problems(), [
    [
      'dispatch.refused',
      '观察钩子 session.update 在 会话 s1 的作用域 上的一次调用超过 10 秒没有处理完，插件 sessioner 在处理；接着发下一个',
    ],
  ])
  const [line] = w.lines('dispatch.refused')
  assert.equal(line?.['level'], 'warn')
  assert.deepEqual(line['detail'], {
    message: (await w.problems())[0]?.[1],
    hook: 'session.update',
    scope: 's1',
    plugin: 'sessioner',
    code: 'TIMEOUT',
  })
  assert.deepEqual(
    w.rows('sessioner').get('reason:s1'),
    { code: 'TIMEOUT', scope: 'root/session:s1' },
    'the handler’s signal aborts with a TIMEOUT that names the session’s scope',
  )
  await sleep(20)
  assert.deepEqual(rejections, [])
})

test('a call an upgrade aborts after its drain: the queue goes on, to the new version, and records it', async (t) => {
  const rejections = unhandled(t)
  const w = world(t, { on: ['sessioner'] })
  const bridge = await w.start()
  const dispatch = w.dispatch()
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('held', 600_000))
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('after'))
  await until(() => w.heard('sessioner').includes('1:s1:held:start'))
  w.save({ on: ['sessioner'], allowlist: ['someone'] })
  await bridge.idle()
  assert.deepEqual(w.heard('sessioner'), ['1:s1:held:start', '1:s1:held:aborted', '2:s1:after:start'])
  const [problem] = await w.problems()
  assert.equal(problem?.[0], 'dispatch.refused')
  assert.match(
    problem[1] ?? '',
    /^观察钩子 session\.update 在 会话 s1 的作用域 上的一次调用被拒绝（ABORTED，插件 sessioner 在处理）：/,
  )
  assert.deepEqual(rejections, [])
})

test("a plugin's own observation hook does not go through the queue: the queue refuses it, and the kernel refuses the host", async (t) => {
  const w = world(t, { on: ['hub', 'listener'] })
  const bridge = await w.start()
  const dispatch = w.dispatch()
  assert.throws(() => {
    dispatch.emit(seen, 'root', 's1')
  }, /the dispatch queue sends only the host's observation hooks, not hub\/seen/)
  await assert.rejects(bridge.kernel?.root.call(seen, 's1') ?? Promise.resolve(), (error: unknown) => {
    assert.ok(error instanceof KernelError)
    assert.equal(error.code, 'NOT_OWNER')
    return true
  })
  assert.throws(() => {
    dispatch.emit(observed['session.update'], 'root', 's1', update('u'))
  }, /session\.update is called on the session scope, not on the root scope/)
  assert.throws(() => {
    dispatch.emit(observed['host.notice'], { session: 's1' }, { time: START, event: 'x', message: 'y' })
  }, /host\.notice is called on the root scope, not on the session scope/)
  await dispatch.idle()
  assert.deepEqual(w.heard('listener'), [])
})

test('inbound.state is sent on the root or on a session; a tap at the root hears both, and session hooks too', async (t) => {
  const w = world(t, { on: ['listener'] })
  await w.start()
  const dispatch = w.dispatch()
  const change: InboundChange = {
    key: 'm1',
    sessionId: null,
    state: 'awaiting_pick',
    attempt: 1,
    reason: null,
    replay: false,
  }
  dispatch.emit(observed['inbound.state'], 'root', change)
  dispatch.emit(observed['inbound.state'], { session: 's1' }, { ...change, sessionId: 's1', state: 'queued' })
  dispatch.emit(observed['session.liveness'], { session: 's1' }, 's1', 'attached')
  await dispatch.idle()
  assert.deepEqual(w.heard('listener'), [
    ['inbound.state', change],
    ['inbound.state', { ...change, sessionId: 's1', state: 'queued' }],
    ['session.liveness', 's1', 'attached'],
  ])
})

test('an upgrade: an event sent before its commit reaches the old version, one sent after reaches the new', async (t) => {
  const w = world(t, { on: ['shifter'] })
  const bridge = await w.start()
  const dispatch = w.dispatch()
  w.save({ on: ['shifter'], defaultNew: true, dirs: [HANG] })
  await until(() => w.lines('shifter.waiting').length === 1)
  dispatch.emit(observed['session.forgotten'], 'root', 'before')
  await dispatch.idle()
  assert.deepEqual(w.heard('shifter'), ['1:before'], 'staged, not committed: the old version')
  w.clock.advance(HANG_MS)
  await bridge.idle()
  assert.equal(w.rows('shifter').get('setups'), 2, 'committed')
  dispatch.emit(observed['session.forgotten'], 'root', 'after')
  await dispatch.idle()
  assert.deepEqual(w.heard('shifter'), ['1:before', '2:after'])
})

test('opening one session twice at once opens it once, with no CONFLICT; closed and opened again, its fragments are built again', async (t) => {
  const w = world(t, { on: ['sessioner'] })
  await w.start()
  const scopes = w.scopes()
  const [first, second] = await Promise.all([scopes.open('s1'), scopes.open('s1')])
  assert.equal(first, second, 'the second open is given the scope the first opened')
  assert.equal(first.path, 'root/session:s1')
  assert.equal(w.rows('sessioner').get('builds:s1'), 1)
  assert.equal((await w.status()).sessions?.scopes, 1)
  await scopes.open('s2')
  assert.equal((await w.status()).sessions?.scopes, 2)
  await Promise.all([scopes.close('s1'), scopes.close('s1')])
  assert.equal((await w.status()).sessions?.scopes, 1)
  const [reopened] = await Promise.all([scopes.open('s1'), scopes.close('s2'), scopes.open('s2'), scopes.close('s2')])
  assert.notEqual(reopened, first, 'a new scope')
  assert.equal(w.rows('sessioner').get('builds:s1'), 2, 'its fragment built again')
  assert.equal(w.rows('sessioner').get('builds:s2'), 2, 's2 was opened, closed, opened and closed in turn')
  assert.equal((await w.status()).sessions?.scopes, 1)
  assert.deepEqual(await w.problems(), [])
})

test('an open asked while the one before it still builds waits for it and is given its scope, though a close of that session came first', async (t) => {
  const w = world(t, { on: ['sessioner'] })
  await w.start()
  const scopes = w.scopes()
  const closing = scopes.close(SLOW_SESSION)
  const opening = scopes.open(SLOW_SESSION)
  await until(() => w.rows('sessioner').get(`builds:${SLOW_SESSION}`) === 1)
  const again = scopes.open(SLOW_SESSION)
  w.clock.advance(SLOW_BUILD_MS)
  await closing
  const [first, second] = await Promise.all([opening, again])
  assert.equal(second, first, 'the second open is given the scope the first opened, with no CONFLICT')
  assert.equal(w.rows('sessioner').get(`builds:${SLOW_SESSION}`), 1)
  assert.equal((await w.status()).sessions?.scopes, 1)
  assert.deepEqual(await w.problems(), [])
})

test('the queue opens a session scope before it sends there; an event after a close opens it again', async (t) => {
  const w = world(t, { on: ['sessioner'] })
  await w.start()
  const dispatch = w.dispatch()
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('u1'))
  await dispatch.idle()
  assert.equal((await w.status()).sessions?.scopes, 1)
  await w.scopes().close('s1')
  assert.equal((await w.status()).sessions?.scopes, 0)
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('u2'))
  await dispatch.idle()
  assert.deepEqual(w.heard('sessioner'), ['1:s1:u1:start', '1:s1:u2:start'])
  assert.equal(w.rows('sessioner').get('builds:s1'), 2)
})

test('a reload that upgrades a plugin sends config.changed with the sections that changed; the start and a refused reload send none', async (t) => {
  const w = world(t, { on: ['listener', 'shifter', 'fragile'] })
  await w.start()
  await w.reload({ on: ['listener', 'shifter', 'fragile'], defaultNew: true })
  assert.equal(w.rows('shifter').get('setups'), 2, 'shifter upgraded')
  const changed = [['config.changed', { takeover: { default_new: true } }]]
  assert.deepEqual(
    w.heard('listener').filter((entry) => Array.isArray(entry) && entry[0] === 'config.changed'),
    changed,
  )
  await w.reload({ on: ['listener', 'shifter', 'fragile'], defaultNew: true, allowlist: [BREAK] })
  assert.match((await w.status()).config.rejected?.message ?? '', /^配置没有生效/)
  assert.deepEqual(
    w.heard('listener').filter((entry) => Array.isArray(entry) && entry[0] === 'config.changed'),
    changed,
    'not in effect: no config.changed',
  )
  await w.reload(
    `${yaml({ on: ['listener', 'shifter', 'fragile'], defaultNew: true })}# a comment changes no section\n`,
  )
  assert.deepEqual(
    w.heard('listener').filter((entry) => Array.isArray(entry) && entry[0] === 'config.changed'),
    changed,
    'a reload that changes no section sends none',
  )
  await w.reload({ on: ['listener', 'fragile'], defaultNew: true })
  assert.deepEqual(
    w.heard('listener').filter((entry) => Array.isArray(entry) && entry[0] === 'config.changed'),
    [
      ...changed,
      [
        'config.changed',
        {
          plugins: {
            latecomer: false,
            prober: false,
            sessioner: false,
            shifter: false,
            'tap-a': false,
            'tap-b': false,
            hub: false,
          },
        },
      ],
    ],
    'only plugins changed since the configuration in effect',
  )
})

test('a reload not in effect, an unknown key and a clash each reach a plugin on host.notice once, and the log and status as before', async (t) => {
  const w = world(t, { on: ['listener', 'fragile', 'hub', 'tap-a'] })
  await w.start()
  assert.deepEqual(notices(w.heard('listener')), [], 'nothing to tell at the start')
  await w.reload({ on: ['listener', 'fragile', 'hub', 'tap-a'], allowlist: [BREAK] })
  await w.reload({ on: ['listener', 'fragile', 'hub', 'tap-a'], extra: true })
  await w.reload({ on: ['listener', 'fragile', 'hub', 'tap-a', 'tap-b'], extra: true })
  assert.deepEqual(notices(w.heard('listener')), ['config.rejected', 'config.unknown-key', 'plugin.key-clash'])
  const problems = await w.problems()
  assert.deepEqual(
    problems.map(([event]) => event),
    ['config.rejected', 'config.unknown-key', 'plugin.key-clash'],
  )
  const told = w.heard('listener').filter((entry) => Array.isArray(entry) && entry[0] === 'host.notice')
  assert.deepEqual(
    told.map((entry) => argument(entry)),
    (await w.status()).problems,
    'the same time, event and message as the status',
  )
  assert.equal(w.lines('config.unknown-key').length, 1)
})

test("the start's host notices reach the plugins once, after they are installed and checked; a plugin turned on later hears none", async (t) => {
  const w = world(t, { on: ['listener', 'hub', 'tap-a', 'tap-b'], extra: true }, true)
  const bridge = await w.start()
  await bridge.idle()
  assert.deepEqual(notices(w.heard('listener')), ['store.rebuilt', 'config.unknown-key', 'plugin.key-clash'])
  await w.reload({ on: ['listener', 'latecomer', 'hub', 'tap-a', 'tap-b'], extra: true })
  assert.equal(bridge.kernel?.explain().plugins.find((p) => p.name === 'latecomer')?.state, 'active')
  assert.deepEqual(notices(w.heard('latecomer')), [])
  assert.deepEqual(notices(w.heard('listener')), ['store.rebuilt', 'config.unknown-key', 'plugin.key-clash'], 'once')
})

test('the notices held while the configuration stalled the bridge reach the plugins once it goes on and they are installed', async (t) => {
  const w = world(t, INVALID, true)
  const bridge = await w.start()
  assert.equal(bridge.stalled?.reason, 'config-invalid')
  w.save({ on: ['listener'], extra: true })
  await until(() => w.lines('bridge.resumed').length === 1)
  await bridge.idle()
  assert.deepEqual(notices(w.heard('listener')), ['store.rebuilt', 'config.unknown-key'])
  assert.deepEqual(
    (await w.problems()).map(([event]) => event),
    ['store.rebuilt', 'config.unknown-key'],
  )
})

test('an event posted from inside a setup reaches handlers outside that use(): a lifecycle operation they ask for waits, not REENTRANT', async (t) => {
  const w = world(t, { on: ['listener'] })
  const bridge = await w.start()
  const dispatch = w.dispatch()
  const { kernel } = bridge
  assert.ok(kernel)
  let asked: Promise<unknown> | undefined
  probe.setup = () => {
    dispatch.emit(observed['session.forgotten'], 'root', 'from-setup')
  }
  probe.heard = () => {
    asked = kernel.disable('nobody').then(
      () => 'done',
      (error: unknown) => (error instanceof KernelError ? error.code : error),
    )
  }
  atEnd(t, () => {
    probe.setup = undefined
    probe.heard = undefined
  })
  w.save({ on: ['listener', 'prober'] })
  await until(() => asked !== undefined)
  probe.heard = undefined
  w.clock.advance(PROBE_MS)
  await bridge.idle()
  assert.equal(await asked, 'UNKNOWN_PLUGIN', 'it waited for the use() and then ran: not REENTRANT')
})

test('stopping aborts the calls in flight without recording them, and sends nothing queued behind them', async (t) => {
  const w = world(t, { on: ['sessioner'] })
  const bridge = await w.start()
  const dispatch = w.dispatch()
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('held', 600_000))
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('behind'))
  await until(() => w.heard('sessioner').includes('1:s1:held:start'))
  const exit = w.exits.next()
  await bridge.stop('SIGTERM')
  assert.equal(await exit, 0)
  assert.deepEqual(w.heard('sessioner'), ['1:s1:held:start', '1:s1:held:aborted'])
  // Aborted by stopping, with its plain Error, before the kernel's drain ran out: the drain aborts with ABORTED, which
  // the fixture keeps. Checked so, not by the time, which a loaded machine stretches past the drain (ticket 52).
  assert.equal(w.rows('sessioner').get('reason:s1'), undefined, 'no drain to wait for: the call was aborted at once')
  assert.deepEqual(w.lines('dispatch.refused'), [])
  dispatch.emit(observed['session.update'], { session: 's1' }, 's1', update('late'))
  await dispatch.idle()
  assert.deepEqual(w.heard('sessioner'), ['1:s1:held:start', '1:s1:held:aborted'], 'nothing is sent once it stopped')
})

test('once a session drains, an error of the host from what then runs is a fault; a rejection of the kernel is dropped', async () => {
  // The queue alone: what runs once the queue drains is the bridge's close of the session's scope, which gives neither
  // through the real kernel, so the parts the queue does not touch for it are left out.
  const faults: unknown[] = []
  const dispatch = new Dispatch({
    root: {} as never,
    scopes: {} as never,
    problems: {} as never,
    clock: new FakeClock(),
    resource: new AsyncResource('test'),
    fault: (error) => faults.push(error),
  })
  const bug = new Error('a bug of the host')
  dispatch.whenDrained('s1', () => Promise.reject(bug))
  dispatch.whenDrained('s2', () =>
    Promise.reject(new KernelError('SCOPE_CLOSED', 'the scope is closed', { phase: 'call' })),
  )
  await dispatch.idle()
  assert.deepEqual(faults, [bug])
})
