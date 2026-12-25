// The core joined to the host's extension points at the host seam (brief, "在哪里测"; spec §5.2 "调用约定", §5.3, §5.4,
// §4.4 "适配插件不在或还没报上会话时"): the bridge started through its one entry, its plugin root pointed at
// test/fixtures/wiring-plugins/, the core's actions driven as a plugin drives them (the fake adapter's services,
// test/fixtures/wired.ts), and what reached the plugins read from what the observer wrote to its store, with POST
// /admin/status and the log. Most tests bind a topic by writing its row into the store, as they did before M5 made
// topics; those of the topic port (M5 ticket 18, spec §4.3 "M5 的改动") have the fixture `maker` answer
// `topic.create`, as the test says.

import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { WAITS } from '../src/core/waits.ts'
import { Adapters } from '../src/host/adapters.ts'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import { RETRY_MS, REPEAT_MS } from '../src/host/fault.ts'
import {
  agentAdapter,
  type Inbound,
  type Message,
  type Registration,
  type SessionUpdate,
  type SpawnForm,
  type Thread,
  topicCreate,
} from '../src/host/contract.ts'
import { INSTALL_FILE } from '../src/host/install-file.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import type { AdminStatus } from '../src/host/server.ts'
import { NO_TOPIC_MAKER } from '../src/host/topics.ts'
import { breakers } from './fixtures/faults.ts'
import { heard } from './fixtures/heard.ts'
import { ADAPTER_BREAKS } from './fixtures/wiring-plugins/adapter/index.ts'
import { CLICKED } from './fixtures/wiring-plugins/clicker/index.ts'
import { BREAK } from './fixtures/wiring-plugins/scoped/index.ts'
import { topicOf, type Via, WIRED_AGENT, wired } from './fixtures/wired.ts'
import {
  APP_ID,
  Exits,
  FakeClock,
  fakeEvents,
  logLines,
  polled,
  post,
  scratch,
  standIn,
  stopAtEnd,
  until,
} from './helpers.ts'

const ROOT = fileURLToPath(new URL('fixtures/wiring-plugins/', import.meta.url))
const ALL = ['adapter', 'clicker', 'leaner', 'maker', 'observer', 'prop', 'reader', 'scoped']
const SENDER = 'ou_allowed'

/** What a test sets in config.yaml: the plugins on (the others turned off), and claude.config_dirs. */
interface Settings {
  readonly on: readonly string[]
  readonly dirs?: readonly string[]
}

function yaml(settings: Settings): string {
  const off = ALL.filter((name) => !settings.on.includes(name))
  return [
    'security:',
    `  allowlist: ${JSON.stringify([SENDER])}`,
    '  dirs: [/]',
    'claude:',
    `  config_dirs: ${JSON.stringify(settings.dirs ?? ['~/.claude'])}`,
    ...(off.length === 0 ? [] : ['plugins:', ...off.map((name) => `  ${name}: false`)]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

/**
 * A bridge on the wiring fixtures, not started yet. With `linked`, its plugin root is one of the test's own that holds a
 * stand-in for each of those fixtures' directories (helpers.ts, standIn), so that the test can delete one.
 */
function world(t: TestContext, settings: Settings, linked?: readonly string[]) {
  const dir = scratch(t, '/s/run/bridge.sock')
  const pluginRoot = linked === undefined ? ROOT : join(dir, 'p')
  for (const name of linked ?? []) {
    mkdirSync(pluginRoot, { recursive: true })
    standIn(pluginRoot, join(ROOT, name))
  }
  const clock = new FakeClock()
  const events = fakeEvents()
  const exits = new Exits()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: [pluginRoot],
    clock,
    tokens: { mod: undefined, admin: () => 'admin' },
    events,
    exit: exits.exit,
  }
  const configFile = join(options.dirs.config, 'config.yaml')
  wired.found = new Map()
  wired.launches = []
  wired.making = topicOf
  wired.asked = []
  wired.installed = new Map()
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(configFile, yaml(settings))
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const logFile = join(options.dirs.logs, 'bridge.log')
  const lines = (event: string) => logLines(logFile).filter((line) => line['event'] === event)
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
  }
  /** Writes the configuration, has the poll find it (helpers.ts, polled), lets the debounce run out, and waits for the reload. */
  const reload = async (next: Settings): Promise<void> => {
    writeFileSync(configFile, yaml(next))
    polled(clock, logFile)
    clock.advance(DEBOUNCE_MS)
    await started().idle()
  }
  /** Runs `sql` on the state store through a connection of the test's own. */
  const write = (sql: string, ...values: string[]): void => {
    const db = new DatabaseSync(storeFile(options.dirs.state))
    try {
      db.prepare(sql).run(...values)
    } finally {
      db.close()
    }
  }
  /** The rows of `plugin` in the state store, by key, values parsed; through a connection of the test's own. */
  const rows = (plugin: string): Map<string, unknown> => {
    const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
    try {
      const found = db.prepare('SELECT key, value FROM plugin_kv WHERE plugin = ?').all(plugin)
      return new Map(found.map((row) => [String(row['key']), parsed(String(row['value']))]))
    } finally {
      db.close()
    }
  }
  const status = async (): Promise<AdminStatus> => {
    const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
    assert.equal(reply.status, 200)
    const body: unknown = JSON.parse(reply.body)
    assert.ok(isStatus(body), reply.body)
    return body
  }
  return {
    clock,
    exits,
    lines,
    pluginRoot,
    /** install.json in the configuration directory, where `feishu-cc install` writes it (spec §3.3). */
    installFile: join(options.dirs.config, INSTALL_FILE),
    /** What the core was told of the fake adapter's agent kind, running or not, in order, across restarts. */
    told: (): unknown[] => lines('core.adapter-changed').map((line) => line['detail']),
    /** Moves the clock `ms` on and waits until what that queued has run. */
    walk: async (ms: number): Promise<void> => {
      clock.advance(ms)
      await started().idle()
    },
    /** Has the fake adapter throw from its own timer, hands what it threw to the bridge as uncaught, and waits. */
    fault: async (): Promise<void> => {
      const make = breakers.get('adapter')
      assert.ok(make, 'the fake adapter is set up')
      make(0)
      const thrown = thrownBy(() => {
        clock.advance(0)
      })
      assert.ok(thrown instanceof Error && thrown.message === ADAPTER_BREAKS, String(thrown))
      events.emit('uncaughtException', thrown)
      await started().idle()
    },
    /** The kernel's state of `plugin`. */
    state: (plugin: string): string | undefined =>
      started()
        .kernel?.explain()
        .plugins.find((p) => p.name === plugin)?.state,
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      return made
    },
    idle: async (): Promise<void> => started().idle(),
    reload,
    /** Writes the configuration only: what the next start reads. */
    configure: (next: Settings): void => {
      writeFileSync(configFile, yaml(next))
    },
    status,
    /** How many session scopes are open, as POST /admin/status says, once everything queued has run. */
    scopes: async (): Promise<number> => {
      await started().idle()
      const { sessions } = await status()
      assert.ok(sessions, 'the store is open')
      return sessions.scopes
    },
    /** Binds `sessionId` to the topic `omt_<sessionId>`, as M5's topic-making would; returns the topic. */
    bind: (sessionId: string): string => {
      const topic = `omt_${sessionId}`
      write(
        'INSERT INTO bindings (session_id, chat_id, root_message_id, thread_id) VALUES (?, ?, ?, ?)',
        sessionId,
        'oc_chat',
        `om_root_${sessionId}`,
        topic,
      )
      return topic
    },
    /** How many bindings the store holds, read through a connection of the test's own. */
    bindings: (): unknown => {
      const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
      try {
        return db.prepare('SELECT count(*) AS n FROM bindings').get()?.['n']
      } finally {
        db.close()
      }
    },
    /** Whether the core counts `sessionId` as reported (`sessions.reported`), read from the store. */
    reported: (sessionId: string): unknown => {
      const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
      try {
        return db.prepare('SELECT reported FROM sessions WHERE session_id = ?').get(sessionId)?.['reported']
      } finally {
        db.close()
      }
    },
    /** The state of the message `key` and what it waits for, read from the store. */
    waiting: (key: string): unknown[] => {
      const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
      try {
        const found = db.prepare('SELECT state, waiting_for FROM inbound WHERE key = ?').get(key)
        return [found?.['state'], found?.['waiting_for']]
      } finally {
        db.close()
      }
    },
    /** What the observer heard, in order. */
    heard: (): unknown[] => heard(rows('observer')),
    /** How many times scoped built its fragment in the scope of `sessionId`. */
    builds: (sessionId: string): unknown => rows('scoped').get(`builds:${sessionId}`),
  }
}

function parsed(text: string): unknown {
  return JSON.parse(text)
}

/** What `fn` throws; fails when it throws nothing. */
function thrownBy(fn: () => void): unknown {
  try {
    fn()
  } catch (error) {
    return error
  }
  return assert.fail('nothing was thrown')
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'sessions', 'queue', 'problems'].every((key) => key in value)
}

/** The fake adapter's services, once it is set up. */
function via(): Via {
  assert.ok(wired.via, 'the fake adapter is set up')
  return wired.via
}

function registration(sessionId: string): Registration {
  return {
    sessionId,
    agent: WIRED_AGENT,
    configDir: '/home/u/.claude',
    cwd: '/home/u/project',
    transcriptPath: `/home/u/.claude/projects/p/${sessionId}.jsonl`,
    kind: 'terminal',
    name: null,
    capabilities: [],
  }
}

/** Registers `sessionId` attached and taken over, and binds its topic; returns the topic. */
function ready(w: ReturnType<typeof world>, sessionId: string): string {
  via().sessions.upsert(registration(sessionId))
  via().sessions.setLiveness(sessionId, 'attached')
  via().takeover.set(sessionId, true, 'test')
  return w.bind(sessionId)
}

/** A message from SENDER in `threadId`, created now, over a long connection up for a minute: a live one (spec §4.4 step 3). */
function message(w: ReturnType<typeof world>, messageId: string, threadId: string | null): Message {
  const now = w.clock.now()
  return {
    messageId,
    sender: SENDER,
    chatId: 'oc_chat',
    threadId,
    createTime: now,
    connectedAt: now - 60_000,
    text: messageId,
    attachments: [],
  }
}

/** The heard entries of `hook`, each as its arguments. */
function of(entries: readonly unknown[], hook: string): unknown[][] {
  return entries.flatMap((entry) => (Array.isArray(entry) && entry[0] === hook ? [entry.slice(1)] : []))
}

/** The states the heard `inbound.state` entries of `hook` give `key`, as [state, session]. */
function states(entries: readonly unknown[], hook: string, key: string): unknown[][] {
  return of(entries, hook).flatMap(([change]) =>
    typeof change === 'object' &&
    change !== null &&
    'key' in change &&
    change.key === key &&
    'state' in change &&
    'sessionId' in change
      ? [[change.state, change.sessionId]]
      : [],
  )
}

test('a message from received to delivered reaches the subscriber of inbound.state at every change, in order, on its session’s scope; one with no session, on the root', async (t) => {
  const w = world(t, { on: ['adapter', 'observer'] })
  await w.start()
  const topic = ready(w, 's1')
  assert.deepEqual(await via().inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'sent' })
  assert.deepEqual(via().delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  via().delivery.report('om_1~1', { outcome: 'accepted' })
  assert.deepEqual(await via().inbound.claim(message(w, 'om_main', null)), {
    outcome: 'first',
    state: 'awaiting_pick',
  })
  await w.idle()
  const entries = w.heard()
  const path = [
    ['received', null],
    ['sent', 's1'],
    ['submitting', 's1'],
    ['delivered', 's1'],
  ]
  assert.deepEqual(states(entries, 'inbound.state', 'om_1'), path, 'at the root, every change once, in order')
  assert.deepEqual(states(entries, 'session:inbound.state', 'om_1'), path.slice(1), 'in s1’s scope once it is on s1')
  assert.deepEqual(
    states(entries, 'inbound.state', 'om_main'),
    [
      ['received', null],
      ['awaiting_pick', null],
    ],
    'no session: at the root',
  )
  assert.deepEqual(states(entries, 'session:inbound.state', 'om_main'), [], 'and in no session’s scope')
})

test('each event the core’s actions raise reaches the subscriber once they commit, with the core’s record', async (t) => {
  const w = world(t, { on: ['adapter', 'observer'] })
  await w.start()
  ready(w, 's1')
  const update: SessionUpdate = { kind: 'message_chunk', uuid: 'u1', promptId: 'p1', committed: true, content: 'hi' }
  via().sessions.setState('s1', { state: 'busy', waitingFor: null, promptId: 'p1' })
  via().sessions.update('s1', update)
  const ended = { interrupted: false, reason: 'done' }
  via().sessions.setState('s1', { state: 'idle', waitingFor: null, promptId: 'p1', ended })
  via().bindings.unbind('s1')
  via().sessions.forget('s1')
  await w.idle()
  const entries = w.heard()
  const session = of(entries, 'session.registered')[0]?.[0]
  assert.ok(typeof session === 'object' && session !== null && 'sessionId' in session && 'agent' in session)
  assert.deepEqual([session.sessionId, session.agent], ['s1', WIRED_AGENT], 'the session as the core holds it')
  assert.deepEqual(of(entries, 'session.liveness'), [['s1', 'attached']])
  assert.deepEqual(of(entries, 'takeover.changed'), [['s1', true, 'test']])
  assert.deepEqual(of(entries, 'session.state'), [
    ['s1', { state: 'busy', waitingFor: null, promptId: 'p1' }],
    ['s1', { state: 'idle', waitingFor: null, promptId: 'p1' }],
  ])
  assert.deepEqual(of(entries, 'session.update'), [['s1', update]])
  assert.deepEqual(of(entries, 'turn.completed'), [['s1', { promptId: 'p1', ended }]])
  assert.deepEqual(of(entries, 'binding.changed'), [['s1', null]])
  assert.deepEqual(of(entries, 'session.forgotten'), [['s1']])
})

test('inbound.stuck reaches the subscriber on the session’s scope as the session and the command’s key, attempt and time run, once (M6 ticket 23)', async (t) => {
  const w = world(t, { on: ['adapter', 'observer'] })
  await w.start()
  const topic = ready(w, 's1')
  await via().inbound.claim(message(w, 'om_1', topic))
  assert.deepEqual(via().delivery.confirm('om_1~1', 'instance-1', true), { decision: 'execute' })
  via().delivery.stuck('om_1~1', 60_000)
  via().delivery.stuck('om_1~1', 61_000)
  await w.idle()
  assert.deepEqual(of(w.heard(), 'inbound.stuck'), [['s1', { key: 'om_1', attempt: 1, elapsedMs: 60_000 }]])
})

test('session.moved reaches the subscriber at the root as where the process went from and to and whether the topic followed (M6 ticket 21)', async (t) => {
  const w = world(t, { on: ['adapter', 'observer'] })
  await w.start()
  ready(w, 's1')
  via().sessions.upsert(registration('s2'))
  via().sessions.moved({ from: 's1', to: 's2', instances: ['instance-1'] })
  await w.idle()
  assert.deepEqual(of(w.heard(), 'session.moved'), [[{ from: 's1', to: 's2', followed: false }]])
})

test('session scopes open on demand and close when not needed: none at the start, closed when forgotten or detached with nothing open, opened again on the next event', async (t) => {
  const w = world(t, { on: ['adapter', 'observer'] })
  const first = await w.start()
  assert.equal(await w.scopes(), 0)
  const topic = ready(w, 's1')
  assert.equal(await w.scopes(), 1, 'its events opened s1’s scope')
  via().sessions.setLiveness('s1', 'detached')
  assert.equal(await w.scopes(), 0, 'detached, no message open: closed')
  via().sessions.setLiveness('s1', 'attached')
  assert.equal(await w.scopes(), 1, 'opened again')
  await via().inbound.claim(message(w, 'om_1', topic))
  via().sessions.setLiveness('s1', 'detached')
  assert.equal(via().inbound.get('om_1')?.state, 'queued')
  assert.equal(await w.scopes(), 1, 'detached with a message waiting for the resume: kept')
  w.clock.advance(WAITS.resume.limitMs)
  assert.equal(via().inbound.get('om_1')?.state, 'failed')
  assert.equal(await w.scopes(), 0, 'the message failed: closed')
  const other = ready(w, 's2')
  await via().inbound.claim(message(w, 'om_2', other))
  via().sessions.setLiveness('s2', 'detached')
  assert.equal(await w.scopes(), 1)
  via().sessions.forget('s2')
  assert.equal(via().inbound.get('om_2')?.state, 'failed')
  assert.equal(await w.scopes(), 0, 'forgotten: closed once its last events were sent there, not opened again by them')
  via().sessions.upsert(registration('s3'))
  via().sessions.setLiveness('s3', 'attached')
  assert.equal(await w.scopes(), 1)
  await first.stop('SIGTERM')
  await w.start()
  // om_1 and om_2 stand failed with no notice recorded: the start's replay raises their inbound.state on s1's and s2's
  // scopes, opening them, and they close again behind it, s1 detached with nothing open and s2 forgotten.
  assert.equal(await w.scopes(), 0, 'the start keeps no known session’s scope open')
  assert.deepEqual(replayed(w.heard()), [
    ['om_1', 's1'],
    ['om_2', 's2'],
  ])
})

test('the start replays on its session’s scope a message whose notice is missing, which opens that scope, kept open while the session is not idle', async (t) => {
  const w = world(t, { on: ['adapter', 'observer'] })
  const first = await w.start()
  const topic = ready(w, 's1')
  via().takeover.set('s1', false, 'test')
  assert.deepEqual(await via().inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'rejected' })
  await first.stop('SIGTERM')
  await w.start()
  assert.equal(await w.scopes(), 1, 's1, last known attached, needs its scope')
  const replays = of(w.heard(), 'session:inbound.state').filter(([change]) => isReplay(change))
  assert.deepEqual(
    replays.map(([change]) => change),
    [{ key: 'om_1', sessionId: 's1', state: 'rejected', attempt: 1, reason: { code: 'not-taken-over' }, replay: true }],
  )
})

function isReplay(change: unknown): boolean {
  return typeof change === 'object' && change !== null && 'replay' in change && change.replay === true
}

/** The replays heard on a session's scope, as [key, session]. */
function replayed(entries: readonly unknown[]): unknown[][] {
  return of(entries, 'session:inbound.state').flatMap(([change]) =>
    isReplay(change) && typeof change === 'object' && change !== null && 'key' in change && 'sessionId' in change
      ? [[change.key, change.sessionId]]
      : [],
  )
}

test('a session active again before its scope’s close ran keeps its scope: the close is dropped, nothing rebuilt', async (t) => {
  const w = world(t, { on: ['adapter', 'scoped'] })
  await w.start()
  via().sessions.upsert(registration('s1'))
  via().sessions.setLiveness('s1', 'attached')
  assert.equal(await w.scopes(), 1)
  assert.equal(w.builds('s1'), 1)
  via().sessions.setLiveness('s1', 'detached')
  via().sessions.setLiveness('s1', 'attached')
  assert.equal(await w.scopes(), 1)
  assert.equal(w.builds('s1'), 1, 'the close queued behind the detach found an event behind it, and did not run')
  via().sessions.setLiveness('s1', 'detached')
  assert.equal(await w.scopes(), 0)
  via().sessions.setLiveness('s1', 'attached')
  assert.equal(await w.scopes(), 1)
  assert.equal(w.builds('s1'), 2, 'closed, then opened again: built afresh')
})

test('the core hears that the fake adapter runs, stops when the configuration turns it off, runs again when it is turned on, and stops when the fault boundary pauses it', async (t) => {
  const w = world(t, { on: ['adapter'] })
  const bridge = await w.start()
  const told = () => w.lines('core.adapter-changed').map((line) => line['detail'])
  assert.deepEqual(told(), [{ agent: WIRED_AGENT, running: true }])
  const topic = ready(w, 's1')
  assert.equal(w.reported('s1'), 1)
  await w.reload({ on: [] })
  assert.deepEqual(told().slice(1), [{ agent: WIRED_AGENT, running: false }])
  assert.equal(w.reported('s1'), 0, 'the core took it: its session no longer counts as reported')
  wired.found = new Map([['s1', 'attached']])
  await w.reload({ on: ['adapter'] })
  assert.deepEqual(told().slice(2), [{ agent: WIRED_AGENT, running: true }])
  assert.equal(w.reported('s1'), 1, 'reported in its setup() as it was turned on, before the core heard that it runs')
  assert.deepEqual(
    await via().inbound.claim(message(w, 'om_1', topic)),
    { outcome: 'first', state: 'sent' },
    'the core took it: the session is reported again, so its message is handed out, not left waiting for the report',
  )
  await w.reload({ on: ['adapter', 'observer'] })
  assert.equal(told().length, 3, 'a reload that leaves it running tells nothing')
  assert.equal(w.reported('s1'), 1)
  await bridge.suspend('adapter', { kind: 'paused', message: 'the fault boundary paused it' })
  assert.deepEqual(told().slice(3), [{ agent: WIRED_AGENT, running: false }], 'paused by the fault boundary')
  assert.equal(w.reported('s1'), 0)
})

test('a click through the bridge’s entry: the caller of inbound.click gets the CardAnswer the clicker’s handler returned, the very object, unchanged', async (t) => {
  const w = world(t, { on: ['adapter', 'clicker'] })
  await w.start()
  const clicked = await via().inbound.click({
    operator: SENDER,
    cardId: 'om_card',
    action: 'ok',
    value: { action: 'ok' },
  })
  assert.ok(clicked.outcome === 'handled', JSON.stringify(clicked))
  assert.equal(clicked.result, CLICKED)
  assert.deepEqual(clicked.result, {
    toast: { kind: 'success', text: 'taken over' },
    card: { schema: '2.0', body: { elements: [{ tag: 'markdown', content: 'taken over' }] } },
  })
})

test('a card.action handler that throws: the caller gets the error, the log has it, and the plugin is not counted against', async (t) => {
  const w = world(t, { on: ['adapter', 'clicker'] })
  await w.start()
  const click = (action: string) => ({ operator: SENDER, cardId: 'om_card', action, value: null })
  assert.deepEqual(await via().inbound.click(click('ok')), { outcome: 'handled', result: CLICKED })
  assert.deepEqual(await via().inbound.click(click('nobody')), { outcome: 'unhandled' })
  const failed = await via().inbound.click(click('boom'))
  assert.equal(failed.outcome, 'failed')
  await w.idle()
  assert.deepEqual(
    w.lines('core.dispatch-failed').map((line) => line['detail']),
    [{ hook: 'card.action', key: 'boom' }],
  )
  const { plugins, problems } = await w.status()
  assert.deepEqual(
    plugins.filter((plugin) => plugin.name === 'clicker').map((plugin) => [plugin.state, plugin.held]),
    [['active', null]],
  )
  assert.deepEqual(problems, [])
  assert.deepEqual(w.exits.codes, [])
})

test('a reload that fails because a new version cannot be built in a session’s scope names that session, and leaves the scope open', async (t) => {
  const w = world(t, { on: ['adapter', 'scoped'] })
  await w.start()
  via().sessions.upsert(registration('s1'))
  via().sessions.setLiveness('s1', 'attached')
  assert.equal(await w.scopes(), 1)
  await w.reload({ on: ['adapter', 'scoped'], dirs: [BREAK] })
  const { config, problems } = await w.status()
  assert.match(
    config.rejected?.message ?? '',
    /^配置没有生效：在跑的插件换代被内核拒绝（UPGRADE_FAILED）：新版本在会话 s1 的作用域里建不出来/,
  )
  assert.deepEqual(
    problems.filter((problem) => problem.event === 'config.rejected').map((problem) => problem.message),
    [config.rejected?.message],
  )
  assert.equal(await w.scopes(), 1, 'not closed to retry')
})

test('an adapter that reports its sessions in setup() at the start keeps those reports: a message is handed out at once, and one handed out before the restart does not count 30 s', async (t) => {
  const w = world(t, { on: ['adapter'] })
  const first = await w.start()
  const topic = ready(w, 's1')
  assert.deepEqual(await via().inbound.claim(message(w, 'om_before', topic)), { outcome: 'first', state: 'sent' })
  await first.stop('SIGTERM')
  wired.found = new Map([['s1', 'attached']])
  await w.start()
  assert.equal(w.reported('s1'), 1)
  assert.deepEqual(await via().inbound.claim(message(w, 'om_after', topic)), { outcome: 'first', state: 'sent' })
  w.clock.advance(WAITS.report.limitMs)
  await w.idle()
  assert.deepEqual(w.waiting('om_before'), ['sent', null])
  assert.deepEqual(w.waiting('om_after'), ['sent', null])
})

test('an adapter that reports a session detached in setup() at the start: once it runs, what was handed out goes back to queued and the session is resumed through it', async (t) => {
  const w = world(t, { on: ['adapter'] })
  const first = await w.start()
  const topic = ready(w, 's1')
  assert.deepEqual(await via().inbound.claim(message(w, 'om_before', topic)), { outcome: 'first', state: 'sent' })
  await first.stop('SIGTERM')
  wired.found = new Map([['s1', 'detached']])
  await w.start()
  await w.idle()
  assert.deepEqual(w.waiting('om_before'), ['queued', 'resume'], 'the resume reached the adapter, which started it')
})

test('an upgrade: the reports of the generation before stay, and so do those its new generation makes in setup(), before it commits', async (t) => {
  const w = world(t, { on: ['adapter'] })
  const first = await w.start()
  const topic = ready(w, 's1')
  const other = ready(w, 's2')
  await first.stop('SIGTERM')
  wired.found = new Map([['s1', 'attached']])
  await w.start()
  const told = w.lines('core.adapter-changed').length
  assert.equal(w.reported('s2'), 0, 'not reported since the start')
  const before = wired.via
  wired.found = new Map([['s2', 'attached']])
  await w.reload({ on: ['adapter'], dirs: ['~/.claude', '~/.claude-work'] })
  assert.notEqual(wired.via, before, 'a new generation set up')
  assert.equal(w.lines('core.adapter-changed').length, told, 'an upgrade tells the core nothing')
  assert.deepEqual([w.reported('s1'), w.reported('s2')], [1, 1])
  assert.deepEqual(await via().inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'sent' })
  assert.deepEqual(await via().inbound.claim(message(w, 'om_2', other)), { outcome: 'first', state: 'sent' })
})

test('an adapter replaced by another on its agent kind is told as one stopping and one running; one whose kind changed, as the old kind stopping and the new one running', () => {
  const told: string[] = []
  const adapters = new Adapters((agent, running) => {
    told.push(`${agent} ${String(running)}`)
  })
  const tap = (plugin: string, key: string) => ({
    hook: agentAdapter.id,
    plugin,
    order: 'normal' as const,
    scope: 'root',
    key,
  })
  adapters.changed([tap('p', 'claude')])
  adapters.changed([tap('q', 'claude')])
  assert.deepEqual(told.splice(0), ['claude true', 'claude false', 'claude true'])
  adapters.changed([tap('q', 'codex')])
  assert.deepEqual(told.splice(0), ['claude false', 'codex true'])
  adapters.changed([tap('a', 'codex'), tap('q', 'codex')])
  adapters.changed([tap('q', 'codex')])
  assert.deepEqual(told, [], 'a newcomer on its key, listed first, until the check after loading disables it: q stays')
})

test('only a tap of agent.adapter at the root, with a key, names the adapter of an agent kind', () => {
  const told: string[] = []
  const adapters = new Adapters((agent, running) => {
    told.push(`${agent} ${String(running)}`)
  })
  const tap = (hook: string, scope: string, key?: string) => ({
    hook,
    plugin: 'p',
    order: 'normal' as const,
    scope,
    ...(key === undefined ? {} : { key }),
  })
  adapters.changed([
    tap('command.chat', 'root', 'x'),
    tap(agentAdapter.id, 'session', 'y'),
    tap(agentAdapter.id, 'root'),
    tap(agentAdapter.id, 'root', 'claude'),
  ])
  assert.deepEqual(told, ['claude true'])
})

/** The key of the form's first message (spec §4.3 `inbound.claimSpawn`). */
const FORM_KEY = 'spawn:om_form'

/** A form that opens a session of the fake adapter's agent kind, with its first message. */
function form(): SpawnForm {
  return { cardId: 'om_form', messageId: null, path: 'new', agent: WIRED_AGENT, cwd: '/home/u/work', text: 'hello' }
}

/** The form's first message, as the core holds it. */
function formRow(): Inbound {
  const row = via().inbound.get(FORM_KEY)
  assert.ok(row, 'the form’s message is registered')
  return row
}

/**
 * Submits the form, waits until the fake adapter's launch ticket is recorded, and has the new session `sessionId`
 * register with that ticket and say it is attached (spec §4.4 "开会话路径"): the session arrives, and once that commits
 * its topic is asked for.
 */
async function opened(sessionId: string): Promise<void> {
  assert.deepEqual(await via().inbound.claimSpawn(form()), { outcome: 'started', state: 'queued' })
  await until(() => via().inbound.get(FORM_KEY)?.spawn?.progress === 'launched')
  const ticket = formRow().spawn?.ticket
  assert.equal(ticket, `job-${String(wired.launches[0]?.name)}`, 'the ticket the fake adapter gave')
  via().sessions.upsert({ ...registration(sessionId), kind: 'bg', ticket })
  via().sessions.setLiveness(sessionId, 'attached')
}

/** Has the maker hold each topic it is asked for until the test settles it: the settlers, in the order asked. */
function holding(): ((thread: Thread | undefined) => void)[] {
  const held: ((thread: Thread | undefined) => void)[] = []
  wired.making = () =>
    new Promise((resolve) => {
      held.push(resolve)
    })
  return held
}

/** Whether `error` is the rejection of bindings.ensure, through the kernel, because no plugin answers topic.create. */
function noTopicMaker(error: unknown): boolean {
  return error instanceof KernelError && error.cause instanceof Error && error.cause.message === NO_TOPIC_MAKER
}

test('bindings.ensure through the bridge: the plugin that answers topic.create is asked with the session’s id, and the topic it made is bound', async (t) => {
  const w = world(t, { on: ['adapter', 'maker', 'observer'] })
  const bridge = await w.start()
  assert.deepEqual(
    bridge.kernel?.explain().taps.filter((tap) => tap.hook === topicCreate.id),
    [{ hook: 'topic.create', plugin: 'maker', order: 'normal', scope: 'root' }],
    'tapped at the root, with no key',
  )
  via().sessions.upsert(registration('s1'))
  const binding = await via().bindings.ensure('s1')
  assert.deepEqual(binding, { sessionId: 's1', ...topicOf('s1') })
  assert.deepEqual(wired.asked, ['s1'], 'asked once, with the session’s id')
  assert.deepEqual([via().bindings.get('s1'), via().bindings.byThread('omt_s1')], [binding, binding])
  assert.deepEqual(await via().bindings.ensure('s1'), binding)
  assert.deepEqual(wired.asked, ['s1'], 'bound already: the binding is read, and no topic made')
  await w.idle()
  assert.deepEqual(of(w.heard(), 'binding.changed'), [['s1', binding]])
})

test('no plugin taps topic.create: bindings.ensure rejects, 没有插件能建话题, and binds nothing', async (t) => {
  const w = world(t, { on: ['adapter'] })
  await w.start()
  via().sessions.upsert(registration('s1'))
  await assert.rejects(via().bindings.ensure('s1'), noTopicMaker)
  assert.deepEqual([via().bindings.get('s1'), w.bindings()], [undefined, 0])
})

test('the plugin that taps topic.create returns nothing: no plugin answers, so bindings.ensure rejects, 没有插件能建话题, and binds nothing', async (t) => {
  const w = world(t, { on: ['adapter', 'maker'] })
  await w.start()
  wired.making = () => undefined
  await assert.rejects(via().bindings.ensure('s1'), noTopicMaker)
  assert.deepEqual(wired.asked, ['s1'])
  assert.deepEqual([via().bindings.get('s1'), w.bindings()], [undefined, 0])
})

test('the plugin that answers topic.create throws: bindings.ensure rejects with its error as the kernel wrapped it, binds nothing, and the plugin is not counted against', async (t) => {
  const w = world(t, { on: ['adapter', 'maker'] })
  await w.start()
  const broken = new Error('the maker broke')
  wired.making = () => {
    throw broken
  }
  await assert.rejects(via().bindings.ensure('s1'), (error: unknown) => {
    assert.ok(error instanceof KernelError)
    const made = error.cause
    assert.ok(made instanceof KernelError, 'the topic port rejects with the kernel’s error')
    assert.deepEqual([made.code, made.plugin, made.hook, made.cause], ['HANDLER', 'maker', 'topic.create', broken])
    return true
  })
  assert.deepEqual([via().bindings.get('s1'), w.bindings()], [undefined, 0])
  const { plugins, problems } = await w.status()
  assert.deepEqual(
    plugins.filter((plugin) => plugin.name === 'maker').map((plugin) => [plugin.state, plugin.held]),
    [['active', null]],
  )
  assert.deepEqual(problems, [])
  assert.deepEqual(w.exits.codes, [])
})

test('the plugin that answers topic.create turned off while the bridge runs: no plugin answers, 没有插件能建话题; turned on again, it makes topics again', async (t) => {
  const w = world(t, { on: ['adapter', 'maker'] })
  await w.start()
  assert.deepEqual(await via().bindings.ensure('s1'), { sessionId: 's1', ...topicOf('s1') })
  await w.reload({ on: ['adapter'] })
  await assert.rejects(via().bindings.ensure('s2'), noTopicMaker)
  assert.deepEqual([via().bindings.get('s2'), w.bindings()], [undefined, 1])
  await w.reload({ on: ['adapter', 'maker'] })
  assert.deepEqual(await via().bindings.ensure('s2'), { sessionId: 's2', ...topicOf('s2') })
  assert.deepEqual(wired.asked, ['s1', 's2'])
})

test('a form’s session registers with its launch ticket: its topic is made through topic.create once it arrived, and the first message is sent', async (t) => {
  const w = world(t, { on: ['adapter', 'maker'] })
  await w.start()
  const held = holding()
  await opened('s9')
  await until(() => held.length === 1)
  assert.deepEqual(wired.asked, ['s9'], 'asked with the new session’s id')
  const making = formRow()
  assert.deepEqual(
    [making.state, making.waitingFor, making.sessionId, making.spawn?.progress],
    ['queued', 'spawn', 's9', 'arrived'],
    'arrived, its topic being made',
  )
  assert.deepEqual([via().takeover.get('s9')?.enabled, via().bindings.get('s9')], [true, undefined])
  held[0]?.(topicOf('s9'))
  await until(() => via().inbound.get(FORM_KEY)?.state === 'sent')
  assert.deepEqual(via().bindings.get('s9'), { sessionId: 's9', ...topicOf('s9') })
  assert.equal(formRow().spawn?.progress, 'bound')
  assert.deepEqual(
    via()
      .delivery.listable('s9')
      .map((listed) => [listed.key, listed.text]),
    [[FORM_KEY, 'hello']],
  )
})

test('no plugin answers topic.create for a form’s session: its first message fails, topic-failed, 没有插件能建话题; taken over, with no topic', async (t) => {
  const w = world(t, { on: ['adapter'] })
  await w.start()
  await opened('s9')
  await until(() => via().inbound.get(FORM_KEY)?.state === 'failed')
  const failed = formRow()
  assert.deepEqual(
    [failed.reason, failed.sessionId, failed.spawn?.progress],
    [{ code: 'topic-failed', text: NO_TOPIC_MAKER }, 's9', 'arrived'],
  )
  assert.deepEqual([via().takeover.get('s9')?.enabled, via().bindings.get('s9'), w.bindings()], [true, undefined, 0])
  assert.deepEqual(
    w.lines('spawn.topic-failed').map((line) => line['detail']),
    [{ key: FORM_KEY, error: NO_TOPIC_MAKER }],
  )
})

test('the plugin that answers topic.create throws for a form’s session: its first message fails, topic-failed, with the kernel’s words for it', async (t) => {
  const w = world(t, { on: ['adapter', 'maker'] })
  await w.start()
  wired.making = () => {
    throw new Error('the maker broke')
  }
  await opened('s9')
  await until(() => via().inbound.get(FORM_KEY)?.state === 'failed')
  assert.deepEqual(formRow().reason, {
    code: 'topic-failed',
    text: 'maker failed in topic.create @ root: the maker broke',
  })
  assert.equal(w.bindings(), 0)
})

// The factory's installed() (spec §5.2 "工厂收到的东西", §3.3): install.json's configDirs, read again at each call.

/** Writes install.json's text, as `feishu-cc install` would (spec §3.3). */
function install(w: ReturnType<typeof world>, text: string): void {
  writeFileSync(w.installFile, text)
}

/** What installed() gave `plugin` in its setup(), and what it gives now. */
function installs(plugin: string): [readonly string[], readonly string[]] {
  const got = wired.installed.get(plugin)
  assert.ok(got, `${plugin} read installed() in its setup()`)
  return [got.atSetup, got.now()]
}

test('installed() is install.json’s configDirs, read at each call: in setup() and after, for the adapter and a plugin that is none alike; a changed file is read anew', async (t) => {
  const w = world(t, { on: ['adapter', 'reader'] })
  install(w, JSON.stringify({ token: 'mod-token', configDirs: ['/home/u/.claude', '/home/u/.claude-work'] }))
  await w.start()
  const dirs = ['/home/u/.claude', '/home/u/.claude-work']
  assert.deepEqual(installs('adapter'), [dirs, dirs])
  assert.deepEqual(installs('reader'), [dirs, dirs], 'a plugin that is no adapter gets it too')
  install(w, JSON.stringify({ token: 'mod-token', configDirs: ['/home/u/.claude-ng2'] }))
  assert.deepEqual(
    installs('adapter'),
    [dirs, ['/home/u/.claude-ng2']],
    'no restart, no reload: the next call reads it',
  )
  assert.deepEqual(installs('reader')[1], ['/home/u/.claude-ng2'])
})

test('installed() is empty while install.json has no configDirs, or one that is not a list of strings', async (t) => {
  const w = world(t, { on: ['adapter'] })
  install(w, JSON.stringify({ token: 'mod-token' }))
  await w.start()
  assert.deepEqual(installs('adapter'), [[], []])
  for (const configDirs of ['/home/u/.claude', ['/home/u/.claude', 2], null, {}]) {
    install(w, JSON.stringify({ token: 'mod-token', configDirs }))
    assert.deepEqual(installs('adapter')[1], [], JSON.stringify(configDirs))
  }
  install(w, JSON.stringify({ configDirs: ['/home/u/.claude'] }))
  assert.deepEqual(installs('adapter')[1], ['/home/u/.claude'], 'read with no token beside it')
})

test('installed() is empty while install.json is not there; once it is written, the next call has its configDirs', async (t) => {
  const w = world(t, { on: ['adapter'] })
  await w.start()
  assert.deepEqual(installs('adapter'), [[], []])
  install(w, JSON.stringify({ token: 'mod-token', configDirs: ['/home/u/.claude'] }))
  assert.deepEqual(installs('adapter')[1], ['/home/u/.claude'])
  rmSync(w.installFile)
  assert.deepEqual(installs('adapter')[1], [], 'deleted again')
})

test('installed() is empty while install.json is not JSON or cannot be read', async (t) => {
  const w = world(t, { on: ['adapter'] })
  install(w, '{"configDirs": ["/home/u/.claude"]')
  await w.start()
  assert.deepEqual(installs('adapter'), [[], []])
  install(w, '["/home/u/.claude"]')
  assert.deepEqual(installs('adapter')[1], [], 'JSON, but no object')
  rmSync(w.installFile)
  mkdirSync(w.installFile)
  assert.deepEqual(installs('adapter')[1], [], 'a directory where the file should be: it cannot be read')
})

// The four ways an adapter stops or runs again that ticket 54 left untested at the host seam (docs/plan.md M4 "以后再议";
// decision ticket 04 item 6): each holds that what the adapter reported in its setup() counts from when the host says it
// runs, and goes stale only when it stops, as "the core hears that the fake adapter runs, …" above does.

test('an adapter the fault boundary paused: the core hears it stop and its sessions no longer count; the retry a minute later starts it, and what its setup() reported counts from then on', async (t) => {
  const w = world(t, { on: ['adapter'] })
  await w.start()
  const running = { agent: WIRED_AGENT, running: true }
  const stopped = { agent: WIRED_AGENT, running: false }
  const topic = ready(w, 's1')
  assert.equal(w.reported('s1'), 1)
  await w.fault()
  assert.equal(w.state('adapter'), 'disabled')
  assert.deepEqual(w.told(), [running, stopped])
  assert.equal(w.reported('s1'), 0)
  wired.found = new Map([['s1', 'attached']])
  await w.walk(RETRY_MS)
  assert.equal(w.state('adapter'), 'active', 'the retry started it')
  assert.deepEqual(w.told(), [running, stopped, running])
  assert.equal(w.reported('s1'), 1, 'reported in its setup() on the retry, before the core heard that it runs')
  assert.deepEqual(await via().inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'sent' })
})

test('an adapter the fault boundary stops for good: the core hears it stop, and its sessions count no more while it stays stopped; turned off and on, it runs again and its setup() report counts', async (t) => {
  const w = world(t, { on: ['adapter'] })
  await w.start()
  const running = { agent: WIRED_AGENT, running: true }
  const stopped = { agent: WIRED_AGENT, running: false }
  const topic = ready(w, 's1')
  wired.found = new Map([['s1', 'attached']])
  await w.fault()
  await w.walk(RETRY_MS)
  assert.equal(w.reported('s1'), 1)
  await w.fault()
  assert.deepEqual((await w.status()).plugins.find((plugin) => plugin.name === 'adapter')?.held?.kind, 'stopped')
  assert.deepEqual(w.told(), [running, stopped, running, stopped])
  assert.equal(w.reported('s1'), 0)
  await w.walk(REPEAT_MS)
  assert.equal(w.state('adapter'), 'disabled', 'never retried')
  assert.deepEqual(w.told(), [running, stopped, running, stopped])
  assert.equal(w.reported('s1'), 0)
  await w.reload({ on: [] })
  await w.reload({ on: ['adapter'] })
  assert.equal(w.state('adapter'), 'active')
  assert.deepEqual(w.told(), [running, stopped, running, stopped, running])
  assert.equal(w.reported('s1'), 1, 'reported in its setup() as it was turned on')
  assert.deepEqual(await via().inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'sent' })
})

test('an adapter whose plugin directory is deleted runs on until the bridge restarts; then it is not loaded, the core never hears it run, and its sessions do not count', async (t) => {
  const w = world(t, { on: ['adapter'] }, ['adapter'])
  const first = await w.start()
  const running = { agent: WIRED_AGENT, running: true }
  ready(w, 's1')
  rmSync(join(w.pluginRoot, 'adapter'), { recursive: true })
  await w.reload({ on: ['adapter'], dirs: ['~/.claude', '~/.claude-work'] })
  assert.equal(
    w.state('adapter'),
    'active',
    'the loaded object runs on: a reload builds nothing it has no directory for',
  )
  assert.deepEqual(w.told(), [running])
  assert.equal(w.reported('s1'), 1)
  const before = wired.via
  await first.stop('SIGTERM')
  wired.found = new Map([['s1', 'attached']])
  await w.start()
  assert.equal(w.state('adapter'), undefined, 'not loaded')
  assert.deepEqual(w.told(), [running], 'the core of the new run never hears it run')
  assert.equal(w.reported('s1'), 0, 'what it reported in the run before counts no more')
  assert.equal(wired.via, before, 'no setup() of it ran')
})

test('an adapter whose dependency is turned off while it runs is degraded, not inactive: it runs on, keeps its tap, the core hears nothing, and its sessions still count', async (t) => {
  const w = world(t, { on: ['leaner', 'prop'] })
  await w.start()
  const running = { agent: WIRED_AGENT, running: true }
  const topic = ready(w, 's1')
  assert.deepEqual(w.told(), [running])
  await w.reload({ on: ['leaner'] })
  assert.equal(
    w.state('leaner'),
    'degraded',
    'the kernel never tears a dependent down (kernel spec §8.1, "No cascades")',
  )
  assert.deepEqual(w.told(), [running], 'its tap on agent.adapter stays: it has not stopped')
  assert.equal(w.reported('s1'), 1)
  assert.deepEqual(await via().inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'sent' })
})

test('an adapter inactive for a dependency that is not there: the core never hears it run and its sessions do not count; once the dependency is on, the kernel activates it along, and what its setup() reported counts', async (t) => {
  const w = world(t, { on: ['leaner', 'prop'] })
  const first = await w.start()
  const running = { agent: WIRED_AGENT, running: true }
  const topic = ready(w, 's1')
  await first.stop('SIGTERM')
  w.configure({ on: ['leaner'] })
  wired.found = new Map([['s1', 'attached']])
  const before = wired.via
  await w.start()
  assert.equal(w.state('leaner'), 'inactive')
  assert.equal(wired.via, before, 'its setup() has not run')
  assert.deepEqual(w.told(), [running], 'the core of the new run never hears it run')
  assert.equal(w.reported('s1'), 0)
  await w.reload({ on: ['leaner', 'prop'] })
  assert.equal(w.state('leaner'), 'active')
  assert.notEqual(wired.via, before, 'set up as the kernel activated it along with prop')
  assert.deepEqual(w.told(), [running, running])
  assert.equal(w.reported('s1'), 1, 'reported in its setup(), before the core heard that it runs')
  assert.deepEqual(await via().inbound.claim(message(w, 'om_1', topic)), { outcome: 'first', state: 'sent' })
})
