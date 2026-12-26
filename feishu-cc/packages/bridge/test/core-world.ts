// The core seam's world (brief seam 1): the real SQLite in a temporary directory, opened with the bridge's migrations; a
// fake clock; the `core` plugin in a kernel of its own; a fake agent adapter plugin that taps `agent.adapter` for a test
// agent kind (resuming, starting sessions with a launch ticket, and classifying slash commands) and reaches every core service through ctx.use, so
// that each call goes through its kernel token; a fake topic-making port; a collector on the core's event outlet; a
// recorder on its session scope port; the pairing code, as the host gives it to the core; and, when a test gives one,
// the write-back config.update goes through. `reopen` makes a second world on the same store, the first one left as it
// was, as after a crash: with a new pairing code, as a restarted bridge has.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { type AnyPlugin, createKernel, type Kernel, KernelError } from '@excitedjs/dreamux-kernel'
import { Core, type CorePorts } from '../src/core/core.ts'
import type { Decide } from '../src/core/decide.ts'
import type { ConfigWriter } from '../src/core/config-service.ts'
import { MIGRATIONS } from '../src/core/migrations.ts'
import { Pairing } from '../src/core/pairing.ts'
import type { Threads } from '../src/core/parts.ts'
import { openStore } from '../src/core/store.ts'
import type { Config } from '../src/host/config-schema.ts'
import {
  type AdapterAnswer,
  type AdapterRequest,
  bindings,
  type CancelRequest,
  type ClassifyRequest,
  type LaunchRequest,
  type SessionRequest,
  spawn,
  type SpawnService,
  type BindingsService,
  type CoreEvent,
  delivery,
  type DeliveryService,
  host,
  inbound,
  type InboundService,
  type Message,
  type Registration,
  sessions,
  type SessionsService,
  takeover,
  type TakeoverService,
  type Transaction,
  transaction,
} from '../src/host/contract.ts'
import { corePlugin } from '../src/host/core-plugin.ts'
import type { Level, LogExtra } from '../src/host/log.ts'
import { atEnd, defaultConfig, FakeClock, scratch } from './helpers.ts'

/** The agent kind of the fake adapter. */
export const AGENT = 'test-agent'
/** The open_id the allowlist holds. */
export const SENDER = 'ou_allowed'
/** When the fake long connection was established: a minute before the clock's start. */
export const CONNECTED_AT = Date.UTC(2026, 11, 9, 7, 59, 0)

interface Hooks {
  after(fn: () => unknown): void
}

/** The core's services as a plugin reaches them, through the kernel. */
export interface Via {
  readonly transaction: Transaction
  readonly sessions: SessionsService
  readonly bindings: BindingsService
  readonly takeover: TakeoverService
  readonly inbound: InboundService
  readonly delivery: DeliveryService
  readonly spawn: SpawnService
}

export interface WorldOptions {
  readonly decide?: Decide
  readonly threads?: Threads
  /** More plugins, installed after the fake adapter. */
  readonly plugins?: readonly AnyPlugin[]
  /** The store's file; a new one in a new directory when not given. */
  readonly path?: string
  /** A clock to share with an earlier world. */
  readonly clock?: FakeClock
  /** What the fake adapter answers a `resume`: started (`true`) when not given. */
  readonly resume?: (sessionId: string) => AdapterAnswer | Promise<AdapterAnswer>
  /** What the fake adapter answers a `spawn`: the ticket `job-<name>` when not given. */
  readonly spawn?: (request: LaunchRequest) => AdapterAnswer | Promise<AdapterAnswer>
  /** What the fake adapter answers a `classify`: no session move (`{ movesSession: false }`) when not given. */
  readonly classify?: (request: ClassifyRequest) => AdapterAnswer | Promise<AdapterAnswer>
  /** What the fake adapter answers a `cancel`: its abort queued (`true`) when not given. */
  readonly cancel?: (request: CancelRequest) => AdapterAnswer | Promise<AdapterAnswer>
  /** The kernel's drain before it aborts the calls a retired plugin still serves; its default when not given. */
  readonly drainTimeoutMs?: number
  /**
   * Whether the core is told that the fake adapter runs once it is installed, as the host tells it once an adapter's
   * setup() has committed (src/host/adapters.ts): true when not given. False leaves the world where a start stands
   * while its adapter's setup() runs, or after that setup() failed.
   */
  readonly runs?: boolean
  /** The write-back config.update goes through (`CorePorts.writeConfig`); none, refusing every update, when not given. */
  readonly writeConfig?: ConfigWriter
}

export interface World {
  readonly path: string
  readonly db: DatabaseSync
  readonly clock: FakeClock
  readonly core: Core
  /** The pairing code the core pairs by, as the host gives it; the admin endpoint's side, issuing and asking, is here. */
  readonly pairing: Pairing
  readonly kernel: Kernel<typeof host.members>
  readonly via: Via
  /** What the fake adapter was asked about sessions through `agent.adapter`, in order. */
  readonly asked: SessionRequest[]
  /** The sessions the fake adapter was asked to start, in order. */
  readonly launches: LaunchRequest[]
  /** The slash commands the fake adapter was asked to classify, in order. */
  readonly classified: ClassifyRequest[]
  /** The events of each commit, as the outlet got them. */
  readonly commits: (readonly CoreEvent[])[]
  /**
   * In order: each session scope the core opened (`open <session>`) or said it no longer needs (`close <session>`)
   * through its port, and each time the fake adapter was told what a session may list changed (`told <session>`).
   */
  readonly trail: string[]
  /**
   * The lines the core wrote to its log: level, event and extra; but `inbound.claimed`, the line of each message taken
   * in, which goes to `claims`, so that the tests of what the core logs besides see only that.
   */
  readonly logs: { level: Level; event: string; extra: LogExtra | undefined }[]
  /** What the core logged of each message it took in (`inbound.claimed`), in order. */
  readonly claims: (LogExtra | undefined)[]
  /** The configuration in effect; a test may replace it. */
  config: Config
  /**
   * A new world on the same store and clock, this one left as it is (its connection still open), as after a crash; its
   * core's timers are cancelled, as a crashed process's are.
   */
  reopen(options?: WorldOptions): Promise<World>
}

/** Topics `omt_<session>` in chat `oc_chat`, made at once. */
export const fakeThreads: Threads = {
  create: (sessionId) =>
    Promise.resolve({ chatId: 'oc_chat', rootMessageId: `om_root_${sessionId}`, threadId: `omt_${sessionId}` }),
}

export async function coreWorld(t: Hooks, options: WorldOptions = {}): Promise<World> {
  const path = options.path ?? join(scratch(t, ''), 'state.db')
  const clock = options.clock ?? new FakeClock()
  const opening = openStore(path, MIGRATIONS, clock.now())
  assert.equal(opening.kind, 'open')
  const { db } = opening
  const drain = options.drainTimeoutMs === undefined ? {} : { drainTimeoutMs: options.drainTimeoutMs }
  const kernel = createKernel(host, { onError: () => undefined, ...drain })
  atEnd(t, async () => {
    await kernel.root.close()
    await kernel.settled()
    if (db.isOpen) db.close()
  })
  const commits: (readonly CoreEvent[])[] = []
  const logs: World['logs'] = []
  const claims: World['claims'] = []
  const asked: SessionRequest[] = []
  const launches: LaunchRequest[] = []
  const classified: ClassifyRequest[] = []
  const trail: string[] = []
  const world: { config: Config } = { config: { ...defaultConfig(), security: { allowlist: [SENDER], dirs: ['/'] } } }
  const pairing = new Pairing(clock)
  const core = new Core(db, {
    clock,
    config: () => world.config,
    home: '/home/u',
    log: {
      write: (level, event, extra) => {
        if (event === 'inbound.claimed') claims.push(extra)
        else logs.push({ level, event, extra })
      },
    },
    hooks: kernel.root,
    events: (events) => commits.push(events),
    scopes: {
      open: (sessionId) => {
        trail.push(`open ${sessionId}`)
        return Promise.resolve()
      },
      close: (sessionId) => {
        trail.push(`close ${sessionId}`)
      },
    },
    threads: options.threads ?? fakeThreads,
    pairing,
    ...givenPorts(options),
  })
  await kernel.use(corePlugin(core))
  const adapter = fakeAdapter({ asked, launches, classified, trail, ...answering(options) })
  await kernel.use(adapter.plugin)
  tellRuns(core, options)
  for (const plugin of options.plugins ?? []) await kernel.use(plugin)
  const via = adapter.via()
  return Object.assign(world, {
    path,
    db,
    clock,
    core,
    pairing,
    kernel,
    via,
    asked,
    launches,
    classified,
    commits,
    trail,
    logs,
    claims,
    reopen: (more: WorldOptions = {}) => {
      core.close()
      return coreWorld(t, { ...options, ...more, path, clock })
    },
  })
}

/** The ports of the core `options` give, which it goes without otherwise: the decision entry and the write-back. */
function givenPorts(options: WorldOptions): Pick<CorePorts, 'decide' | 'writeConfig'> {
  return {
    ...(options.decide === undefined ? {} : { decide: options.decide }),
    ...(options.writeConfig === undefined ? {} : { writeConfig: options.writeConfig }),
  }
}

/** Tells `core` that the fake adapter runs, as the host does once its setup() committed, unless `options` say not. */
function tellRuns(core: Core, options: WorldOptions): void {
  if (options.runs !== false) core.adapterChanged(AGENT, true)
}

/** What the fake adapter answers, as `options` say or by default. */
function answering(options: WorldOptions): Pick<Answers, 'resume' | 'spawn' | 'classify' | 'cancel'> {
  return {
    resume: options.resume ?? (() => true),
    spawn: options.spawn ?? ((request) => ({ ticket: `job-${request.name}` })),
    classify: options.classify ?? (() => ({ movesSession: false })),
    cancel: options.cancel ?? (() => true),
  }
}

interface Answers {
  readonly asked: SessionRequest[]
  readonly launches: LaunchRequest[]
  readonly classified: ClassifyRequest[]
  readonly trail: string[]
  readonly resume: (sessionId: string) => AdapterAnswer | Promise<AdapterAnswer>
  readonly spawn: (request: LaunchRequest) => AdapterAnswer | Promise<AdapterAnswer>
  readonly classify: (request: ClassifyRequest) => AdapterAnswer | Promise<AdapterAnswer>
  readonly cancel: (request: CancelRequest) => AdapterAnswer | Promise<AdapterAnswer>
}

/**
 * A plugin that answers `agent.adapter` for AGENT, recording each request, and keeps the facades its setup got: true,
 * or for a `resume`, a `spawn`, a `classify` or a `cancel`, what `resume`, `spawn`, `classify` or `cancel` says.
 */
function fakeAdapter(answers: Answers) {
  let via: Via | undefined
  const plugin = host.plugin({
    name: 'fake-adapter',
    version: '1.0.0',
    deps: [transaction, sessions, bindings, takeover, inbound, delivery, spawn],
    setup(ctx) {
      via = {
        transaction: ctx.use(transaction),
        sessions: ctx.use(sessions),
        bindings: ctx.use(bindings),
        takeover: ctx.use(takeover),
        inbound: ctx.use(inbound),
        delivery: ctx.use(delivery),
        spawn: ctx.use(spawn),
      }
    },
    'agent.adapter': {
      [AGENT]: (request: AdapterRequest): AdapterAnswer | Promise<AdapterAnswer> => {
        if (request.op === 'spawn') {
          answers.launches.push(request)
          return answers.spawn(request)
        }
        if (request.op === 'classify') {
          answers.classified.push(request)
          return answers.classify(request)
        }
        if (request.op === 'history' || request.op === 'answer' || request.op === 'ask') return told(request)
        answers.asked.push(request)
        if (request.op === 'listableChanged') answers.trail.push(`told ${request.sessionId}`)
        if (request.op === 'cancel') return answers.cancel(request)
        return request.op === 'resume' ? answers.resume(request.sessionId) : true
      },
    },
  })
  return {
    plugin,
    via: (): Via => {
      assert.ok(via, 'the fake adapter activated')
      return via
    },
  }
}

/** What the fake adapter answers without the terminal, by the command; any other it leaves to the terminal. */
const ANSWERS: ReadonlyMap<string, AdapterAnswer> = new Map<string, AdapterAnswer>([
  ['/who', { answer: { title: '谁', facts: [{ label: '名字', value: '甲' }], note: '现在' } }],
  ['/broken', { failed: 'no idea' }],
])

/** What the fake adapter tells of a session: an empty transcript, a slash command's answer, or a model's words. */
function told(request: Extract<AdapterRequest, { readonly op: 'history' | 'answer' | 'ask' }>): AdapterAnswer {
  if (request.op === 'history') return { history: { updates: [], lastUuid: null } }
  if (request.op === 'answer') return ANSWERS.get(request.text) ?? true
  return ANSWERS.get(request.text) ?? { said: `${request.system}：${request.text}` }
}

/** A registration of `sessionId` for the fake adapter's agent. */
export function registration(sessionId: string): Registration {
  return {
    sessionId,
    agent: AGENT,
    configDir: '/home/u/.claude',
    cwd: '/home/u/project',
    transcriptPath: `/home/u/.claude/projects/p/${sessionId}.jsonl`,
    kind: 'terminal',
    name: null,
    capabilities: ['interrupt'],
  }
}

/** Registers `sessionId`, attached, taken over and bound to topic `omt_<sessionId>`; returns the topic. */
export async function readySession(w: World, sessionId = 's1'): Promise<string> {
  w.via.sessions.upsert(registration(sessionId))
  w.via.sessions.setLiveness(sessionId, 'attached')
  w.via.takeover.set(sessionId, true, 'test')
  return (await w.via.bindings.ensure(sessionId)).threadId
}

/** A live message from SENDER in `threadId`, created now, with no attachments. */
export function message(w: World, messageId: string, threadId: string | null, more: Partial<Message> = {}): Message {
  return {
    messageId,
    sender: SENDER,
    chatId: 'oc_chat',
    threadId,
    createTime: w.clock.now(),
    connectedAt: CONNECTED_AT,
    text: `text of ${messageId}`,
    attachments: [],
    ...more,
  }
}

/** The inbound.state events of all commits, as [key, state] pairs. */
export function states(w: World): [string, string][] {
  return w.commits.flat().flatMap((event) => (event.hook === 'inbound.state' ? [[event.key, event.state]] : []))
}

/** The state of the row of `key`, read straight from the store. */
export function stateIn(db: DatabaseSync, key: string): unknown {
  return db.prepare('SELECT state FROM inbound WHERE key = ?').get(key)?.['state']
}

/** Calls `fn` and returns what it threw through the kernel, unwrapped: the cause of the KernelError. */
export function thrownCause(fn: () => unknown): unknown {
  try {
    fn()
  } catch (error) {
    assert.ok(error instanceof KernelError, `not a KernelError: ${String(error)}`)
    return error.cause
  }
  assert.fail('nothing was thrown')
}

/** Lets what was started after a commit (telling the adapter) run: a few turns of the event loop. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
}
