// "Start the bridge", the host's one entry (spec §3.4 "桥接程序怎么运行"): it takes the directories, the plugin roots,
// the clock, both tokens, the source of process events and the exit, and the tests pass fakes of each. `feishu-cc run`
// passes the real ones (src/cli/cli.ts). The state store (ticket 26) is step 2 of the start order, the configuration
// (27) step 3, the kernel with the `core` plugin step 4 and the plugins of the plugin roots step 5 (28), with the check
// after loading step 6 (29), after which the host notices held since the start go to the plugins (30); every
// configuration that validates later is applied by a reload (29). The dispatch queue and the session scopes (30), then
// the core (33), are made with the kernel: the core's events go out through the queue, its session scopes open and
// close through the queue's port, the host tells it when an agent adapter stops or runs again (40), and it makes its
// topics through the plugin that answers `topic.create` (M5 ticket 18). The pairing code is made with the bridge and
// given to the core, which pairs by it; POST /admin/pair issues it (M5 ticket 21). The fault
// boundary (31) hears the process's uncaught exceptions and unhandled rejections from the lock on, and the kernel's
// onError, and takes every fault of the host's own (a lifecycle item or the dispatch queue that throws). A start
// that cannot go on stalls (spec §3.4 "停工状态"): the process stays, serves the socket, POST /admin/status and POST
// /admin/pair (which then issues no code), and installs nothing. A configuration that does not validate stalls it until
// the file is put right, and then the start goes on; a stall the state store caused lasts until the bridge is restarted.

import { AsyncResource } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import { homedir } from 'node:os'
import type { DatabaseSync } from 'node:sqlite'
import { createKernel, type Explain, type Kernel } from '@excitedjs/dreamux-kernel'
import manifest from '../../package.json' with { type: 'json' }
import { Core } from '../core/core.ts'
import { MIGRATIONS } from '../core/migrations.ts'
import { Pairing } from '../core/pairing.ts'
import { messageOf, openStore, type StoreOpening } from '../core/store.ts'
import { type QueueCounts, queueCounts, type SessionCounts, sessionCounts } from '../core/summary.ts'
import type { Clock } from './clock.ts'
import { Adapters } from './adapters.ts'
import { ConfigFile } from './config-file.ts'
import { type Config, pluginEnabled } from './config-schema.ts'
import { host } from './contract.ts'
import { Dispatch } from './dispatch.ts'
import { coreOutlet, coreScopes } from './core-events.ts'
import { Driver, type Hold } from './driver.ts'
import { SessionEndpoints } from './endpoints.ts'
import { FaultBoundary } from './fault.ts'
import { observed } from './hooks.ts'
import { FROM_INSTALL, InstallFile, installedDirs } from './install-file.ts'
import { LifecycleQueue } from './lifecycle.ts'
import { acquireLock, releaseLock } from './lock.ts'
import { type Log, openLog } from './log.ts'
import { type BridgeDirs, type RunFiles, runFiles, storeFile } from './paths.ts'
import { Problems } from './problems.ts'
import {
  type AdminStatus,
  type BridgeIdentity,
  type ConfigView,
  type PairAnswer,
  type PairRequest,
  type PairStanding,
  type PluginView,
  type ScopeView,
  type Stall,
  serve,
  stopServing,
} from './server.ts'
import { SessionScopes } from './session-scopes.ts'
import { topicPort } from './topics.ts'

/** The signals that stop the bridge (spec §3.4 "收尾"). */
export type StopSignal = 'SIGTERM' | 'SIGINT'

/**
 * Where process events come from: `process` when it runs, a fake in tests (spec §5.2 "进程事件从哪来"). node:test fails
 * a test that registers a process-level uncaughtException listener, so the fault boundary is tested through a fake.
 */
export interface ProcessEvents {
  on(event: StopSignal, listener: () => void): unknown
  on(event: 'uncaughtException', listener: (error: unknown) => void): unknown
  on(event: 'unhandledRejection', listener: (reason: unknown) => void): unknown
}

export interface BridgeOptions {
  readonly dirs: BridgeDirs
  /**
   * The directories the loader reads plugins from, in order (spec §5.2 "加载器"): src/plugins/ alone when it runs,
   * fixture directories in tests. A name with a directory in two of them is the earlier one's.
   */
  readonly pluginRoots: readonly string[]
  readonly clock: Clock
  readonly tokens: {
    /**
     * The installation's mod token: FROM_INSTALL reads it from install.json in the configuration directory, again for
     * each request (`feishu-cc run`); tests give it as is, undefined for none.
     */
    readonly mod: string | undefined | typeof FROM_INSTALL
    /** Makes this run's admin token. */
    admin(): string
  }
  readonly events: ProcessEvents
  /**
   * Ends the process with `code`. `line`, when given, is written to stderr first, synchronously: why the bridge exits
   * when the log may not say it (the fault boundary's exit, spec §5.2).
   */
  exit(code: number, line?: string): void
}

/** How long stopping may take before the bridge exits non-zero anyway. */
export const STOP_LIMIT_MS = 10_000

/** How POST /admin/pair's answer begins when the bridge is stalled: its stall's reason follows (spec §3.4 "停工状态"). */
export const PAIR_STALLED = '桥接程序停工了：'

/**
 * How POST /admin/pair's answer begins when config.yaml does not validate as it is now, so that the allowlist could not
 * be written: its problems follow (spec §16.3 "写白名单").
 */
export const PAIR_CONFIG_INVALID = '先修好配置文件：'

/**
 * How POST /admin/pair's answer begins when the `feishu` plugin does not run, so that a code sent in Feishu would reach
 * nobody: why follows (spec §16.3 "配对").
 */
export const PAIR_NO_FEISHU = '飞书插件没在运行，发来的码没人收：'

/** The plugin that receives Feishu's messages, a pairing code among them (spec §16.3). */
const FEISHU = 'feishu'

/** Why the `feishu` plugin cannot take a code when the kernel has none of it: never built, or refused. */
const UNBUILT = '它没有装上，feishu-cc status 的最近的问题里有原因'

/**
 * Why the `feishu` plugin cannot take a code now, in words; undefined when it can: it runs, active or degraded (the
 * kernel's word for running with something it would use missing), and Feishu has not refused its credentials, which
 * stops its connection for good (spec §16.3 "配对"). Read from `driver`, the
 * configuration in effect, the host's hold and the facts of the plugin's report (spec §8.1 "连接状态"), and from the
 * kernel's `explain`.
 */
function feishuDown(driver: Driver, explain: Explain): string | undefined {
  const config = driver.inEffect
  if (config !== undefined && !pluginEnabled(config, FEISHU)) return `config.yaml 里 plugins.${FEISHU} 是 false`
  const plugin = explain.plugins.find(({ name }) => name === FEISHU)
  if (plugin === undefined) return UNBUILT
  if (!running(plugin.state)) return inactive(plugin.state, plugin.reason ?? driver.held(FEISHU)?.message)
  const report = driver.reported(FEISHU)
  return report?.['reason'] === 'credentials' ? report.message : undefined
}

/**
 * Whether a plugin in the kernel's `state` runs: active, or degraded, which is running with something it would use
 * missing (a hook it taps that no running plugin publishes as it taps it; one it declares optional and nobody
 * publishes leaves it active).
 */
function running(state: string): boolean {
  return state === 'active' || state === 'degraded'
}

/** A plugin that does not run, in words: its `state`, and `why` when there is a reason. */
function inactive(state: string, why: string | undefined): string {
  return `它此刻是 ${state}${why === undefined ? '' : `（${why}）`}`
}

/** A fresh admin token: 32 random bytes, hex. */
export function newToken(): string {
  return randomBytes(32).toString('hex')
}

/**
 * Starts the bridge: makes the state directory and run/ (0700), takes the single-instance lock, writes bridge.pid,
 * removes a socket file left behind, opens the state store, reads and watches the configuration, makes the kernel and
 * installs `core` and the plugins once the configuration validates, writes this run's admin token (0600), and serves
 * the socket (0600). The cache root it only names, to each plugin by its directory under it: a plugin makes that when
 * it needs it. A store that is
 * newer than the code or cannot be opened, or a configuration that does not validate, stalls it: no kernel, the rest as
 * before. Resolves to 'already-running' when another bridge holds the lock, leaving its socket, admin token and
 * bridge.pid as they were.
 */
export async function startBridge(options: BridgeOptions): Promise<Bridge | 'already-running'> {
  const log = openLog(options.dirs.logs, options.clock)
  const files = runFiles(options.dirs.state)
  privateDir(options.dirs.state)
  privateDir(files.dir)
  const lock = acquireLock(files.lock)
  if (lock === undefined) {
    log.write('info', 'bridge.already-running', { detail: { lock: files.lock } })
    return 'already-running'
  }
  writeFileSync(files.pid, `${String(process.pid)}\n`)
  rmSync(files.socket, { force: true })
  const problems = new Problems(log, options.clock)
  const storePath = storeFile(options.dirs.state)
  const taken = takeStore(openStore(storePath, MIGRATIONS, options.clock.now()), storePath, problems)
  const bridge = new Bridge({ lock, files, log, problems, store: taken.store, storeStall: taken.stalled }, options)
  bridge.config.start()
  await bridge.installed()
  const adminToken = options.tokens.admin()
  privateFile(files.token, adminToken)
  const modToken = modTokenOf(options, log)
  const endpoints = {
    adminToken,
    modToken,
    status: () => bridge.status(),
    pair: (request: PairRequest) => bridge.pair(request),
    sessions: () => bridge.endpoints,
  }
  bridge.listen(await serve(files.socket, endpoints))
  chmodSync(files.socket, 0o600)
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    options.events.on(signal, () => void bridge.stop(signal))
  }
  bridge.announce(taken.error)
  return bridge
}

/** What the status summary reads of the state store. */
interface Counts {
  readonly sessions: SessionCounts
  readonly queue: QueueCounts
  /** The directories with a session open that Feishu is not told of. */
  readonly outside: readonly string[]
}

/** Where each request's mod token comes from: install.json, read again for each, or the one given (spec §7.2 "鉴权"). */
function modTokenOf(options: BridgeOptions, log: Log): () => string | undefined {
  const { mod } = options.tokens
  if (mod !== FROM_INSTALL) return () => mod
  const file = new InstallFile(options.dirs.config, log)
  return () => file.token()
}

/**
 * Turns what opening the store found into the open store, or the stall it causes (spec §4.2). A store rebuilt from a
 * corrupt one raises a host notice saying what was lost and where the old one is.
 */
function takeStore(opening: StoreOpening, path: string, problems: Problems): TakenStore {
  switch (opening.kind) {
    case 'open':
      if (opening.rebuilt !== undefined) {
        const message = `状态库损坏，已改名留在 ${opening.rebuilt.path}，新建了一个空库：话题绑定、接管状态和排着的消息都没了`
        problems.notice('store.rebuilt', message, { store: path, ...opening.rebuilt })
      }
      return { store: opening.db, stalled: null, error: undefined }
    case 'newer':
      return stall('store-newer', newerMessage(path, opening.found, opening.latest))
    case 'unopenable':
      return stall('store-unopenable', `状态库打不开：${path}：${messageOf(opening.error)}`, opening.error)
  }
}

/** The open store, or the stall and the error behind it, which the log keeps with its stack. */
type TakenStore =
  | { readonly store: DatabaseSync; readonly stalled: null; readonly error: undefined }
  | { readonly store: undefined; readonly stalled: Stall; readonly error: unknown }

function stall(reason: Stall['reason'], message: string, error?: unknown): TakenStore {
  return { store: undefined, stalled: { reason, message }, error }
}

function newerMessage(path: string, found: number, latest: number): string {
  return `状态库是更新的版本写的：${path} 的结构版本是 ${String(found)}，这个版本的 feishu-cc 只认到 ${String(latest)}。装回新版本后重启桥接程序`
}

/** What a bridge starts with: the lock and the state store taken (steps 1 and 2). */
export interface BridgeParts {
  readonly lock: DatabaseSync
  readonly files: RunFiles
  readonly log: Log
  readonly problems: Problems
  /** Undefined when the store stalled the bridge. */
  readonly store: DatabaseSync | undefined
  /** The stall the store caused; null when it opened. */
  readonly storeStall: Stall | null
}

/** A running bridge, holding the lock. */
export class Bridge {
  /** The state store's connection; undefined when the store stalled the bridge. */
  readonly store: DatabaseSync | undefined
  readonly files: RunFiles
  readonly config: ConfigFile
  readonly identity: BridgeIdentity
  /**
   * The pairing code (spec §16.3 "配对"), in this process's memory alone: made with the bridge, so that POST /admin/pair
   * answers how a code stands while there is no core (stalled), and given to the core when it is made.
   */
  readonly pairing: Pairing
  private readonly problems: Problems
  private readonly storeStall: Stall | null
  private readonly lock: DatabaseSync
  private readonly log: Log
  private readonly options: BridgeOptions
  /** The one queue of lifecycle operations (spec §5.2), made as the bridge starts. */
  private readonly queue: LifecycleQueue
  /**
   * Hears a fault of the host's own, from the lifecycle queue or the dispatch queue: the kernel isolates the plugins',
   * so it is the host's, such as a plugin root it cannot read. The fault boundary logs it as host.fault and exits 1, as
   * for any fault it cannot pin on a plugin (spec §5.2 "故障边界"), and launchd starts the bridge again.
   */
  private readonly faulted: (error: unknown) => void
  private readonly boundary: FaultBoundary
  /** The dispatch queue's AsyncResource, made as the bridge starts, outside any lifecycle operation (spec §5.2). */
  private readonly dispatching: AsyncResource
  private engine: Kernel<typeof host.members> | undefined
  private sender: Dispatch | undefined
  private sessionScopes: SessionScopes | undefined
  private sessionEndpoints: SessionEndpoints | undefined
  private driver: Driver | undefined
  /** The core, once built: stopping cancels its timers before the store closes. */
  private core: Core | undefined
  /** Installing `core` and the plugins (start order steps 4 to 6); it never rejects. */
  private installing: Promise<void> | undefined
  private server: Server | undefined
  /** Set once the start's outcome is logged: a configuration that validates after it says the bridge resumed. */
  private announced: boolean
  private stopping: boolean
  /** Set when stopping ran past STOP_LIMIT_MS and the bridge exited 1. */
  private late: boolean

  constructor(parts: BridgeParts, options: BridgeOptions) {
    this.lock = parts.lock
    this.files = parts.files
    this.log = parts.log
    this.problems = parts.problems
    this.store = parts.store
    this.storeStall = parts.storeStall
    this.options = options
    this.boundary = new FaultBoundary({
      pluginRoots: options.pluginRoots,
      clock: options.clock,
      log: parts.log,
      problems: parts.problems,
      driver: () => this.driver,
      exit: (code, line) => {
        options.exit(code, line)
      },
    })
    this.boundary.listen(options.events)
    this.faulted = (error) => {
      this.boundary.die('host.fault', error)
    }
    this.queue = new LifecycleQueue(this.faulted)
    this.dispatching = new AsyncResource('feishu-cc.dispatch')
    this.identity = {
      version: manifest.version,
      pid: process.pid,
      startedAt: new Date(options.clock.now()).toISOString(),
    }
    this.pairing = new Pairing(options.clock)
    this.config = new ConfigFile(options.dirs.config, {
      clock: options.clock,
      log: parts.log,
      notice: (event, message, detail) => {
        this.problems.notice(event, message, detail)
      },
      loaded: (config, readAt) => {
        this.goOn(config, readAt)
      },
    })
    this.engine = undefined
    this.sender = undefined
    this.sessionScopes = undefined
    this.sessionEndpoints = undefined
    this.driver = undefined
    this.core = undefined
    this.installing = undefined
    this.server = undefined
    this.announced = false
    this.stopping = false
    this.late = false
  }

  /** The kernel; undefined while the bridge is stalled, as it installs nothing then. */
  get kernel(): Kernel<typeof host.members> | undefined {
    return this.engine
  }

  /** The dispatch queue (spec §5.2 "调用约定"); undefined while the bridge is stalled. The core's events go through it. */
  get dispatch(): Dispatch | undefined {
    return this.sender
  }

  /** The port that opens and closes session scopes (spec §5.3); undefined while the bridge is stalled. */
  get scopes(): SessionScopes | undefined {
    return this.sessionScopes
  }

  /** The session endpoints (spec §5.2 "本机接口"); undefined while the bridge is stalled, when they all answer 404. */
  get endpoints(): SessionEndpoints | undefined {
    return this.sessionEndpoints
  }

  /** Resolves once `core` and the plugins are installed, or at once when the bridge is stalled. */
  async installed(): Promise<void> {
    await this.installing
  }

  /**
   * Resolves once the lifecycle queue is empty: the start and every reload asked for so far have run, and the store
   * handles of the objects they retired are switched off.
   */
  async idle(): Promise<void> {
    await this.installing
    await this.queue.idle()
    await this.driver?.idle()
    await this.sender?.idle()
  }

  /**
   * The content of the sections the installed object of `plugin` was built from (spec §5.2 "要动谁"); undefined for a
   * plugin that is not installed, and while the bridge is stalled.
   */
  builtWith(plugin: string): Readonly<Record<string, unknown>> | undefined {
    return this.driver?.builtWith(plugin)
  }

  /**
   * Keeps `plugin` disabled for `hold`, through the lifecycle queue; `cancel` cancels its pending retry when the hold
   * ends. What the fault boundary does through the driver, for the tests of the driver's holds; nothing while the
   * bridge is stalled.
   */
  async suspend(plugin: string, hold: Hold, cancel?: () => void): Promise<void> {
    await this.driver?.suspend(plugin, hold, cancel)
  }

  /**
   * Why the bridge is stalled (spec §3.4 "停工状态"); null when it is not. A store that stalled it stalls it until it
   * is restarted, whatever the configuration does, so its stall is the one given when both hold. The configuration
   * stalls it while no read has validated since the start, with the problems of the latest read.
   */
  get stalled(): Stall | null {
    if (this.storeStall !== null) return this.storeStall
    if (this.config.current !== undefined) return null
    const problems = this.config.status().pending?.problems ?? []
    return { reason: 'config-invalid', message: `配置文件无效：${problems.join('；')}` }
  }

  /** The status summary POST /admin/status answers (spec §18). */
  status(): AdminStatus {
    const explain = this.engine?.explain()
    const counts = this.counts()
    return {
      bridge: { ...this.identity, stalled: this.stalled },
      config: this.configView(),
      plugins: explain === undefined ? [] : this.pluginViews(explain),
      sessions: counts === undefined ? null : { ...counts.sessions, scopes: sessionScopes(explain) },
      queue: counts?.queue ?? null,
      scope: this.scopeView(counts),
      problems: this.problems.recent(),
    }
  }

  /**
   * The sessions and the messages counted from the state store (spec §18 "会话", "队列"); undefined while there is no
   * open store (the store stalled the bridge, or it stopped), and when the store cannot be read, which is logged: the
   * status summary is what tells what is wrong, so it answers all the same.
   */
  private counts(): Counts | undefined {
    const { store } = this
    if (store?.isOpen !== true) return undefined
    try {
      return { sessions: sessionCounts(store), queue: queueCounts(store), outside: this.core?.outside() ?? [] }
    } catch (error) {
      this.log.write('error', 'status.unreadable', { error })
      return undefined
    }
  }

  /** Which directories' sessions Feishu is told of, by the configuration in effect; not known before one is. */
  private scopeView(counts: Counts | undefined): ScopeView {
    return { dirs: this.driver?.inEffect?.security.dirs ?? null, outside: counts?.outside ?? [] }
  }

  /**
   * The status summary's part for the configuration (spec §18): when the configuration in effect was read, which is
   * the driver's once there is one, the file's latest content when it does not validate, and the latest one that
   * validated but is not in effect.
   */
  private configView(): ConfigView {
    const file = this.config.status()
    const { driver } = this
    if (driver === undefined) return { ...file, rejected: null, unstarted: null }
    const { loadedAt, rejected, unstarted } = driver
    return { loadedAt, pending: file.pending, rejected, unstarted }
  }

  /**
   * Each plugin of `explain` as the status summary lists it (spec §18), with why the host keeps it disabled and what it
   * reported last.
   */
  private pluginViews(explain: Explain): PluginView[] {
    return explain.plugins.map(({ name, version, state, reason }) => ({
      name,
      version,
      state,
      reason: reason ?? null,
      held: this.driver?.held(name) ?? null,
      report: this.driver?.reported(name) ?? null,
    }))
  }

  /**
   * What POST /admin/pair answers (spec §7.2, §16.3 "配对"): how a code stands; or a new code, the one before it gone.
   * No code is issued while the bridge is stalled, nor while config.yaml as it is on disk now does not validate, since
   * config.update would then refuse to write the allowlist when the code comes, nor while the `feishu` plugin does not
   * run, since the code would reach nobody: the answer says why instead. A code issued while the plugin is not
   * connected carries the line of its connection, and so does an ask about a code that expired.
   */
  pair(request: PairRequest): PairAnswer {
    if (request.op === 'ask') return this.asked(request.code)
    const { stalled } = this
    if (stalled !== null) return { outcome: 'stalled', message: `${PAIR_STALLED}${stalled.message}` }
    const problems = this.config.problems()
    if (problems.length > 0) {
      return { outcome: 'config-invalid', message: `${PAIR_CONFIG_INVALID}${problems.join('；')}` }
    }
    const down = this.feishuDown()
    if (down !== undefined) return { outcome: 'feishu-down', message: `${PAIR_NO_FEISHU}${down}` }
    const code = this.pairing.issue()
    this.log.write('info', 'pair.issued', { detail: { expiresAt: code.expiresAt } })
    return { outcome: 'issued', ...code, connection: this.feishuLine() }
  }

  /** How `code` stands; expired, with what may be why: the `feishu` plugin not running, or not connected, now. */
  private asked(code: string): PairStanding {
    const standing = this.pairing.ask(code)
    if (standing.state !== 'expired') return standing
    const down = this.feishuDown()
    return { state: 'expired', connection: down === undefined ? this.feishuLine() : `${PAIR_NO_FEISHU}${down}` }
  }

  /**
   * Why the `feishu` plugin cannot take a code now, in words; undefined when it can (spec §16.3 "配对"). With no kernel
   * yet, nothing is installed: a bridge that is not stalled has one, so that is only a safeguard.
   */
  private feishuDown(): string | undefined {
    const { driver, engine } = this
    return driver === undefined || engine === undefined ? UNBUILT : feishuDown(driver, engine.explain())
  }

  /** The line of the `feishu` plugin's connection when it is not connected now; null when it is, or reported nothing. */
  private feishuLine(): string | null {
    const report = this.driver?.reported(FEISHU)
    return report === undefined || report['state'] === 'connected' ? null : report.message
  }

  /** The socket is served: stopping now stops serving it. */
  listen(server: Server): void {
    this.server = server
  }

  /** Logs how the start ended: started, or stalled and why, with the error behind a store that cannot be opened. */
  announce(error: unknown): void {
    this.announced = true
    const { stalled } = this
    const socket = this.files.socket
    if (stalled === null) this.log.write('info', 'bridge.started', { detail: { ...this.identity, stalled, socket } })
    else this.log.write('error', 'bridge.stalled', { error, detail: { ...stalled, socket } })
  }

  /**
   * The configuration validated: the first time, the start goes on past step 3 (spec §3.4 "启动顺序"), which lifts a
   * stall the configuration caused. The kernel is made at once; `core` and the plugins are installed after, which
   * installed() waits for. A stall the state store caused is not lifted: nothing is made then.
   */
  private goOn(config: Config, readAt: string): void {
    const { store, driver } = this
    if (this.stopping || store === undefined) return
    if (driver !== undefined) {
      void driver.reload(config, readAt)
      return
    }
    const { clock } = this.options
    const kernel = createKernel(host, {
      onError: (error) => {
        this.boundary.reported(error)
      },
    })
    // The core reads the configuration in effect each time it needs it (spec §5.6): the driver's, which a reload not in
    // effect leaves as it was; before the start's reload has run, the one it is about to apply.
    const inEffect = (): Config => this.driver?.inEffect ?? config
    const { problems, log } = this
    // Message content is logged as the configuration in effect says (spec §17 item 3); never before one is.
    log.showContent(() => inEffect().log.include_content)
    const writeConfig = this.config.write.bind(this.config)
    const scopes = new SessionScopes(kernel.root)
    const dispatch = new Dispatch({
      root: kernel.root,
      scopes,
      problems,
      clock,
      resource: this.dispatching,
      fault: this.faulted,
    })
    let core: Core
    try {
      core = new Core(store, {
        clock,
        config: inEffect,
        home: homedir(),
        log,
        hooks: kernel.root,
        events: coreOutlet(dispatch, this.faulted),
        scopes: coreScopes(dispatch, scopes),
        threads: topicPort(kernel.root),
        writeConfig,
        pairing: this.pairing,
      })
    } catch (error) {
      // The store refused the core's first writes, which clear what the previous run left (spec §3.4 start order step
      // 4): a fault of the host, as a recovery that throws is, before any plugin is installed.
      this.faulted(error)
      return
    }
    const adapters = new Adapters((agent, running) => {
      log.write('info', 'core.adapter-changed', { detail: { agent, running } })
      core.adapterChanged(agent, running)
    })
    const endpoints = new SessionEndpoints({ root: kernel.root, explain: () => kernel.explain(), log })
    this.driver = new Driver({
      kernel,
      core,
      queue: this.queue,
      problems,
      clock,
      log,
      pluginRoots: this.options.pluginRoots,
      cacheRoot: this.options.dirs.cache,
      installed: () => installedDirs(this.options.dirs.config),
      status: () => this.status(),
      applied: () => {
        core.configChanged()
      },
      changed: (sections) => {
        dispatch.emit(observed['config.changed'], 'root', sections)
      },
      failed: (plugin) => this.boundary.failed(plugin),
      committed: (plugins) => {
        endpoints.committed(plugins)
        adapters.changed(kernel.explain().taps)
      },
    })
    this.engine = kernel
    this.sender = dispatch
    this.core = core
    this.sessionScopes = scopes
    this.sessionEndpoints = endpoints
    this.installing = this.install(this.driver, dispatch, core, config, readAt)
  }

  /**
   * Steps 4 to 7 of the start order (spec §3.4), all before the socket opens: `core`, then the plugins, then the check
   * after loading; then the host notices raised so far, at the start or while the configuration stalled the bridge, go
   * to the plugins once, and every later one as it is raised (spec §5.4 `host.notice`); then the core's own recovery,
   * unless the bridge is stopping (ticket 53): the kernel is closed or closing, so routing would turn every message left
   * `received` away, and the next start routes them instead; a stop that comes while it runs ends it before the next
   * message. A recovery that throws is a fault of the host, as a lifecycle item that throws is: the store refused the
   * core's first transaction.
   */
  private async install(driver: Driver, dispatch: Dispatch, core: Core, config: Config, readAt: string): Promise<void> {
    const ok = await driver.start(config, readAt)
    if (ok) {
      this.problems.release((notice) => {
        dispatch.emit(observed['host.notice'], 'root', notice)
      })
    }
    if (this.stopping) return
    try {
      await core.recover(() => this.stopping)
    } catch (error) {
      this.faulted(error)
      return
    }
    if (ok && this.announced) this.log.write('info', 'bridge.resumed')
  }

  /**
   * The first step of stopping: the configuration is no longer watched, the driver takes what the kernel's close cuts
   * short as no failure, the dispatch queue aborts its calls in flight and records no more refusals, and the fault
   * boundary disables and retries no plugin any more.
   */
  private quiet(): void {
    this.config.stop()
    this.boundary.close()
    this.driver?.close()
    this.sender?.close()
  }

  /** The core's timers cancelled, so that nothing it counted runs once stopped, and then the state store closed. */
  private closeStore(): void {
    this.core?.close()
    this.store?.close()
  }

  /**
   * Stops (spec §3.4 "收尾"): no new connections → the release signal, so held requests answer → root.close() → settled() → the core's timers cancelled → the state store closed → the requests
   * already taken answered → the socket, the admin token and bridge.pid removed → the lock released → exit 0. Past
   * STOP_LIMIT_MS it exits 1 instead, and what finishes later exits nothing. A second signal while stopping changes
   * nothing. A bridge the store stalled has no kernel and no store to close; one the configuration stalled closes its
   * store.
   */
  async stop(signal: StopSignal): Promise<void> {
    if (this.stopping) return
    this.stopping = true
    this.log.write('info', 'bridge.stopping', { detail: { signal } })
    const cancel = this.options.clock.setTimeout(() => {
      this.late = true
      this.log.write('error', 'bridge.stop-timeout', { detail: { limitMs: STOP_LIMIT_MS } })
      this.options.exit(1)
    }, STOP_LIMIT_MS)
    this.quiet()
    const served = this.server === undefined ? undefined : stopServing(this.server)
    this.sessionEndpoints?.close()
    await this.engine?.root.close()
    await this.idle()
    await this.engine?.settled()
    this.closeStore()
    await served
    for (const file of [this.files.socket, this.files.token, this.files.pid]) rmSync(file, { force: true })
    releaseLock(this.lock)
    cancel()
    if (this.late) return
    this.log.write('info', 'bridge.stopped')
    this.options.exit(0)
  }
}

/** How many session scopes are open (spec §18 "会话"), as the kernel's explain() lists them; none without a kernel. */
function sessionScopes(explain: Explain | undefined): number {
  return explain?.scopes.children.filter((child) => child.kind === 'session').length ?? 0
}

function privateDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  chmodSync(path, 0o700)
}

/** Writes `text` to a new file only its owner can read: a file left at `path` is replaced, not reused with its mode. */
function privateFile(path: string, text: string): void {
  rmSync(path, { force: true })
  writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
  chmodSync(path, 0o600)
}
