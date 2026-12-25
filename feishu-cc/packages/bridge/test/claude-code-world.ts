// The `claude-code` plugin's world at the host seam (brief seam 1; spec §7.2 "适配插件的结构和测试"): the bridge started
// through its one entry with test/fixtures/claude-code-plugins/ as its plugin root, whose `claude-code` fixture is the
// plugin's constructor on the fake machine (test/fixtures/machine.ts), beside `reach`, the test's hand on the core
// (test/fixtures/reached.ts). Driven by the mod's requests over the socket with the mod's token, by the core's services
// as a plugin calls them, by saving config.yaml, and by the fake clock; watched through the answers, the plugin's
// store, the core's services, the log and the kernel. Later tickets add what they drive and watch here.

import assert from 'node:assert/strict'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { leavePath, type Registration, SESSIONS_PATH } from '@feishu-cc/mod/protocol'
import { Bridge, type BridgeOptions, startBridge } from '../src/host/bridge.ts'
import { DEBOUNCE_MS } from '../src/host/config-file.ts'
import {
  type AdapterAnswer,
  type AdapterRequest,
  agentAdapter,
  type InboundChange,
  type Message,
  type SessionMoved,
} from '../src/host/contract.ts'
import { runFiles, storeFile } from '../src/host/paths.ts'
import { machine } from './fixtures/machine.ts'
import { reached, type Stated } from './fixtures/reached.ts'
import { transcripts } from './fixtures/transcript-files.ts'
import type { Via } from './fixtures/wired.ts'
import { APP_ID, Exits, FakeClock, fakeEvents, logLines, polled, post, scratch, standIn, stopAtEnd } from './helpers.ts'
import { TopicLinks } from './topic-link.ts'

/** The plugin root of the `claude-code` fixture and `reach`. */
export const ROOT = fileURLToPath(new URL('fixtures/claude-code-plugins/', import.meta.url))

/** The `claude-code` plugin itself, on its real ports. */
const REAL = fileURLToPath(new URL('../src/plugins/claude-code/', import.meta.url))

/**
 * A plugin root `<dir>/p` that holds the `claude-code` plugin on its real ports and, beside it, the fixtures of ROOT
 * named in `fixtures`, each a stand-in (helpers.ts, standIn), so that the test runs as well under mutator.
 */
export function realRoot(dir: string, fixtures: readonly string[]): string {
  const root = join(dir, 'p')
  mkdirSync(root)
  standIn(root, REAL)
  for (const name of fixtures) standIn(root, join(ROOT, name))
  return root
}

/** The installation's mod token the bridge takes. */
export const MOD_TOKEN = 'mod-token'

/** The one person the configuration allows (security.allowlist). */
export const SENDER = 'ou_allowed'

/** The config dir the mod registers from, by default. */
export const CONFIG_DIR = '/u/.claude'

/**
 * What a test sets in config.yaml: claude.config_dirs, the default one when it says nothing, claude.command, and the
 * plugins turned off; and in install.json, the config dirs the mod was installed into (none when it says nothing).
 */
export interface Settings {
  readonly dirs?: readonly string[]
  /** claude.command, not written when absent. */
  readonly command?: readonly string[]
  readonly off?: readonly string[]
  /** takeover.default_new, not written when absent. */
  readonly defaultNew?: boolean
  /** security.dirs: every directory by default. */
  readonly admitted?: readonly string[]
  /** reminder.reply_notice, not written when absent. */
  readonly replyNotice?: boolean
  /** display.granularity, not written when absent. */
  readonly granularity?: string
  readonly installed?: readonly string[]
}

function yaml(settings: Settings): string {
  return [
    'security:',
    `  allowlist: ${JSON.stringify([SENDER])}`,
    `  dirs: ${JSON.stringify(settings.admitted ?? ['/'])}`,
    'claude:',
    `  config_dirs: ${JSON.stringify(settings.dirs ?? ['~/.claude'])}`,
    ...(settings.command === undefined ? [] : [`  command: ${JSON.stringify(settings.command)}`]),
    ...(settings.off === undefined ? [] : ['plugins:', ...settings.off.map((name) => `  ${name}: false`)]),
    ...(settings.defaultNew === undefined ? [] : ['takeover:', `  default_new: ${String(settings.defaultNew)}`]),
    ...(settings.replyNotice === undefined ? [] : ['reminder:', `  reply_notice: ${String(settings.replyNotice)}`]),
    ...(settings.granularity === undefined ? [] : ['display:', `  granularity: ${settings.granularity}`]),
    'feishu:',
    `  app_id: ${APP_ID}`,
    '',
  ].join('\n')
}

/** What a registration sets beside its instance, pid and `usedAt`; the rest is as `registrationOf` writes it. */
export type Registering = Partial<Registration>

/**
 * A registration of `instanceId` in process `pid`, last used at `usedAt`, on `s-1` by default: a use already adopted,
 * so that it compares by `usedAt` alone (protocol rule 2), from a terminal of CONFIG_DIR with nothing unfinished.
 */
export function registrationOf(instanceId: string, pid: number, usedAt: number, rest: Registering = {}): Registration {
  const sessionId = rest.sessionId ?? 's-1'
  return {
    sessionId,
    instanceId,
    usedAt,
    useSeq: 0,
    fresh: false,
    loadSeq: 1,
    transcriptPath: `${CONFIG_DIR}/projects/p/${sessionId}.jsonl`,
    cwd: '/work',
    pid,
    launch: { kind: 'terminal' },
    configDir: CONFIG_DIR,
    configDirEnv: null,
    claudeVersion: '2.1.353',
    modVersion: '0.0.0',
    activity: { status: 'idle' },
    seq: 0,
    unfinished: [],
    ...rest,
  }
}

/**
 * A bridge on the `claude-code` fixture and `reach`, or on the plugin roots `roots`, not started yet, its fake clock
 * at `clockStart` when given; the fake machine reset for it.
 */
export function world(t: TestContext, settings: Settings = {}, roots: readonly string[] = [ROOT], clockStart?: number) {
  machine.reset()
  transcripts.reset()
  reached.via = undefined
  reached.moved = []
  reached.states = []
  reached.changes = []
  const dir = scratch(t, '/s/run/bridge.sock')
  const clock = new FakeClock(clockStart)
  const events = fakeEvents()
  const options: BridgeOptions = {
    dirs: { state: join(dir, 's'), config: join(dir, 'c'), logs: join(dir, 'l'), cache: join(dir, 'k') },
    pluginRoots: roots,
    clock,
    tokens: { mod: MOD_TOKEN, admin: () => 'admin' },
    events,
    exit: new Exits().exit,
  }
  const configFile = join(options.dirs.config, 'config.yaml')
  mkdirSync(options.dirs.config, { recursive: true })
  writeFileSync(configFile, yaml(settings))
  if (settings.installed !== undefined)
    writeFileSync(join(options.dirs.config, 'install.json'), JSON.stringify({ configDirs: settings.installed }))
  stopAtEnd(t, events, runFiles(options.dirs.state).lock)
  const logFile = join(options.dirs.logs, 'bridge.log')
  const socket = runFiles(options.dirs.state).socket
  let bridge: Bridge | undefined
  const started = (): Bridge => {
    assert.ok(bridge, 'started')
    return bridge
  }
  /** POSTs `body` to `path` as the mod does: its status, and its body parsed. */
  const request = async (path: string, body: unknown): Promise<{ status: number; body: unknown }> => {
    const reply = await post(socket, path, MOD_TOKEN, 'POST', JSON.stringify(body))
    return { status: reply.status, body: JSON.parse(reply.body) as unknown }
  }
  const links = new TopicLinks()
  /** POSTs `body` to `path` as the mod does, and gives the answer's body, the topic's link left out, once it is a 200. */
  const call = async (path: string, body: unknown): Promise<unknown> => {
    const answer = await request(path, links.asked(path, body))
    assert.equal(answer.status, 200, JSON.stringify(answer.body))
    return links.told(path, body, answer.body)
  }
  return {
    clock,
    logFile,
    configFile,
    /** The bridge's socket, for a test that writes requests on it as bytes. */
    socket,
    start: async (): Promise<Bridge> => {
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      await made.idle()
      return made
    },
    /** Waits until what the bridge queued has run. */
    /** The state store, to be read and written beside the bridge. */
    stateFile: storeFile(options.dirs.state),
    idle: (): Promise<void> => started().idle(),
    /** Moves the fake clock `ms` on, and waits until what fell due has run. */
    walk: async (ms: number): Promise<void> => {
      clock.advance(ms)
      await started().idle()
    },
    /** Stops the bridge as a SIGTERM does, and starts it again on the same store. */
    restart: async (): Promise<void> => {
      await started().stop('SIGTERM')
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      await made.idle()
    },
    /** Stops the bridge as a SIGTERM does, deletes its store, and starts it again: a bridge that lost its store. */
    forget: async (): Promise<void> => {
      await started().stop('SIGTERM')
      const store = storeFile(options.dirs.state)
      for (const file of [store, `${store}-wal`, `${store}-shm`]) rmSync(file, { force: true })
      const made = await startBridge(options)
      assert.ok(made instanceof Bridge)
      bridge = made
      await made.idle()
    },
    /** Saves `next`, has the poll find it, lets the debounce run out, and waits for the reload. */
    reload: async (next: Settings): Promise<void> => {
      writeFileSync(configFile, yaml(next))
      polled(clock, logFile)
      clock.advance(DEBOUNCE_MS)
      await started().idle()
    },
    request,
    call,
    /** A registration as the mod sends it; the answer once it is a 200. */
    register: (registration: Registration): Promise<unknown> => call(SESSIONS_PATH, registration),
    /** A leave of `sessionId` by `instanceId` as the mod sends it; the answer once it is a 200. */
    leave: (instanceId: string, sessionId = 's-1'): Promise<unknown> => call(leavePath(sessionId), { instanceId }),
    /**
     * What the core asks the adapter of `agent` through `agent.adapter`, at the root, as the core calls it; a call
     * `signal` aborts, when given.
     */
    adapter: (
      agent: string,
      adapterRequest: AdapterRequest,
      signal?: AbortSignal,
    ): Promise<AdapterAnswer | undefined> => {
      const { kernel } = started()
      assert.ok(kernel, 'the bridge has a kernel')
      const hook = signal === undefined ? agentAdapter : agentAdapter.with({ signal })
      return kernel.root.call(hook, agent, adapterRequest)
    },
    /** The core's services, as `reach` got them in its latest setup(). */
    via: (): Via => {
      assert.ok(reached.via, 'reach is set up')
      return reached.via
    },
    /** Every `session.moved` the core raised, as `reach` heard it at the root. */
    moved: (): readonly SessionMoved[] => reached.moved,
    /** Every `session.state` the core raised, as `reach` heard it at the root, with its session. */
    states: (): readonly Stated[] => reached.states,
    /** Every `inbound.state` the core raised, as `reach` heard it at the root. */
    changes: (): readonly InboundChange[] => reached.changes,
    /** What the `claude-code` plugin's store holds, by key, the values parsed; through a connection of the test's own. */
    stored: (): Map<string, unknown> => {
      const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
      try {
        const rows = db.prepare("SELECT key, value FROM plugin_kv WHERE plugin = 'claude-code'").all()
        return new Map(rows.map((row) => [String(row['key']), JSON.parse(String(row['value'])) as unknown]))
      } finally {
        db.close()
      }
    },
    /** When the plugin's store last wrote `key`, on the bridge's clock; undefined while it holds no such key. */
    updatedAt: (key: string): unknown => {
      const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
      try {
        return db.prepare("SELECT updated_at FROM plugin_kv WHERE plugin = 'claude-code' AND key = ?").get(key)?.[
          'updated_at'
        ]
      } finally {
        db.close()
      }
    },
    /** The message `key`'s `inbound.move` (spec §4.2), read from the core's table; undefined while it has no row. */
    moveOf: (key: string): unknown => {
      const db = new DatabaseSync(storeFile(options.dirs.state), { readOnly: true })
      try {
        return db.prepare('SELECT move FROM inbound WHERE key = ?').get(key)?.['move']
      } finally {
        db.close()
      }
    },
    /** Binds `sessionId` to the topic `omt_<sessionId>` by writing its row, as a made topic would; returns the topic. */
    bind: (sessionId: string): string => {
      const db = new DatabaseSync(storeFile(options.dirs.state))
      try {
        db.prepare('INSERT INTO bindings (session_id, chat_id, root_message_id, thread_id) VALUES (?, ?, ?, ?)').run(
          sessionId,
          'oc_chat',
          `om_root_${sessionId}`,
          `omt_${sessionId}`,
        )
      } finally {
        db.close()
      }
      links.bound(sessionId, 'oc_chat', `omt_${sessionId}`)
      return `omt_${sessionId}`
    },
    /** A message from SENDER in the topic `threadId`, created now, over a long connection up for a minute. */
    message: (messageId: string, threadId: string): Message => {
      const now = clock.now()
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
    },
    /** The log's lines of `event`, in order. */
    lines: (event: string): Record<string, unknown>[] => logLines(logFile).filter((line) => line['event'] === event),
    explain: () => {
      const { kernel } = started()
      assert.ok(kernel, 'the bridge has a kernel')
      return kernel.explain()
    },
  }
}

export type World = ReturnType<typeof world>
