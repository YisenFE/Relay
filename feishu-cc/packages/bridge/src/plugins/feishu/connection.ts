// The `feishu` plugin's connection management (spec §8.1): what one generation holds of its long connection to Feishu.
// Each generation builds its own in setup(), as a resource no later generation adopts, and the kernel closes it with
// the generation (plugin.ts). It holds at most two SDK instances the generation opened through the long connection
// port, each with the moment it last came up: the one that came up last, and one being built. It rebuilds the
// connection a minute after the SDK gave up on it, and at once when the computer woke or its clock jumped, as the
// power plugin tells through power.event: a new instance first, and the one kept closed once the new one is up, never
// one instance closed and started again (spec §8.1 "重建：先建后关"); one is built at a time. It stops for good once
// Feishu refused the credentials (spec §16.3). It tells the connection state of the plugin as a whole, not of each
// instance, to the host through the report port and to the subscribers of feishu.connection, once each time it
// changes; the subscribers only once the generation is the plugin's current one, and then at once how it stands, so
// that a staged generation an upgrade refuses has told them nothing; and nothing once the generation is disposed, its
// setup signal aborted. The report's line also follows a rebuild after the SDK gave up, which changes no state.

import {
  type Clock,
  type Json,
  momentOf,
  type PluginLog,
  type PluginReport,
  untilMidnight,
} from '../../host/contract.ts'
import type { PowerEvent } from '../power/contract.ts'
import { type ConnectionChange, feishuConnection } from './contract.ts'
import { published } from './publish.ts'
import type {
  Connection,
  ConnectionFailure,
  ConnectionListener,
  Credentials,
  EventHandler,
  FeishuCtx,
  FeishuEvent,
  Inlet,
  Intake,
  OpenConnection,
} from './plugin.ts'

/** How long after the SDK gave up on a connection it is built anew (spec §8.1 "重建"), unless something does it sooner. */
export const REBUILD_MS = 60_000

/**
 * The long connection endpoint's error codes that say Feishu refused the credentials (spec §16.3): 1000040345, "app_id
 * or app_secret is invalid", which the test app's endpoint answers a wrong App Secret with (M5 ticket 34, measured). Any
 * other code fails the connection as any fatal error does, and it is built anew a minute later.
 */
export const REFUSED_CODES: ReadonlySet<number> = new Set([1_000_040_345])

/**
 * The connection state of the plugin as a whole (spec §8.1 "连接状态"): connecting, from the generation's setup() until
 * an instance first comes up; connected while an instance is up, since `at`, when the plugin went from none up to one;
 * or disconnected since `at`, as the SDK is reconnecting by itself (network), gave up and the connection waits to be
 * built anew (failed), or Feishu refused the credentials with `code` (credentials).
 */
export type Standing =
  | { readonly state: 'connecting' }
  | { readonly state: 'connected'; readonly at: number }
  | { readonly state: 'disconnected'; readonly at: number; readonly reason: 'network' }
  | { readonly state: 'disconnected'; readonly at: number; readonly reason: 'failed' }
  | { readonly state: 'disconnected'; readonly at: number; readonly reason: 'credentials'; readonly code: number }

/** What the connection management works with, given by the generation's setup(). */
export interface LinkParts {
  readonly open: OpenConnection
  readonly credentials: Credentials
  /** Where the events and card callbacks of the generation's connections go. */
  readonly intake: Intake
  /** The endpoint's error codes that say Feishu refused the credentials: REFUSED_CODES. */
  readonly refusedCodes: ReadonlySet<number>
  readonly clock: Clock
  readonly log: PluginLog
  /** The report port the generation's factory got. */
  readonly report: (detail: PluginReport) => void
  /** What the generation's factory got as `current`: resolves once the generation is the plugin's current one. */
  readonly current: Promise<void>
  /** Tells the subscribers of feishu.connection: announcer(). */
  readonly announce: (change: ConnectionChange) => void
  /** The generation's setup signal: once it aborts, the generation is disposed, and nothing is told any more. */
  readonly signal: AbortSignal
}

/** What set a rebuild off: the SDK gave up on an instance a minute before, a full wake, or a clock jump. */
type Cause = 'failed' | 'didWake' | 'clockJumped'

/** One SDK instance the connection management opened, the moment it last came up, and whether it is up now. */
class Instance {
  readonly connection: Connection
  /** When it last came up, on the clock: first, or again after the SDK reconnected it; undefined before it first did. */
  connectedAt: number | undefined
  /** Whether it is up now: it came up, and has neither dropped nor failed since. */
  up: boolean

  /** Opens the instance's connection with `open`, which gets the instance its listener tells about. */
  constructor(open: (instance: Instance) => Connection) {
    this.connectedAt = undefined
    this.up = false
    this.connection = open(this)
  }
}

/**
 * The long connection of one generation of the `feishu` plugin (spec §8.1). It holds at most two instances: the one
 * that came up last, kept until a newer one comes up, though it may have dropped or failed since; and one being built,
 * opened and not up yet. Only the kept one can be up, so the plugin is connected while it is (spec §8.1 "连接状态").
 */
export class Link {
  private readonly parts: LinkParts
  /** The instance that came up last; undefined until one first does, and once the connection stopped. */
  private kept: Instance | undefined
  /** The instance being built: started, never up yet; undefined when none is. */
  private building: Instance | undefined
  private standing: Standing
  /** Cancels the rebuild set for later (`fail`); undefined when none is set. */
  private cancelRebuild: (() => void) | undefined
  /** When the rebuild set for later goes, on the clock; undefined when none is set. */
  private due: number | undefined
  /** How many times the connection was built anew since the state last changed. */
  private rebuilds: number
  /** Whether the generation is the plugin's current one, so that feishu.connection's subscribers are told. */
  private current: boolean
  /** Whether the connection stopped for good: Feishu refused the credentials, or the generation is disposed. */
  private stopped: boolean
  /** Cancels the report set for the next midnight (`show`); undefined when none is set. */
  private cancelMidnight: (() => void) | undefined

  constructor(parts: LinkParts) {
    this.parts = parts
    this.kept = undefined
    this.building = undefined
    this.standing = { state: 'connecting' }
    this.cancelRebuild = undefined
    this.due = undefined
    this.rebuilds = 0
    this.current = false
    this.stopped = false
    this.cancelMidnight = undefined
  }

  /**
   * Reports that the generation is connecting, which feishu.connection does not tell, and opens the first instance.
   * Once the generation is the plugin's current one, its subscribers are told how it stands then, unless connecting,
   * and each change after.
   */
  start(): void {
    this.tell()
    void this.parts.current.then(() => {
      this.taken()
    })
    this.open()
  }

  /**
   * What the computer's power did (spec §8.1 "重建的时机"): a full wake or a clock jump rebuilds the connection now,
   * without waiting for a heartbeat to find it dead (requirements §3.7), unless the connection stopped for good. A dark
   * wake, sleep coming and the power source changing do nothing here; the power plugin does not tell them yet (spec
   * §13.6).
   */
  power(event: PowerEvent): void {
    if (this.stopped) return
    if (event.kind === 'clockJumped' || (event.kind === 'didWake' && event.wake === 'full')) this.rebuild(event.kind)
  }

  /**
   * Feishu refused the credentials, with `code` (spec §16.3): every instance is closed and nothing opens again, a
   * rebuild set before or a wake after included. Only a new generation connects again: the bridge restarted,
   * `plugins.feishu` turned off and on, or another App ID. A token refused comes here too (ticket 30).
   */
  refuse(code: number): void {
    this.stop()
    this.become({ state: 'disconnected', at: this.parts.clock.now(), reason: 'credentials', code })
  }

  /**
   * The generation is disposed: every instance is closed, a rebuild set is cancelled, and none comes. Nobody is told,
   * and the report is not written again at midnight.
   */
  close(): void {
    this.stop()
    this.cancelMidnight?.()
  }

  /** Opens a new instance, the one being built, and starts it. */
  private open(): void {
    const instance = new Instance((self) => this.parts.open(this.parts.credentials, this.listener(self)))
    this.building = instance
    instance.connection.start()
  }

  /**
   * Builds the connection anew, now, for `cause` (spec §8.1 "重建：先建后关"): a new instance, the kept one closed once
   * the new one is up. One is built at a time: a rebuild set for later is cancelled, and an instance still being built
   * is closed now. It never came up, so it has nothing to keep, and it is not worth waiting for: a wake may have cut
   * what it was opening, and a minute after a failure it is still not up. Never once the connection stopped: stopping
   * cancels the rebuild set, and `power` rebuilds nothing then.
   */
  private rebuild(cause: Cause): void {
    this.unset()
    this.building?.connection.close()
    this.rebuilds += 1
    this.parts.log.write('info', 'connection.rebuild', { detail: { cause } })
    this.open()
    this.show()
  }

  /** Whether `instance` is one the connection holds: the kept one, or the one being built, and so not closed. */
  private holds(instance: Instance): boolean {
    return instance === this.kept || instance === this.building
  }

  /** What `instance`'s connection tells: its state, its events with the moment it came up, and its card callbacks. */
  private listener(instance: Instance): ConnectionListener {
    return {
      ready: () => {
        this.up(instance)
      },
      dropped: () => {
        this.down(instance)
      },
      reconnected: () => {
        this.up(instance)
      },
      failed: (failure) => {
        this.fail(instance, failure)
      },
      events: inlets(this.parts.intake.events, instance),
      cardAction: this.parts.intake.cardAction,
    }
  }

  /**
   * `instance` came up, first or again: its moment is read off the clock. The one being built takes the kept one's
   * place, which is closed (spec §8.1 "重建：先建后关"); with one up, a rebuild set for later is not needed. The plugin
   * is connected, a change only when no instance was up: one coming up beside the kept one, up, changes nothing.
   * An instance closed says nothing.
   */
  private up(instance: Instance): void {
    if (!this.holds(instance)) return
    const at = this.parts.clock.now()
    instance.connectedAt = at
    instance.up = true
    if (instance === this.building) {
      this.kept?.connection.close()
      this.kept = instance
      this.building = undefined
    }
    this.unset()
    this.become({ state: 'connected', at })
  }

  /** `instance` dropped, and the SDK reconnects it by itself. An instance closed says nothing. */
  private down(instance: Instance): void {
    if (this.holds(instance)) this.lost(instance, 'network')
  }

  /**
   * The SDK gave up on `instance` for good. An error code that says Feishu refused the credentials stops the connection
   * (`refuse`). Otherwise the connection is built anew REBUILD_MS later, unless a rebuild is set already: the one
   * being built, if it is still not up then, is replaced. An instance that never came up is closed now, so that failed
   * rebuilds do not pile up; the kept one stays until a newer one comes up. The rebuild is set before the state is
   * told, so that the report says when it goes. An instance closed says nothing.
   */
  private fail(instance: Instance, failure: ConnectionFailure): void {
    if (!this.holds(instance)) return
    const { code } = failure
    if (code !== undefined && this.parts.refusedCodes.has(code)) {
      this.refuse(code)
      return
    }
    this.parts.log.write('warn', 'connection.failed', { detail: { ...failure } })
    if (instance === this.building) {
      instance.connection.close()
      this.building = undefined
    }
    if (this.cancelRebuild === undefined) {
      this.due = this.parts.clock.now() + REBUILD_MS
      this.cancelRebuild = this.parts.clock.setTimeout(() => {
        this.rebuild('failed')
      }, REBUILD_MS)
    }
    this.lost(instance, 'failed')
    this.show()
  }

  /**
   * `instance` is down, for `reason`, and so is the plugin, unless the kept instance is up (spec §8.1 "连接状态"), as
   * it is when the one being built fails beside it.
   */
  private lost(instance: Instance, reason: 'network' | 'failed'): void {
    instance.up = false
    if (this.kept?.up === true) return
    this.become({ state: 'disconnected', at: this.parts.clock.now(), reason })
  }

  /** Cancels the rebuild set for later, if one is. */
  private unset(): void {
    this.cancelRebuild?.()
    this.cancelRebuild = undefined
    this.due = undefined
  }

  /** Every instance closed, a rebuild set cancelled, and none from now on: nothing opens until a new generation does. */
  private stop(): void {
    this.stopped = true
    this.unset()
    this.kept?.connection.close()
    this.building?.connection.close()
    this.kept = undefined
    this.building = undefined
  }

  /**
   * The state is `next` now, the rebuilds counted from naught; told, unless it was so already (spec §8.1: told once
   * each time it changes).
   */
  private become(next: Standing): void {
    if (same(this.standing, next)) return
    this.standing = next
    this.rebuilds = 0
    this.tell()
  }

  /**
   * Tells the state: in a line of the log, through the report port, and to feishu.connection's subscribers once the
   * generation is the current one. Nothing once the generation is disposed: the host keeps no report of it (spec §5.2
   * `report`), and the kernel refuses its calls (STALE).
   */
  private tell(): void {
    if (this.parts.signal.aborted) return
    this.parts.log.write(levelOf(this.standing), 'connection.changed', { detail: factsOf(this.standing) })
    this.show()
    if (this.current) this.announce()
  }

  /**
   * Reports the state with its line as it reads now: a rebuild changes no state, but the line says when the connection
   * is built anew, or that it has been. The same report again changes nothing; one after the generation is disposed,
   * the host drops (spec §5.2 `report`). The line gives a moment of another day with its date, so it is written again
   * at the next midnight here, when today's moments become yesterday's.
   */
  private show(): void {
    const now = this.parts.clock.now()
    this.parts.report({ message: messageOf(this.standing, this.due, this.rebuilds, now), ...factsOf(this.standing) })
    this.cancelMidnight?.()
    this.cancelMidnight = this.parts.clock.setTimeout(() => {
      this.show()
    }, untilMidnight(now))
  }

  /**
   * The generation is the plugin's current one: feishu.connection's subscribers are told how it stands now, unless it
   * is connecting, and each change from now on (spec §8.1 "连接状态"). Nothing once the generation is disposed.
   */
  private taken(): void {
    this.current = true
    if (!this.parts.signal.aborted) this.announce()
  }

  /** Tells feishu.connection's subscribers the state, unless it is connecting, which they are never told. */
  private announce(): void {
    const { standing } = this
    if (standing.state !== 'connecting') this.parts.announce(changeOf(standing))
  }
}

/** The intake's inlets as the SDK takes event handlers: each hands an event over with the moment `instance` came up. */
function inlets(events: Readonly<Record<string, Inlet>>, instance: Instance): Record<string, EventHandler> {
  return Object.fromEntries(
    Object.entries(events).map(([type, inlet]) => [type, (event: FeishuEvent) => handOver(inlet, event, instance)]),
  )
}

/**
 * Hands `event` to `inlet` with the moment the instance it came over came up (spec §8.1 "连上的时刻"), at once: the inlet
 * reaches the core before anything is awaited (spec §5.5 item 16). The SDK hands events over only once an instance is
 * up; one that came before would be refused, and so not answered, rather than given a moment of no connection.
 */
async function handOver(inlet: Inlet, event: FeishuEvent, instance: Instance): Promise<void> {
  const at = instance.connectedAt
  if (at === undefined) throw new Error('an event came over a long connection that never came up')
  await inlet(event, at)
}

/** Whether `a` and `b` are the same state: connecting, connected, or disconnected for the same reason. */
function same(a: Standing, b: Standing): boolean {
  return a.state === b.state && reasonOf(a) === reasonOf(b)
}

function reasonOf(standing: Standing): string | undefined {
  return standing.state === 'disconnected' ? standing.reason : undefined
}

/** `standing` as JSON facts for a program, its moment in ISO 8601, UTC, as the status summary writes moments. */
function factsOf(standing: Standing): Readonly<Record<string, Json>> {
  if (standing.state === 'connecting') return { state: 'connecting' }
  return { ...standing, at: new Date(standing.at).toISOString() }
}

/** What feishu.connection's subscribers are told of `standing`, which is not connecting. */
function changeOf(standing: Exclude<Standing, { readonly state: 'connecting' }>): ConnectionChange {
  if (standing.state === 'connected') return { state: 'connected', at: standing.at }
  return { state: 'disconnected', at: standing.at, reason: standing.reason }
}

/** How loud the line of `standing` is: up or connecting is news, a drop a warning, refused credentials an error. */
function levelOf(standing: Standing): 'info' | 'warn' | 'error' {
  if (standing.state !== 'disconnected') return 'info'
  return standing.reason === 'credentials' ? 'error' : 'warn'
}

/**
 * The line `feishu-cc status` prints for `standing` under the plugin (spec §3.5, §18 "插件报的状态"), written at `now`,
 * its moments as the time of day in this machine's time zone, with their date when not today (momentOf). Of a
 * connection the SDK gave up on, what follows: built anew at `due`, or, with no rebuild set, built anew `rebuilds`
 * times since and not up yet.
 */
function messageOf(standing: Standing, due: number | undefined, rebuilds: number, now: number): string {
  if (standing.state === 'connecting') return '飞书连接：正在连接'
  const since = momentOf(standing.at, now)
  if (standing.state === 'connected') return `飞书连接：连着，${since} 连上`
  if (standing.reason === 'network') return `飞书连接：断开，${since} 起；网络断了，开发包在自己重连`
  if (standing.reason === 'failed')
    return `飞书连接：断开，${since} 起；开发包放弃了重连，${retryOf(due, rebuilds, now)}`
  return `飞书连接：凭据被拒（错误码 ${String(standing.code)}），${since} 起不再连；重启桥接程序、把 plugins.feishu 关了再开或改 feishu.app_id 才再连`
}

/** What follows a connection the SDK gave up on, in words, at `now`: the rebuild set for `due`, or the `rebuilds`-th made. */
function retryOf(due: number | undefined, rebuilds: number, now: number): string {
  if (due !== undefined) return `${momentOf(due, now)} 新建连接再试`
  return `新建了 ${String(rebuilds)} 次连接，还没连上`
}

/** What tells feishu.connection's subscribers through the generation's `ctx` (`announce`), never waiting for them. */
export function announcer(ctx: FeishuCtx, clock: Clock, log: PluginLog): (change: ConnectionChange) => void {
  return (change) => {
    void announce(ctx, clock, log, change)
  }
}

/**
 * Tells feishu.connection's subscribers of `change` through the generation's `ctx`: the call bounded by
 * PUBLISH_LIMIT_MS on `clock` (publish.ts), it settles once they took it, or once it was given up, never rejecting; one
 * that runs out of time or that the kernel refuses is logged (`connection.announce-failed`). The fake `feishu` service
 * of the tests tells a change so too (test/fake-feishu-service.ts).
 */
export function announce(ctx: FeishuCtx, clock: Clock, log: PluginLog, change: ConnectionChange): Promise<void> {
  const call = (signal: AbortSignal) => ctx.call(feishuConnection.with({ signal }), change)
  return published(clock, log, feishuConnection.id, call, { event: 'connection.announce-failed', detail: change })
}
