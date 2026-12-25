// The fault boundary (spec §5.2 "故障边界", decision ticket 05): a process-level uncaught exception that a plugin threw
// disables that plugin alone, and the bridge runs on. The plugin is the one of the topmost frame of the error's own stack
// that lies in a plugin directory, under any of the plugin roots; the error's `cause` and KernelError.plugin are not
// read, so that a plugin that called another's service and did not catch its error is the one stopped (prototype B,
// R4). The first time, the plugin is paused and enabled again a minute later; a second fault within an hour stops it
// for good, until the bridge restarts or the configuration it reads changes. A fault on no plugin's frame (the host's,
// the core's, shared code) ends the process: one line to stderr, exit 1, and launchd starts it again. A plugin that
// failed to activate is retried once, a minute later, the same way.
//
// Only uncaught exceptions count. What the kernel reports to onError is isolated already: it goes to the log and the
// recent problems. An unhandled rejection is logged. An uncaught KernelError that says another plugin is gone, this one
// was replaced, or its call ran out (INACTIVE, STALE, SCOPE_CLOSED, ABORTED, TIMEOUT) is logged and does not count.
//
// The boundary decides at once, in the process event's callback, and leaves disabling and enabling to the driver, whose
// lifecycle queue runs them one at a time in an AsyncResource made at the start (prototype B, R4: a disable asked for
// from the callback of a fault a running setup() caused is refused as REENTRANT). The upstream fault.ts was not at hand
// for this ticket; this is written from the spec.

import { realpathSync } from 'node:fs'
import { resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { KernelError } from '@excitedjs/dreamux-kernel'
import type { ProcessEvents } from './bridge.ts'
import type { Clock } from './clock.ts'
import type { Driver } from './driver.ts'
import { messageOf } from '../core/store.ts'
import { errorText, type Log } from './log.ts'
import type { Problems } from './problems.ts'

/** How long a plugin the boundary disabled waits before it is enabled again. */
export const RETRY_MS = 60_000

/** A second fault of a plugin within this long of its last stops it for good. */
export const REPEAT_MS = 3_600_000

/** Why a fault of a plugin the driver did not install, or keeps disabled for another reason, does not count. */
export const NOT_RUNNING = '它没在跑：没装上、配置关着它，或因为抢键被停用'

/** What a host notice says will happen to a plugin that is waiting for its retry. */
export const RETRY_TEXT = '60 秒后重试'

export interface FaultParts {
  /** The directories the plugins are loaded from: a frame under `<root>/<name>/` of any of them is plugin `name`'s. */
  readonly pluginRoots: readonly string[]
  readonly clock: Clock
  readonly log: Log
  readonly problems: Problems
  /** The configuration driver, once the kernel is made; undefined before, and while the bridge is stalled. */
  driver(): Driver | undefined
  /** Ends the process with `code`, writing `line` to stderr first. */
  exit(code: number, line: string): void
}

/** Where a frame may name a plugin directory: a path or a file URL ending in a separator, the plugin's name after it. */
interface Root {
  readonly prefix: string
  /** Whether the name after the prefix is percent-encoded, as in a file URL. */
  readonly url: boolean
}

/** One time the boundary holds a plugin disabled, or waits to retry it: live until the hold ends. */
class Episode {
  live: boolean
  /** Cancels the retry it waits for; nothing for a plugin stopped for good. */
  private readonly cancel: () => void

  constructor(cancel: () => void) {
    this.live = true
    this.cancel = cancel
  }

  /** The hold is over: the retry it waits for, if any, is cancelled and will not run. */
  end(): void {
    this.live = false
    this.cancel()
  }
}

export class FaultBoundary {
  private readonly parts: FaultParts
  private readonly roots: readonly Root[]
  /** By plugin, the latest time the boundary held it or set its retry. */
  private readonly episodes: Map<string, Episode>
  /** By plugin, when its latest counted fault came. */
  private readonly faults: Map<string, number>
  /** Set when the bridge stops: no plugin is disabled or retried any more. */
  private closed: boolean

  constructor(parts: FaultParts) {
    this.parts = parts
    this.roots = parts.pluginRoots.flatMap(pluginRoots)
    this.episodes = new Map()
    this.faults = new Map()
    this.closed = false
  }

  /** Hears the uncaught exceptions and the unhandled rejections of `events`. */
  listen(events: ProcessEvents): void {
    events.on('uncaughtException', (error) => {
      this.uncaught(error)
    })
    events.on('unhandledRejection', (reason) => {
      this.rejected(reason)
    })
  }

  /**
   * An uncaught exception: skipped when the kernel's error says someone else is gone or the call is over; the end of
   * the process when no plugin's frame is on its stack; otherwise its plugin is paused, or stopped for good when it
   * faulted within the hour before. A fault of a plugin the boundary holds already, one the driver does not run (not
   * installed, turned off, held as clashing), or while the bridge stalls or stops, is logged and does not count.
   */
  uncaught(error: unknown): void {
    if (skipped(error)) {
      this.parts.log.write('warn', 'fault.skipped', { error })
      return
    }
    const plugin = culprit(stackOf(error), this.roots)
    if (plugin === undefined) {
      this.die('fault.unattributed', error)
      return
    }
    const driver = this.parts.driver()
    if (driver === undefined) this.ignore(error, plugin, '桥接程序在停工，没有装插件')
    else this.count(driver, plugin, error)
  }

  /** An unhandled rejection: logged, never counted. */
  rejected(reason: unknown): void {
    this.parts.log.write('error', 'fault.unhandled-rejection', { error: reason })
  }

  /**
   * What the kernel reports to onError: an error line in the log and an entry of the recent problems, never counted. A
   * setup that failed a use() or an enable() is left out of the recent problems, as the driver gives it a host notice
   * of its own. Nothing it throws reaches the kernel: the entry is made first, so a log that cannot be written leaves it.
   */
  reported(error: KernelError): void {
    try {
      if (!told(error)) this.parts.problems.remember('kernel.error', kernelText(error))
      this.parts.log.write('error', 'kernel.error', { error })
    } catch {
      // The log cannot be written; the recent problems keep the error.
    }
  }

  /**
   * `plugin` failed to activate, at the start or in a reload's step 2: it is enabled once more after RETRY_MS. Returns
   * what voids that retry, which the driver calls once it is done with the plugin otherwise.
   */
  failed(plugin: string): () => void {
    return this.later(plugin)
  }

  /** Logs `error` as `event`, writes one line to stderr and exits 1: a fault no plugin can be held for. */
  die(event: string, error: unknown): void {
    this.parts.log.write('error', event, { error })
    this.parts.exit(1, `feishu-cc: ${event}: ${firstLine(errorText(error))}`)
  }

  /** The bridge is stopping: the retries waiting are cancelled, and a plugin's fault no longer disables it. */
  close(): void {
    this.closed = true
    for (const episode of this.episodes.values()) episode.end()
  }

  /** A fault of `plugin`: paused, stopped for good, or not counted. */
  private count(driver: Driver, plugin: string, error: unknown): void {
    const why = this.ignored(plugin, driver)
    if (why !== undefined) this.ignore(error, plugin, why)
    else if (this.repeated(plugin)) this.stop(driver, plugin, error)
    else this.pause(driver, plugin, error)
  }

  /** Logs a fault of `plugin` that does not count, and why. */
  private ignore(error: unknown, plugin: string, why: string): void {
    this.parts.log.write('warn', 'fault.ignored', { error, detail: { plugin, why } })
  }

  /** Why a fault of `plugin` is not counted; undefined when it is. */
  private ignored(plugin: string, driver: Driver): string | undefined {
    if (this.closed) return '桥接程序正在收尾'
    if (this.episodes.get(plugin)?.live === true) return '它已经被故障边界停用'
    if (!driver.liable(plugin)) return NOT_RUNNING
    return undefined
  }

  /** Counts a fault of `plugin` now: whether its last counted fault came less than REPEAT_MS before. */
  private repeated(plugin: string): boolean {
    const now = this.parts.clock.now()
    const last = this.faults.get(plugin)
    this.faults.set(plugin, now)
    return last !== undefined && now - last < REPEAT_MS
  }

  /** The first fault: `plugin` is disabled, and enabled again after RETRY_MS, with a host notice saying so. */
  private pause(driver: Driver, plugin: string, error: unknown): void {
    const what = firstLine(messageOf(error))
    void driver.suspend(plugin, { kind: 'paused', message: what }, this.later(plugin))
    this.parts.problems.notice('plugin.paused', `插件 ${plugin} 抛出了没有接住的错误，已停用，${RETRY_TEXT}：${what}`, {
      plugin,
      error: what,
    })
  }

  /** A fault within REPEAT_MS of the last: `plugin` is stopped for good, with a host notice saying how it comes back. */
  private stop(driver: Driver, plugin: string, error: unknown): void {
    const what = firstLine(messageOf(error))
    const episode = new Episode(nothing)
    this.episodes.set(plugin, episode)
    const message = `一小时内第二次抛出没有接住的错误：${what}`
    void driver.suspend(plugin, { kind: 'stopped', message }, () => {
      episode.end()
    })
    this.parts.problems.notice('plugin.stopped', `插件 ${plugin} ${message}，已一直停用。${recovery(plugin)}`, {
      plugin,
      error: what,
    })
  }

  /**
   * Sets the retry of `plugin` RETRY_MS from now, which the driver runs in its queue only while this episode is live.
   * Returns what ends the episode, cancelling the retry: the driver calls it when it is done with the plugin otherwise.
   */
  private later(plugin: string): () => void {
    const episode = new Episode(
      this.parts.clock.setTimeout(() => {
        void this.parts.driver()?.retry(plugin, () => episode.live)
      }, RETRY_MS),
    )
    this.episodes.set(plugin, episode)
    return () => {
      episode.end()
    }
  }
}

/** How a plugin the boundary gave up on comes back, as the host notice says it (spec §5.2 "一直停用之后怎么恢复"). */
export function recovery(plugin: string): string {
  return `恢复办法：重启桥接程序，或改到它的配置（它读的段变了，或 plugins.${plugin} 关了再开）`
}

/** Whether an uncaught `error` is one the boundary skips: the kernel's, saying someone else is gone or the call is over. */
export function skipped(error: unknown): boolean {
  if (!(error instanceof KernelError)) return false
  return ['INACTIVE', 'STALE', 'SCOPE_CLOSED', 'ABORTED', 'TIMEOUT'].includes(error.code)
}

/**
 * The plugin of the topmost frame of `stack` that lies in a plugin directory under one of `roots`; undefined when no
 * frame does. Only the frames are read (the lines that start with `at`), never the message above them.
 */
export function culprit(stack: string, roots: readonly Root[]): string | undefined {
  for (const line of stack.split('\n')) {
    if (!line.trimStart().startsWith('at ')) continue
    for (const root of roots) {
      const name = nameAfter(line, root)
      if (name !== undefined) return name
    }
  }
  return undefined
}

/** The name of the directory right after `root` in a frame, which must hold the frame's file; undefined when none. */
function nameAfter(line: string, root: Root): string | undefined {
  const at = line.indexOf(root.prefix)
  if (at < 0) return undefined
  const name = /^([^/\\]+)[/\\]/.exec(line.slice(at + root.prefix.length))?.[1]
  if (name === undefined || !root.url) return name
  return decodeURIComponent(name)
}

/**
 * The prefixes a frame in a plugin under `root` starts with: its path and its file URL, each as given and with the
 * links resolved, as a module's frames carry its real path (or the linked one, under --preserve-symlinks).
 */
export function pluginRoots(root: string): Root[] {
  const dirs = new Set([resolve(root)])
  try {
    dirs.add(realpathSync(root))
  } catch {
    // A root that does not exist holds no plugins: its path as given is all a frame could name.
  }
  // The URLs first: a file URL holds the path too, whose name after it would be read percent-encoded.
  const urls = [...dirs].map((dir) => ({ prefix: `${pathToFileURL(dir).href}/`, url: true }))
  return [...urls, ...[...dirs].map((dir) => ({ prefix: `${dir}${sep}`, url: false }))]
}

/** The stack of `error` when it has one; a thrown value that is no Error has no frames. */
function stackOf(error: unknown): string {
  return error instanceof Error ? (error.stack ?? '') : ''
}

/** The first line of `text`. */
function firstLine(text: string): string {
  return text.split('\n', 1)[0] ?? ''
}

/**
 * Whether the kernel's `error` is the outcome of a use() or an enable() as well, which the driver tells in a host notice
 * of its own (plugin.failed, config.rejected, plugin.retry-failed).
 */
function told(error: KernelError): boolean {
  return error.code === 'ACTIVATION_FAILED' || error.code === 'UPGRADE_FAILED'
}

/** A kernel error as the recent problems show it: its code, the plugin it names, and its message. */
function kernelText(error: KernelError): string {
  const by = error.plugin === undefined ? '' : `，插件 ${error.plugin}`
  return `内核隔离了一个错误（${error.code}${by}）：${error.message}`
}

/** An episode with no retry to cancel. */
function nothing(): void {
  // A plugin stopped for good waits for nothing.
}
