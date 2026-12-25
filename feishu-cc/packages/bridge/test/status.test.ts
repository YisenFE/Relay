// The status summary and the message content in the log at the host seam (brief, "在哪里测"; spec §18): the bridge
// started through its one entry, its plugin root pointed at test/fixtures/status-plugins/. The facts are made as a
// plugin and the process would make them: sessions and messages through the core's services as the fake agent reaches
// them (test/fixtures/status.ts), a fault through the fake source of process events (test/fault.test.ts tells why),
// a clash at the start, a configuration that validates but is not in effect, a call of an observation hook past the
// dispatch queue's limit, a handler that throws, a key the configuration does not know, and a call the core refuses.
// Then POST /admin/status, and what `feishu-cc status` makes of it, are checked against them.

import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import manifest from '../package.json' with { type: 'json' }
import { parseStatus, statusLines } from '../src/cli/cli.ts'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import type { Message, Registration } from '../src/host/contract.ts'
import { DISPATCH_LIMIT_MS } from '../src/host/dispatch.ts'
import { RETRY_MS } from '../src/host/fault.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import type { AdminStatus } from '../src/host/server.ts'
import { breakers } from './fixtures/faults.ts'
import { BREAK } from './fixtures/status-plugins/breaker/index.ts'
import { GRUMBLE } from './fixtures/status-plugins/grumbler/index.ts'
import { PICKY, PICKY_ERROR } from './fixtures/status-plugins/picky/index.ts'
import { type Reached, reached, STATUS_AGENT } from './fixtures/status.ts'
import { APP_ID, Exits, FakeClock, fakeEvents, logLines, polled, post, scratch, stopAtEnd, until } from './helpers.ts'

const ROOT = fileURLToPath(new URL('fixtures/status-plugins/', import.meta.url))
const ALL = ['agent', 'breaker', 'grumbler', 'hub', 'left', 'picky', 'right', 'slow']
const SENDER = 'ou_allowed'
const START = '2026-12-09T08:00:00.000Z'

/** What a test sets in config.yaml. */
interface Settings {
  /** The plugins on; the others of the plugin root are turned off. */
  readonly on: readonly string[]
  readonly allowlist?: readonly string[]
  readonly includeContent?: boolean
  /** Adds a key the configuration does not know. */
  readonly extra?: boolean
}

function yaml(settings: Settings): string {
  const off = ALL.filter((name) => !settings.on.includes(name))
  return [
    'security:',
    `  allowlist: ${JSON.stringify(settings.allowlist ?? [SENDER])}`,
    '  dirs: [/]',
    'log:',
    `  include_content: ${String(settings.includeContent ?? false)}`,
    ...(settings.extra === true ? ['extra: 1'] : []),
    ...(off.length === 0 ? [] : ['plugins:', ...off.map((name) => `  ${name}: false`)]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

function world(t: TestContext, settings: Settings) {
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
  writeFileSync(configFile, yaml(settings))
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const logFile = join(options.dirs.logs, 'bridge.log')
  const lines = (event: string) => logLines(logFile).filter((line) => line['event'] === event)
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
  }
  const answer = async (): Promise<string> => {
    const reply = await post(runFiles(options.dirs.state).socket, '/admin/status', 'admin')
    assert.equal(reply.status, 200)
    return reply.body
  }
  return {
    clock,
    events,
    exits,
    logFile,
    lines,
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      return made
    },
    idle: async (): Promise<void> => started().idle(),
    /** Writes the configuration, has the poll find it (helpers.ts, polled), lets the debounce run out, and waits for the reload. */
    reload: async (next: Settings): Promise<void> => {
      writeFileSync(configFile, yaml(next))
      polled(clock, logFile)
      clock.advance(DEBOUNCE_MS)
      await started().idle()
    },
    /** Makes breaker throw from its own timer and hands what it threw to the bridge as an uncaught exception. */
    fault: async (): Promise<void> => {
      const make = breakers.get('breaker')
      assert.ok(make, 'breaker is set up')
      make(0)
      let thrown: unknown
      try {
        clock.advance(0)
      } catch (error) {
        thrown = error
      }
      assert.ok(thrown instanceof Error && thrown.message === BREAK, String(thrown))
      events.emit('uncaughtException', thrown)
      await started().idle()
    },
    /** POST /admin/status, parsed and checked for its six parts. */
    status: async (): Promise<AdminStatus> => {
      const body: unknown = JSON.parse(await answer())
      assert.ok(isStatus(body))
      return body
    },
    /** What `feishu-cc status` prints of the same answer. */
    text: async (): Promise<string[]> => statusLines(parseStatus(await answer())),
    /** Binds `sessionId` to the topic `omt_<sessionId>`, as M5's topic-making would; returns the topic. */
    bind: (sessionId: string): string => {
      const topic = `omt_${sessionId}`
      const db = new DatabaseSync(storeFile(options.dirs.state))
      try {
        db.prepare('INSERT INTO bindings (session_id, chat_id, root_message_id, thread_id) VALUES (?, ?, ?, ?)').run(
          sessionId,
          'oc_chat',
          `om_root_${sessionId}`,
          topic,
        )
      } finally {
        db.close()
      }
      return topic
    },
    /** How many session scopes the kernel lists. */
    scopes: (): number =>
      started()
        .kernel?.explain()
        .scopes.children.filter((child) => child.kind === 'session').length ?? 0,
    /** The kernel's record of `plugin`. */
    record: (plugin: string) =>
      started()
        .kernel?.explain()
        .plugins.find((p) => p.name === plugin),
  }
}

function isStatus(value: unknown): value is AdminStatus {
  if (typeof value !== 'object' || value === null) return false
  return ['bridge', 'config', 'plugins', 'sessions', 'queue', 'problems'].every((key) => key in value)
}

function via(): Reached {
  assert.ok(reached.via, 'the fake agent is set up')
  return reached.via
}

function registration(sessionId: string): Registration {
  return {
    sessionId,
    agent: STATUS_AGENT,
    configDir: '/home/u/.claude',
    cwd: '/home/u/project',
    transcriptPath: `/home/u/.claude/projects/p/${sessionId}.jsonl`,
    kind: 'terminal',
    name: null,
    capabilities: [],
  }
}

/**
 * A message from the person on the allowlist, in `threadId` (null: the main chat), whose text is `text`: created now,
 * over a long connection up for a minute, so live (spec §4.4 step 3).
 */
function message(w: ReturnType<typeof world>, messageId: string, threadId: string | null, text: string): Message {
  const now = w.clock.now()
  return {
    messageId,
    sender: SENDER,
    chatId: 'oc_chat',
    threadId,
    createTime: now,
    connectedAt: now - 60_000,
    text,
    attachments: [],
  }
}

/** The plugins of a status, by name. */
function byName(status: AdminStatus) {
  return new Map(status.plugins.map((plugin) => [plugin.name, plugin]))
}

/**
 * Makes the facts: sessions in each liveness and one forgotten (whose session.forgotten handler of grumbler throws), a
 * call of an observation hook past the queue's limit, a plugin the fault boundary pauses, a call the core refuses,
 * messages in three states, and a configuration that validates but is not in effect. The start made the clash and the
 * unknown key.
 */
async function makeFacts(w: ReturnType<typeof world>): Promise<void> {
  for (const id of ['s1', 's2', 's3', 's4', 's5']) via().sessions.upsert(registration(id))
  via().sessions.setLiveness('s1', 'attached')
  via().sessions.setLiveness('s2', 'blocked')
  via().sessions.setLiveness('s3', 'detached')
  via().sessions.forget('s5')
  for (const id of ['s1', 's2']) via().takeover.set(id, true, 'test')
  const [t1, t2] = [w.bind('s1'), w.bind('s2')]
  await w.idle()
  // slow waits 20 s on the session scope of s1: once its timer and the queue's limit are set, the clock passes the limit.
  const timers = w.clock.pending()
  via().sessions.update('s1', { kind: 'notice', uuid: 'u1', promptId: 'p1', committed: true, content: 20_000 })
  await until(() => w.clock.pending() >= timers + 2)
  w.clock.advance(DISPATCH_LIMIT_MS)
  await w.idle()
  await w.fault()
  assert.throws(() => via().sessions.setLiveness('nobody', 'attached'), /session nobody is not registered/)
  assert.ok((w.record('core')?.errors ?? 0) > 0, 'the kernel counts the refused call against core')
  assert.deepEqual(await via().inbound.claim(message(w, 'om_1', t1, 'to s1')), { outcome: 'first', state: 'sent' })
  assert.deepEqual(await via().inbound.claim(message(w, 'om_2', t2, 'to s2')), { outcome: 'first', state: 'rejected' })
  assert.deepEqual(await via().inbound.claim(message(w, 'om_3', null, 'to main')), {
    outcome: 'first',
    state: 'awaiting_pick',
  })
  await w.reload({ on: ALL, extra: true, allowlist: [SENDER, PICKY] })
}

/** The plugins part: core as it is despite what the kernel counts against it, the paused one, the clashing ones. */
function checkPlugins(status: AdminStatus): void {
  const plugins = byName(status)
  assert.deepEqual(plugins.get('core'), {
    name: 'core',
    version: manifest.version,
    state: 'active',
    reason: null,
    held: null,
    report: null,
  })
  assert.deepEqual(plugins.get('breaker')?.held, { kind: 'paused', message: BREAK })
  for (const side of ['left', 'right']) assert.equal(plugins.get(side)?.held?.kind, 'clash', side)
  for (const name of ['agent', 'grumbler', 'hub', 'picky', 'slow']) {
    assert.deepEqual([plugins.get(name)?.state, plugins.get(name)?.held], ['active', null], name)
  }
}

/** The recent problems: the host notices, the kernel's onError, the queue's refused call; none blaming core. */
function checkProblems(status: AdminStatus): void {
  const events = status.problems.map((problem) => problem.event)
  assert.deepEqual(events, [
    'config.unknown-key',
    'plugin.key-clash',
    'kernel.error',
    'dispatch.refused',
    'plugin.paused',
    'config.rejected',
  ])
  const said = (event: string): string => status.problems.find((p) => p.event === event)?.message ?? ''
  assert.ok(said('kernel.error').includes(GRUMBLE), said('kernel.error'))
  assert.match(said('dispatch.refused'), /session\.update.*超过 10 秒没有处理完.*slow/)
  assert.ok(!events.some((event) => said(event).includes('core')), 'no problem blames core')
}

const EMPTY_QUEUE = {
  received: 0,
  awaiting_pick: 0,
  queued: 0,
  sent: 0,
  submitting: 0,
  delivered: 0,
  dropped: 0,
  failed: 0,
  unknown: 0,
  rejected: 0,
  discarded: 0,
  handled: 0,
}

test('the status summary has its six parts, each as the facts the test made', async (t) => {
  const w = world(t, { on: ALL, extra: true })
  await w.start()
  await makeFacts(w)
  const status = await w.status()
  assert.deepEqual(status.bridge, { version: manifest.version, pid: process.pid, startedAt: START, stalled: null })
  const rejected = `配置没有生效：插件 picky 的工厂出错：${PICKY_ERROR}；生效的仍是上一份`
  assert.deepEqual(status.config, {
    loadedAt: START,
    pending: null,
    rejected: { readAt: status.config.rejected?.readAt, message: rejected },
    unstarted: null,
  })
  checkPlugins(status)
  assert.ok(w.scopes() > 0, 'the update opened the scope of s1')
  assert.deepEqual(status.sessions, {
    known: 4,
    liveness: { attached: 1, blocked: 1, detached: 1, unknown: 1 },
    scopes: w.scopes(),
  })
  assert.deepEqual(status.queue, { ...EMPTY_QUEUE, awaiting_pick: 1, sent: 1, rejected: 1 })
  checkProblems(status)
  const text = await w.text()
  for (const line of [
    '桥接程序在运行',
    rejected,
    `会话：4 个（attached 1、blocked 1、detached 1、还没报过 1）；开着 ${String(w.scopes())} 个会话作用域`,
    '入站消息：awaiting_pick 1、sent 1、rejected 1',
    '  core：active',
    `  breaker：disabled（被故障边界暂停，等重试：${BREAK}）`,
  ])
    assert.ok(text.includes(line), `${line}\n${text.join('\n')}`)
  assert.ok(
    text.some((line) => line.startsWith('  left：disabled（因为抢键被停用：')),
    text.join('\n'),
  )
})

test('a plugin the fault boundary paused shows as waiting for its retry, and once it faults again, as stopped', async (t) => {
  const w = world(t, { on: ['breaker'] })
  await w.start()
  await w.fault()
  assert.deepEqual(byName(await w.status()).get('breaker')?.held, { kind: 'paused', message: BREAK })
  w.clock.advance(RETRY_MS)
  await w.idle()
  assert.equal(byName(await w.status()).get('breaker')?.held, null)
  await w.fault()
  assert.equal(byName(await w.status()).get('breaker')?.held?.kind, 'stopped')
  assert.ok(
    (await w.text()).some((line) => line.startsWith('  breaker：disabled（被故障边界一直停用：')),
    'status says it is stopped for good',
  )
})

test("a message's text is in the log only while log.include_content is true", async (t) => {
  const w = world(t, { on: ['agent'] })
  await w.start()
  via().sessions.upsert(registration('s1'))
  via().sessions.setLiveness('s1', 'attached')
  via().takeover.set('s1', true, 'test')
  const topic = w.bind('s1')
  const hidden = 'a secret the log must not keep'
  await via().inbound.claim(message(w, 'om_1', topic, hidden))
  const [first] = w.lines('inbound.claimed')
  assert.deepEqual(first?.['detail'], { key: 'om_1', threadId: topic, state: 'sent' })
  assert.equal(readFileSync(w.logFile, 'utf8').includes(hidden), false, 'the text is nowhere in the log')
  await w.reload({ on: ['agent'], includeContent: true })
  const shown = 'a text the log may keep'
  await via().inbound.claim(message(w, 'om_2', topic, shown))
  const [, second] = w.lines('inbound.claimed')
  assert.deepEqual(second?.['detail'], { key: 'om_2', threadId: topic, state: 'sent', text: shown })
  await w.reload({ on: ['agent'] })
  await via().inbound.claim(message(w, 'om_3', topic, hidden))
  assert.equal(readFileSync(w.logFile, 'utf8').includes(hidden), false, 'turned off again, the text is not logged')
})
