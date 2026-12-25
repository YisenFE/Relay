// The configuration driver (spec §5.2 "配置驱动"): it installs the plugins by the configuration, and installs them again
// when the configuration changes. It records which configuration each plugin's object was built from; a reload builds
// a new object for each plugin that is on and should now get something else, and nothing for the others. A reload is
// one item of the host's lifecycle queue, worked out when it runs; of the reloads still waiting there only the last is
// made. Its steps: upgrade the running plugins among them in one use(), which fails the whole reload when the kernel
// refuses it; then give the others their new objects in one use(); then disable the plugins the configuration turned
// off; then the check after loading. The start (spec §3.4, start order steps 5 and 6) is a reload from an empty
// configuration: nothing runs yet, so it only starts plugins, by the same code. Each object it builds gets a store
// handle and a report port of its own, which it switches as the object is taken, replaced or stopped.

import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { type AnyPlugin, type Kernel, KernelError } from '@excitedjs/dreamux-kernel'
import type { Core } from '../core/core.ts'
import type { PluginStore } from '../core/plugin-store.ts'
import type { Clock } from './clock.ts'
import { type Config, pluginEnabled, SECTIONS } from './config-schema.ts'
import type { host, Section } from './contract.ts'
import { corePlugin } from './core-plugin.ts'
import { RETRY_TEXT, recovery } from './fault.ts'
import type { LifecycleQueue } from './lifecycle.ts'
import {
  buildPlugin,
  FIX_AND_RESTART,
  loadPlugin,
  type PluginDir,
  pluginDirs,
  type Shadowed,
  sliceConfig,
} from './loader.ts'
import type { Log } from './log.ts'
import type { Problems } from './problems.ts'
import { type PluginReport, type ReportPort, Reports } from './reports.ts'
import { type Clash, clashes, losers } from './self-check.ts'
import type { AdminStatus } from './server.ts'

/** What the driver works with. */
export interface DriverParts {
  readonly kernel: Kernel<typeof host.members>
  readonly core: Core
  readonly queue: LifecycleQueue
  readonly problems: Problems
  readonly clock: Clock
  /** The host's log: each plugin's factory gets a view of it bound to the plugin's name. */
  readonly log: Log
  /** Where the plugins are loaded from, in order: a name in two of them is the earlier one's (spec §5.2 "加载器"). */
  readonly pluginRoots: readonly string[]
  /** The cache root: each plugin's factory gets `<cacheRoot>/<name>` as its `cacheDir`, made by no one but the plugin. */
  readonly cacheRoot: string
  /** Reads the config directories the mod was installed into, again at each call: every factory gets it as `installed`. */
  readonly installed: () => readonly string[]
  /** The status summary as of the call: every factory gets it as `status`. */
  readonly status: () => AdminStatus
  /** A reload put a configuration into effect whose `sections` differ from the one before (spec §5.4 `config.changed`). */
  changed(sections: Partial<Config>): void
  /** Called as a reload's configuration becomes the one in effect, before what else the reload changes runs. */
  applied(): void
  /**
   * `plugin` failed to activate in a reload's step 2: the fault boundary retries it a minute later (spec §5.2 "激活失败同样
   * 处理"). Returns what voids that retry, which the driver calls once it holds, starts or turns off the plugin otherwise.
   */
  failed(plugin: string): () => void
  /**
   * The kernel took a lifecycle operation on `plugins`: an upgrade committed, plugins started, enabled or disabled. The
   * session endpoints release the calls the plugins it retired were serving (spec §5.2 "本机接口", 放手信号).
   */
  committed(plugins: readonly string[]): void
}

/**
 * Why the host keeps a plugin disabled: the fault boundary paused it until its retry, or stopped it for good (ticket
 * 31), or it tapped a key another plugin taps (the check after loading). A stopped or clashing plugin comes back when
 * what it reads changes, when `plugins.<name>` is turned off and on, or when the bridge restarts.
 */
export type HoldKind = 'paused' | 'stopped' | 'clash'

export interface Hold {
  readonly kind: HoldKind
  /** Why, in words the user reads. */
  readonly message: string
}

/** A configuration that validated but is not in effect, because the kernel refused to upgrade the running plugins. */
export interface Rejection {
  /** When it was read; ISO 8601, UTC. */
  readonly readAt: string
  /** Says the configuration is not in effect, and why. */
  readonly message: string
}

/** A plugin the kernel has an object of, built by the driver: from which sections, with which store handle and port. */
interface Installed {
  readonly sections: readonly Section[]
  /** The content of `sections` the object was built from, by section name. */
  readonly config: Readonly<Record<string, unknown>>
  /** The handle the object's factory got. */
  readonly store: PluginStore
  /** The report port the object's factory got. */
  readonly port: ReportPort
}

/** A plugin object built for a batch. */
interface Built extends Installed {
  readonly name: string
  readonly object: AnyPlugin
}

/** A configuration to apply, and when it was read. */
interface Wanted {
  readonly config: Config
  readonly readAt: string
}

/** A hold, with the pending retry it cancels when it ends. */
interface Held extends Hold {
  readonly cancel: () => void
}

/** A batch the kernel refused at validation, for the plugin it names. */
interface Refusal {
  readonly name: string
  readonly code: string
  readonly message: string
  /** Whether the plugin it names is in the batch; not when its clash or cycle runs through a plugin already installed. */
  readonly inBatch: boolean
}

/** Plugins the latest reload could not start, as the kernel refused their batch naming a plugin outside it. */
export interface Unstarted {
  /** Sorted. */
  readonly plugins: readonly string[]
  /** Which, why in the kernel's words, and that the next save tries them again. */
  readonly message: string
}

/** Says the configuration in effect is still the one before: the start of every reload failure's message. */
export const NOT_IN_EFFECT = '配置没有生效'

export class Driver {
  private readonly parts: DriverParts
  /** By plugin, for each the kernel has an object of that the driver built and the configuration has not turned off. */
  private readonly installed: Map<string, Installed>
  private readonly holds: Map<string, Held>
  /** Plugins whose code the loader or the kernel refused: not tried again before a restart, which a fix needs. */
  private readonly refused: Set<string>
  /** Handles waiting to be switched off until the kernel has disposed what it retired. */
  private readonly retiring: Set<Promise<void>>
  /** The latest report of each plugin, through the ports its objects got. */
  private readonly reports: Reports
  /** The names under `plugins` with no plugin directory, as of the last reload: each is noticed once as it appears. */
  private strangers: ReadonlySet<string>
  /** The plugin directories shadowed as of the last reload: each is noticed once as it appears. */
  private shadows: ReadonlySet<string>
  /** The reload waiting in the queue, not started yet: a later one only changes what it applies. */
  private pending: { wanted: Wanted; readonly done: Promise<boolean> } | undefined
  /** When the configuration in effect was read; null before the start's reload has run. */
  private appliedAt: string | null
  /** The configuration in effect: the latest whose step 1 succeeded; undefined before the start's reload has run. */
  private applied: Config | undefined
  private rejection: Rejection | null
  private unstarting: Unstarted | null
  /** Set when the bridge stops: a use() the kernel's close cuts short is no reload failure. */
  private closed: boolean

  constructor(parts: DriverParts) {
    this.parts = parts
    this.installed = new Map()
    this.holds = new Map()
    this.refused = new Set()
    this.retiring = new Set()
    this.reports = new Reports()
    this.strangers = new Set()
    this.shadows = new Set()
    this.pending = undefined
    this.appliedAt = null
    this.applied = undefined
    this.rejection = null
    this.unstarting = null
    this.closed = false
  }

  /**
   * The content of the sections the installed object of `plugin` was built from, by section name (spec §5.2 "要动谁");
   * undefined for a plugin never installed, refused, or turned off by the configuration.
   */
  builtWith(plugin: string): Readonly<Record<string, unknown>> | undefined {
    return this.installed.get(plugin)?.config
  }

  /**
   * The latest report of `plugin`'s current object (spec §5.2 "工厂收到的东西", `report`); undefined when it has made
   * none, and once the plugin stopped.
   */
  reported(plugin: string): PluginReport | undefined {
    return this.reports.of(plugin)
  }

  /** Why the host keeps `plugin` disabled; undefined when it does not. */
  held(plugin: string): Hold | undefined {
    const held = this.holds.get(plugin)
    return held === undefined ? undefined : { kind: held.kind, message: held.message }
  }

  /**
   * Whether a fault of `plugin` counts against it: the driver installed it, the configuration has it on, and the host
   * keeps it disabled for nothing. A plugin turned off, held as clashing, or waiting for a retry is left as it is.
   */
  liable(plugin: string): boolean {
    return this.installed.has(plugin) && !this.holds.has(plugin)
  }

  /** When the configuration in effect was read (ISO 8601, UTC); null before the start's reload has run. */
  get loadedAt(): string | null {
    return this.appliedAt
  }

  /** The plugins the latest reload's step 2 could not start for a refusal naming a plugin outside them; null when none. */
  get unstarted(): Unstarted | null {
    return this.unstarting
  }

  /**
   * The configuration in effect (spec §5.2 "配置驱动"): the latest one whose step 1 succeeded, from then on, so that the
   * plugins step 2 starts see it; one the kernel refused never is. Undefined before the start's reload has run.
   */
  get inEffect(): Config | undefined {
    return this.applied
  }

  /** The latest configuration the kernel refused, and why; null once a later one is in effect. */
  get rejected(): Rejection | null {
    return this.rejection
  }

  /**
   * The start (spec §3.4, start order steps 4 to 6): `core`, then a reload of `config` read at `readAt`, both queued at
   * once, so that a configuration read meanwhile is applied after. Resolves to whether both ran without a fault of the
   * host.
   */
  async start(config: Config, readAt: string): Promise<boolean> {
    const core = this.parts.queue.run(async () => {
      await this.parts.kernel.use(corePlugin(this.parts.core))
    })
    const plugins = this.reload(config, readAt)
    return (await core) && (await plugins)
  }

  /**
   * Applies `config`, read at `readAt`, in a reload queued behind the lifecycle items before it; a reload already
   * waiting there and not started takes `config` instead, so that of the reloads waiting only the last is made.
   * Resolves once that reload has run: to whether it ran without a fault of the host.
   */
  reload(config: Config, readAt: string): Promise<boolean> {
    const wanted = { config, readAt }
    if (this.pending === undefined) this.pending = { wanted, done: this.parts.queue.run(async () => this.next()) }
    else this.pending.wanted = wanted
    return this.pending.done
  }

  /**
   * Keeps `plugin` disabled for `hold`, in the lifecycle queue: the fault boundary's way in (ticket 31). `cancel`
   * cancels its pending retry, called when the hold ends: when the driver gives the plugin a new object, turns it off,
   * or holds it for another reason.
   */
  async suspend(plugin: string, hold: Hold, cancel: () => void = nothing): Promise<boolean> {
    return this.parts.queue.run(async () => this.hold(plugin, { ...hold, cancel }))
  }

  /**
   * The fault boundary's retry of `plugin` (spec §5.2 "故障边界", "停用和重试"), in the lifecycle queue: unless `live`
   * says the hold it was set for has ended meanwhile (the driver started the plugin, turned it off or held it otherwise,
   * or the bridge is stopping), the hold ends, the plugin's store handle is switched on again and the kernel enables the
   * same object, whose reports are put aside until it is known to run; then the check after loading. A plugin that does
   * not start gets a host notice.
   */
  async retry(plugin: string, live: () => boolean): Promise<boolean> {
    return this.parts.queue.run(async () => this.again(plugin, live))
  }

  /** Resolves once the lifecycle queue is empty and the handles of what it retired are switched off. */
  async idle(): Promise<void> {
    await this.parts.queue.idle()
    await Promise.all(this.retiring)
  }

  /** The bridge is stopping: what the kernel's close cuts short from now on is not a failure. */
  close(): void {
    this.closed = true
  }

  /** One retry (Driver.retry), as an item of the lifecycle queue. */
  private async again(name: string, live: () => boolean): Promise<void> {
    const installed = this.installed.get(name)
    // The configuration in effect has the plugin on: the reload that turned it off cleared its record and ended its
    // hold in step 3. A plugin held with no record (one the configuration had turned off already) is left as it is.
    if (!live() || installed === undefined) return
    this.release(name)
    // The handle is switched off once the kernel has disposed what the hold retired: wait for that, then switch it on.
    await Promise.all(this.retiring)
    installed.store.usable = true
    installed.port.aside()
    const before = this.running()
    const failing = this.failing()
    try {
      await this.parts.kernel.enable(name)
    } catch (error) {
      if (this.closed) return
      if (!(error instanceof KernelError) || error.code !== 'ACTIVATION_FAILED') throw error
    }
    this.parts.committed([name])
    // Unless it failed again, it is the current object once more: what it reported meanwhile is recorded, and the rest.
    if (!this.retried(name)) installed.port.on()
    // A dependent the kernel activated along with it and that failed is retried in its turn.
    this.report([], new Set([...failing, name]))
    await this.check(before, [])
  }

  /**
   * A host notice for a plugin a retry did not start: failed again, or waiting for another. Returns whether it failed
   * again.
   */
  private retried(name: string): boolean {
    const plugin = this.parts.kernel.explain().plugins.find((p) => p.name === name)
    const reason = plugin?.reason ?? ''
    if (plugin?.state === 'failed') {
      this.parts.problems.notice(
        'plugin.retry-failed',
        `插件 ${name} 重试后仍然没有启动：${reason}；留在 failed。${recovery(name)}`,
        { plugin: name },
      )
      return true
    } else if (plugin?.state === 'inactive') this.noticeInactive(name, reason)
    return false
  }

  private async next(): Promise<void> {
    const { pending } = this
    this.pending = undefined
    if (pending !== undefined) await this.apply(pending.wanted)
  }

  /** One reload (spec §5.2 "配置驱动", the four steps). */
  private async apply({ config, readAt }: Wanted): Promise<void> {
    const { dirs, shadowed } = pluginDirs(this.parts.pluginRoots)
    this.noticeShadowed(shadowed)
    this.noticeStrangers(config, dirs)
    const before = this.running()
    const moved = dirs.filter((plugin) => this.moves(plugin.name, config))
    const upgraded = await this.upgrade(
      moved.filter((plugin) => before.has(plugin.name)),
      config,
      readAt,
    )
    if (upgraded === undefined) return
    const previous = this.applied
    this.appliedAt = readAt
    this.applied = config
    this.parts.applied()
    this.rejection = null
    await this.startIdle(moved, config)
    await this.disableOff(config)
    await this.check(before, upgraded)
    this.tellChanged(previous, config)
  }

  /**
   * Once a reload has put `config` into effect, the sections that differ from those of `previous` are sent as
   * config.changed; none at the start, whose reload has nothing before it, and none when no section changed.
   */
  private tellChanged(previous: Config | undefined, config: Config): void {
    if (previous === undefined) return
    const sections = SECTIONS.filter((section) => !isDeepStrictEqual(previous[section], config[section]))
    if (sections.length > 0) this.parts.changed(sliceConfig(config, sections))
  }

  /** Whether a reload to `config` gives `name` a new object: it is on, its code was not refused, and it should get other sections than it got. */
  private moves(name: string, config: Config): boolean {
    if (!pluginEnabled(config, name) || this.refused.has(name)) return false
    const installed = this.installed.get(name)
    return installed === undefined || !isDeepStrictEqual(installed.config, sliceConfig(config, installed.sections))
  }

  /**
   * The plugins of the driver's running now: active or degraded. Not `core`, which it never builds: a directory named
   * so goes to step 2, where the loader refuses it.
   */
  private running(): Set<string> {
    const live = this.parts.kernel.explain().plugins.filter((p) => p.state === 'active' || p.state === 'degraded')
    return new Set(live.map((plugin) => plugin.name).filter((name) => this.installed.has(name)))
  }

  /**
   * Step 1: the running plugins of `plugins` get their objects for `config` in one use(). Resolves to the names
   * upgraded; undefined when the reload ends here: a factory failed or the kernel refused the batch (the configuration
   * read at `readAt` is not in effect, nothing changed), or the bridge is stopping.
   */
  private async upgrade(plugins: readonly PluginDir[], config: Config, readAt: string): Promise<string[] | undefined> {
    if (plugins.length === 0) return []
    const batch: Built[] = []
    for (const plugin of plugins) {
      const built = await this.tryBuild(plugin, config)
      if (typeof built === 'string') {
        this.fail(readAt, built)
        return undefined
      }
      batch.push(built)
    }
    const names = batch.map((plugin) => plugin.name)
    const replaced = this.setAside(batch)
    try {
      await this.parts.kernel.use(batch.map((plugin) => plugin.object))
    } catch (error) {
      this.kept(batch, replaced)
      if (this.closed) return undefined
      if (!(error instanceof KernelError)) throw error
      this.fail(readAt, `在跑的插件换代被内核拒绝（${error.code}）${inSession(error)}：${error.message}`)
      return undefined
    }
    this.parts.committed(names)
    for (const plugin of batch) this.commit(plugin)
    return names
  }

  /**
   * The report ports of the objects an upgrade to `batch` replaces, each set aside while it runs: the kernel commits
   * before use() resolves, and may dispose an old object before then, so that nothing tells which of its reports came
   * after the commit (src/host/reports.ts).
   */
  private setAside(batch: readonly Built[]): ReportPort[] {
    const replaced = batch.flatMap((plugin) => this.installed.get(plugin.name)?.port ?? [])
    for (const port of replaced) port.aside()
    return replaced
  }

  /**
   * The kernel refused to upgrade to `batch`: the objects it would have `replaced` stay current, and what they reported
   * meanwhile is recorded. The new objects' setups may have run while they were staged: what they left behind must
   * neither write nor report.
   */
  private kept(batch: readonly Built[], replaced: readonly ReportPort[]): void {
    for (const plugin of batch) {
      plugin.store.usable = false
      plugin.port.off()
    }
    for (const port of replaced) port.on()
  }

  /** Ends a reload in step 1: the configuration read at `readAt` is recorded as not in effect, with a host notice saying why. */
  private fail(readAt: string, why: string): void {
    const message = `${NOT_IN_EFFECT}：${why}；生效的仍是上一份`
    this.rejection = { readAt, message }
    this.parts.problems.notice('config.rejected', message)
  }

  /**
   * Step 2: the plugins of `moved` that are not running now get their objects for `config` in one use(). A batch the
   * kernel refuses at validation is submitted again without the plugin it names, which gets a host notice, until it is
   * taken. Once taken, what became of each plugin is read from explain(): one whose setup failed is `failed`, one that
   * waits for another is `inactive`, each with a notice, and neither holds back the others or fails the reload.
   */
  private async startIdle(moved: readonly PluginDir[], config: Config): Promise<void> {
    const running = this.running()
    const batch: Built[] = []
    for (const plugin of moved.filter(({ name }) => !running.has(name))) {
      const built = await this.build(plugin, config)
      if (built !== undefined) batch.push(built)
    }
    this.unstarting = null
    const failing = this.failing()
    const taken = await this.submit(batch)
    for (const plugin of taken) this.commit(plugin)
    this.report(
      taken.map((plugin) => plugin.name),
      failing,
    )
  }

  /** Step 3: the plugins `config` turns off are disabled, their records and reports cleared and their holds ended. */
  private async disableOff(config: Config): Promise<void> {
    for (const [name, installed] of this.installed) {
      if (pluginEnabled(config, name)) continue
      await this.parts.kernel.disable(name)
      this.parts.committed([name])
      installed.port.stop()
      this.installed.delete(name)
      this.retire(installed.store)
      this.release(name)
    }
  }

  /**
   * Step 4, the check after loading: of each key of a keyed hook that two plugins tap, the plugins that were not
   * running `before` this reload are disabled, or when all were, those it `upgraded`; each with a host notice, held
   * as clashing (spec §5.2, the table's "加载后自查" row).
   */
  private async check(before: ReadonlySet<string>, upgraded: readonly string[]): Promise<void> {
    const losing = new Map<string, string>()
    for (const clash of clashes(this.parts.kernel.explain().taps)) {
      const lost = losers(clash, before, upgraded)
      this.parts.problems.notice('plugin.key-clash', clashText(clash, lost), { ...clash, disabled: lost })
      for (const name of lost)
        losing.set(name, `和 ${others(clash, name)} 挂了钩子 ${clash.hook} 的同一个键 ${clash.key}`)
    }
    for (const [name, message] of losing) await this.hold(name, { kind: 'clash', message, cancel: nothing })
  }

  /**
   * Disables `name`, switches its handle off, clears its report and keeps its record, so that a change of what it reads
   * brings it back.
   */
  private async hold(name: string, held: Held): Promise<void> {
    await this.parts.kernel.disable(name)
    this.parts.committed([name])
    const installed = this.installed.get(name)
    if (installed !== undefined) {
      this.retire(installed.store)
      installed.port.stop()
    }
    this.release(name)
    this.holds.set(name, held)
  }

  /**
   * Switches `store` off once the kernel has disposed everything it retired by then: the object it was built for was
   * replaced or disabled, but its calls in flight may finish until the drain is over, and its dispose() may still
   * write, as its `ctx` works until it is disposed (kernel spec, STALE). The fault boundary's enable, a minute later,
   * switches it on again (ticket 31).
   */
  private retire(store: PluginStore): void {
    const done = this.parts.kernel.settled().then(() => {
      this.retiring.delete(done)
      store.usable = false
    })
    this.retiring.add(done)
  }

  /** Ends the hold on `name`, if any, cancelling its pending retry. */
  private release(name: string): void {
    this.holds.get(name)?.cancel()
    this.holds.delete(name)
  }

  /**
   * `plugin`'s new object is the kernel's: the handle and the report port of the one it replaced are switched off, its
   * own port records what it reports, and its hold ends.
   */
  private commit(plugin: Built): void {
    const replaced = this.installed.get(plugin.name)
    if (replaced !== undefined) {
      this.retire(replaced.store)
      replaced.port.off()
    }
    const { sections, config, store, port } = plugin
    this.installed.set(plugin.name, { sections, config, store, port })
    port.on()
    this.release(plugin.name)
  }

  /**
   * One host notice for each name under `plugins` with no plugin directory that was not there at the last reload
   * (spec §16.1: a misspelt name is told once, as it appears).
   */
  private noticeStrangers(config: Config, dirs: readonly PluginDir[]): void {
    const names = new Set(dirs.map((plugin) => plugin.name))
    const strangers = new Set(Object.keys(config.plugins).filter((name) => !names.has(name)))
    for (const name of strangers) {
      if (this.strangers.has(name)) continue
      this.parts.problems.notice('config.unknown-plugin', `plugins 下的 ${name} 没有对应的插件目录，已忽略`, {
        plugin: name,
      })
    }
    this.strangers = strangers
  }

  /**
   * One host notice for each plugin directory left out for one of the same name in an earlier plugin root, that was not
   * left out at the last reload (spec §5.2 "加载器"): which two directories, and which is loaded. Whether the
   * configuration has the plugin on or off, as the roots tell it without importing anything.
   */
  private noticeShadowed(shadowed: readonly Shadowed[]): void {
    for (const { name, used, ignored } of shadowed) {
      if (this.shadows.has(ignored)) continue
      const message = `插件 ${name} 的目录在两个插件根目录里都有：装的是靠前的 ${used}，不装 ${ignored}`
      this.parts.problems.notice('loader.shadowed', message, { plugin: name, used, ignored })
    }
    this.shadows = new Set(shadowed.map((shadow) => shadow.ignored))
  }

  /**
   * Loads the plugin in the directory `plugin` and builds its object for `config`; undefined, with a host notice, when
   * it cannot be loaded, or its factory fails or names it otherwise (spec §5.2 "加载器"). Such a plugin is not tried
   * again: its code is at fault, and new code needs a restart.
   */
  private async build(plugin: PluginDir, config: Config): Promise<Built | undefined> {
    const built = await this.tryBuild(plugin, config)
    if (typeof built !== 'string') return built
    const { name, dir } = plugin
    const file = join(dir, 'index.ts')
    this.refused.add(name)
    this.parts.problems.notice('loader.rejected', `${built}，没有装上；${FIX_AND_RESTART}`, { plugin: name, file })
    return undefined
  }

  /**
   * The object of the plugin in `plugin` built for `config`, given its sections, a new store handle, its log, the
   * clock, a new report port (`report` and `current`), its cache directory, `installed` and `status`; or why not.
   */
  private async tryBuild(plugin: PluginDir, config: Config): Promise<Built | string> {
    const { name } = plugin
    const loaded = await loadPlugin(plugin)
    if (typeof loaded === 'string') return loaded
    const { clock, core, log, cacheRoot, installed, status } = this.parts
    const slice = sliceConfig(config, loaded.sections)
    const store = core.store(name)
    const port = this.reports.port(name)
    const cacheDir = join(cacheRoot, name)
    const object = buildPlugin(loaded, {
      config: slice,
      store,
      log: log.bound(name),
      clock,
      report: port.report,
      current: port.current,
      cacheDir,
      installed,
      status,
    })
    if (typeof object === 'string') return object
    return { name, object, sections: loaded.sections, config: slice, store, port }
  }

  /**
   * Submits `batch` until the kernel takes what is left of it; resolves to what it took, none once it closed. What it
   * refused never ran, so its handles need no switching off. A refusal naming a plugin outside the batch (a cycle or a
   * clash through a plugin already installed) cannot be pinned on one member: none of what is left starts, with a host
   * notice, and the next reload tries them again, since a change of the configuration may be what lifts it.
   */
  private async submit(batch: readonly Built[]): Promise<readonly Built[]> {
    let left = batch
    while (left.length > 0) {
      const outcome = await this.use(left)
      if (outcome === 'taken') {
        this.parts.committed(left.map((plugin) => plugin.name))
        return left
      }
      if (outcome === 'closed') return []
      if (!outcome.inBatch) {
        this.unstart(left, outcome)
        return []
      }
      this.refused.add(outcome.name)
      this.parts.problems.notice(
        'plugin.refused',
        `插件 ${outcome.name} 被内核拒绝（${outcome.code}）：${outcome.message}，没有装上；${FIX_AND_RESTART}`,
        { plugin: outcome.name, code: outcome.code },
      )
      left = left.filter((plugin) => plugin.name !== outcome.name)
    }
    return left
  }

  /**
   * One use() of `batch`: taken (a setup that failed does not make it untaken), refused for the plugin the kernel names,
   * or 'closed' when the bridge is stopping. Anything else is a fault of the host, thrown on.
   */
  private async use(batch: readonly Built[]): Promise<'taken' | 'closed' | Refusal> {
    try {
      await this.parts.kernel.use(batch.map((plugin) => plugin.object))
      return 'taken'
    } catch (error) {
      if (!(error instanceof KernelError)) throw error
      if (error.code === 'ACTIVATION_FAILED') return 'taken'
      if (error.code === 'SCOPE_CLOSED') return 'closed'
      if (error.phase !== 'validate' || error.plugin === undefined) throw error
      const { plugin } = error
      const inBatch = batch.some((built) => built.name === plugin)
      return { name: plugin, code: error.code, message: error.message, inBatch }
    }
  }

  /** None of `left` starts: the kernel refused it for `refusal`, which names a plugin outside it. */
  private unstart(left: readonly Built[], refusal: Refusal): void {
    const plugins = left.map((plugin) => plugin.name).toSorted()
    const why = `内核拒绝了这一批（${refusal.code}），点名的 ${refusal.name} 不在这一批里：${refusal.message}`
    const message = `插件 ${plugins.join('、')} 没有启动：${why}；下次改配置时再试`
    this.unstarting = { plugins, message }
    this.parts.problems.notice('plugin.batch-refused', message, { plugins, plugin: refusal.name, code: refusal.code })
  }

  /**
   * A notice for each plugin of `names` that did not start, and for each other plugin of the driver's that failed since
   * `failing` was read (one the kernel activated along with them): one that failed waits for its retry, one left
   * inactive waits for another.
   */
  private report(names: readonly string[], failing: ReadonlySet<string>): void {
    for (const plugin of this.parts.kernel.explain().plugins) {
      const reason = plugin.reason ?? ''
      const ours = names.includes(plugin.name)
      if (plugin.state === 'failed' && (ours || this.newly(plugin.name, failing))) this.retryFailed(plugin.name, reason)
      else if (plugin.state === 'inactive' && ours) this.noticeInactive(plugin.name, reason)
    }
  }

  /** Whether `name` is a plugin of the driver's that was not failed when `failing` was read. */
  private newly(name: string, failing: ReadonlySet<string>): boolean {
    return !failing.has(name) && this.installed.has(name)
  }

  /** The plugins the kernel has failed now. */
  private failing(): Set<string> {
    const failed = this.parts.kernel.explain().plugins.filter((plugin) => plugin.state === 'failed')
    return new Set(failed.map((plugin) => plugin.name))
  }

  /**
   * `name` failed to activate: it has stopped, which clears its report; a host notice, and a hold until the fault
   * boundary retries it (spec §5.2).
   */
  private retryFailed(name: string, reason: string): void {
    this.installed.get(name)?.port.stop()
    this.parts.problems.notice('plugin.failed', `插件 ${name} 启动失败：${reason}；${RETRY_TEXT}`, { plugin: name })
    this.holds.set(name, { kind: 'paused', message: '启动失败', cancel: this.parts.failed(name) })
  }

  /** A host notice saying `name` did not start, and what it waits for. */
  private noticeInactive(name: string, reason: string): void {
    this.parts.problems.notice('plugin.inactive', `插件 ${name} 没有启动，在等：${reason}`, { plugin: name })
  }
}

/** Where a session scope's path starts (spec §5.3): `root/session:<session>`. */
const SESSION_SCOPE = 'root/session:'

/**
 * Names the session whose scope the new version could not be built in, when that is why an upgrade failed (spec §5.3,
 * §5.2 "配置驱动"): the scope of `error` or of an error it wraps is that session's. The scope is left open, and the
 * reload is not tried again without it: the reload succeeds once that terminal is closed and the configuration saved
 * again. Empty otherwise.
 */
function inSession(error: KernelError): string {
  for (let at: unknown = error; at instanceof KernelError; at = at.cause) {
    if (at.scope?.startsWith(SESSION_SCOPE) === true)
      return `：新版本在会话 ${at.scope.slice(SESSION_SCOPE.length)} 的作用域里建不出来，那个会话的终端关掉后再保存一次配置即可`
  }
  return ''
}

/** A hold with no retry to cancel. */
function nothing(): void {
  // Nothing is pending.
}

/** The host notice of a clash: which plugins, which hook, which key, and which were disabled. */
function clashText(clash: Clash, lost: readonly string[]): string {
  const who = clash.plugins.join('、')
  return `插件 ${who} 挂了钩子 ${clash.hook} 的同一个键 ${clash.key}：停用了 ${lost.join('、')}；改到它的配置或重启桥接程序后再试`
}

/** The plugins of `clash` other than `name`. */
function others(clash: Clash, name: string): string {
  return clash.plugins.filter((plugin) => plugin !== name).join('、')
}
