// The core (spec §4): host code that holds the state store's connection and offers the core's actions. The host
// creates it once the store is open and the kernel made, and binds it into kernel services through the `core` plugin
// (src/host/core-plugin.ts, spec §5.6). Ticket 28 brought the transaction and the plugin stores; ticket 33 sessions,
// bindings, takeover, the entry (`inbound`) and the adapter's side of delivery; ticket 34 the rest of the adapter's
// side and the buttons "重新发送" and "不发了"; ticket 35 the decision, the waits' limits, resuming and what the core
// does at the start; ticket 36 what follows a change of a session's facts, forgetting a session and the host telling the
// core that an agent adapter stopped or runs again; ticket 37 the `spawn` service and opening a session for a form's
// first message; ticket 39 sync, questions, cards and config; ticket 38 the main chat's messages, the selector's pick,
// "接管并发送", the menu, `/feishu`, and the notices recorded and replayed. M5 ticket 21 brought pairing, the entry's
// step 0, by the pairing code the host gives it.

import type { DatabaseSync } from 'node:sqlite'
import type { Clock } from '../host/clock.ts'
import type { Config } from '../host/config-schema.ts'
import { isWithin } from '../host/dirs.ts'
import type { Log } from '../host/log.ts'
import { Bindings } from './bindings.ts'
import { Cards } from './cards.ts'
import { adapterChanged, countSent } from './changes.ts'
import { Commits, type Outlet } from './commits.ts'
import { ConfigActions, type ConfigWriter, noConfigFile } from './config-service.ts'
import { type Decide, decide } from './decide.ts'
import { Delivery } from './delivery.ts'
import { InboundEntry } from './inbound.ts'
import { purgeSettled, receivedKeys } from './inbound-rows.ts'
import { replayNotices, type Unnoticed, unnoticed } from './notices.ts'
import type { Pairing } from './pairing.ts'
import type { HookCaller, Parts, ScopePort, Threads } from './parts.ts'
import { PluginStore } from './plugin-store.ts'
import { Questions } from './questions.ts'
import { route } from './routing.ts'
import { publish } from './scopes.ts'
import { Sessions } from './sessions.ts'
import { resumeTopics, Spawner } from './spawn.ts'
import { Sync } from './sync.ts'
import { endUnadmitted, Takeovers } from './takeover.ts'
import { restoreWaits, Timers } from './waits.ts'
import { Withdrawals } from './withdrawals.ts'

/** What the host gives the core. */
export interface CorePorts {
  readonly clock: Clock
  /** The configuration in effect; the core reads `security` (and `takeover`, later) through it each time. */
  readonly config: () => Config
  /** The account's home, which `~` stands for in the configuration. */
  readonly home: string
  readonly log: Pick<Log, 'write'>
  /** Where the core calls the host's hooks. */
  readonly hooks: HookCaller
  /** Where the events of each commit go: the host's dispatch queue; dropped when not given. */
  readonly events?: Outlet
  /** How the core opens and closes session scopes (spec §5.3); none opens or closes when not given. */
  readonly scopes?: ScopePort
  /**
   * The port `bindings.ensure` makes topics through (spec §4.3): the bridge's asks the plugin that answers the host hook
   * `topic.create` (src/host/topics.ts); a test may give a fake.
   */
  readonly threads: Threads
  /** The decision entry; a test may put another in its place, or wrap it to watch it. */
  readonly decide?: Decide
  /** Writes changes back to config.yaml (`config.update`); every update is refused when not given. */
  readonly writeConfig?: ConfigWriter
  /**
   * The pairing code (spec §16.3 "配对"), which the entry's step 0 pairs a message's sender by: the host makes it with
   * the bridge, since its admin endpoint issues the code and asks how it stands, with no core while it is stalled.
   */
  readonly pairing: Pairing
}

export class Core {
  readonly sessions: Sessions
  readonly bindings: Bindings
  readonly takeover: Takeovers
  readonly inbound: InboundEntry
  readonly delivery: Delivery
  readonly spawn: Spawner
  readonly sync: Sync
  readonly questions: Questions
  readonly cards: Cards
  readonly config: ConfigActions
  private readonly parts: Parts
  /** What the start replays (`recover`): the messages with no notice as the store held them when the core was made. */
  private readonly unnoticed: readonly Unnoticed[]

  /**
   * Makes the core over the open store, which starts a run of the bridge (spec §3.4 start order step 4), before the
   * host installs any plugin: what came with each session's registration in the previous run (its activity, what it
   * waits for, its turn, whether its holder answers) is cleared, since its holder registers again (protocol rule 18), and so is whether its adapter
   * reported it, since that adapter is gone; its liveness stays, as last known. A report an adapter makes from now on,
   * in its setup() included, stands (`Core.adapterChanged`). The messages whose notice the start replays are taken now,
   * before any plugin can move one (`recover`).
   */
  constructor(db: DatabaseSync, ports: CorePorts) {
    this.parts = {
      db,
      clock: ports.clock,
      commits: new Commits(
        db,
        (events) => {
          publish(this.parts, ports.events ?? dropEvents, events)
        },
        (error) => {
          ports.log.write('error', 'core.after-commit-failed', { error })
        },
      ),
      config: ports.config,
      admits: admittance(() => ports.config().security.dirs, ports.home),
      log: ports.log,
      hooks: ports.hooks,
      scopes: ports.scopes ?? NO_SCOPES,
      threads: ports.threads,
      decide: ports.decide ?? decide,
      timers: new Timers(ports.clock),
      resumes: new Map(),
      cancelled: new Map(),
      routing: new Map(),
      withdrawals: new Withdrawals(),
      running: new Set(),
      topics: new Map(),
    }
    this.sessions = new Sessions(this.parts)
    this.bindings = new Bindings(this.parts)
    this.takeover = new Takeovers(this.parts)
    this.delivery = new Delivery(this.parts)
    this.config = new ConfigActions({ ...this.parts, write: ports.writeConfig ?? noConfigFile })
    this.inbound = new InboundEntry(this.parts, { pairing: ports.pairing, config: this.config })
    this.spawn = new Spawner(this.parts)
    this.sync = new Sync(this.parts)
    this.questions = new Questions(this.parts)
    this.cards = new Cards(this.parts)
    db.exec(
      `UPDATE sessions SET state = NULL, waiting_for = NULL, prompt_id = NULL, reported = 0, holding = NULL,
         holding_since = NULL`,
    )
    // The directories may have been changed while no bridge ran.
    this.configChanged()
    this.unnoticed = unnoticed(this.parts)
  }

  /**
   * A configuration took effect, as the host tells: a session taken over whose directory is no longer let into Feishu
   * (`security.dirs`) is taken over no more. The core reads everything else of it as it needs it.
   */
  configChanged(): void {
    this.parts.commits.run(() => {
      endUnadmitted(this.parts)
    })
  }

  /**
   * Runs `fn` in one transaction with whatever it writes through the core's actions and the plugin stores (spec §4.3):
   * committed when it returns, rolled back when it throws or returns a Promise. The events of the core's actions it
   * called reach the outlet once the outermost transaction commits, and never when it rolls back.
   */
  transaction<T>(fn: () => T): T {
    return this.parts.commits.run(fn)
  }

  /**
   * What the core does at the start, once the plugins are installed and before the socket opens (spec §3.4 start order
   * step 7, §4.4 "桥接程序启动时"); what the previous run's sessions carried was cleared when the core was made (the
   * constructor), before any plugin ran, so the reports the adapters made in their setup() stand (ticket 54). The rows
   * settled more than 7 days ago are deleted; every message that stood in a state the person is told about with no
   * notice recorded when the core was made, and still does, has its state broadcast again, marked as a replay (spec §4.4
   * "在哪里提示"), before anything below moves a message: so a message this start moves is broadcast once, as it moves,
   * not also replayed, and so is one a plugin moved in its setup(), as an adapter's report of a blocked session does.
   * Every wait goes on counting from when it began, ending at once when its limit passed while the bridge was down;
   * every `sent` message that waits for nothing starts counting 30 seconds for the report, unless its session counts as
   * reported already (its adapter runs and reported it in its setup()); and every message left
   * `received` (a crash while it was routed, "重新发送" included) is routed again by the path it was registered with,
   * waiting for its session's report rather than going by the liveness last known (spec §4.2); a form's first message
   * left `received` opens its session, which it surely had not asked for. The topic of each session a form's message
   * recorded as arrived is made again, not waited for (spec §4.4 "开会话路径"). A message a plugin's claim is routing
   * right then (a plugin may claim in its setup) is routed by that claim alone: `route` waits for it (ticket 53).
   * `stopping` is asked before each message: once it says the bridge is stopping, the messages not reached yet stay
   * `received` for the next start, since the kernel closing would turn each away. `queued`, `sent` and `submitting`
   * stay as they are. A message whose routing throws (a row that cannot be read; a failed interception hook turns the
   * message away instead, and a text command whose handler throws fails, as at any time) is logged and stays
   * `received`, and so is a wait or a replay whose row cannot be read; the others go on. Only a store that refuses one
   * of its transactions (deleting, the replay, and starting the 30 seconds) makes this reject. The replay raises
   * `inbound.state` on the session of each message it covers, which opens that session's scope (spec §5.3).
   */
  async recover(stopping: () => boolean = running): Promise<void> {
    const { parts } = this
    parts.commits.run(() => {
      purgeSettled(parts)
    })
    parts.commits.run(() => replayNotices(parts, this.unnoticed))
    restoreWaits(parts)
    parts.commits.run(() => {
      countSent(parts, null)
    })
    resumeTopics(parts)
    for (const key of receivedKeys(parts)) {
      if (stopping()) return
      try {
        await route(parts, key)
      } catch (error) {
        parts.log.write('error', 'inbound.reroute-failed', { error, detail: { key } })
      }
    }
  }

  /**
   * The host tells the core that the adapter plugin of `agent` stopped (turned off, paused or stopped by the fault
   * boundary, gone with a plugin it depends on, or replaced by another) or runs (spec §4.4 "适配插件不在或还没报上会话
   * 时"). This is the host's own call, not a service's action: the host calls it when the root taps of `agent.adapter`
   * change after a lifecycle operation (src/host/adapters.ts, ticket 40), so after the adapter's setup() committed. A
   * stop drops what the adapter reported; a session counts as reported once its adapter runs and has said its liveness
   * since the core was made or the adapter last stopped, in its setup() included (ticket 54). Until then a message for
   * the session waits for the report, 30 seconds at most, and so does each one handed out on it.
   */
  adapterChanged(agent: string, running: boolean): void {
    this.parts.commits.run(() => {
      adapterChanged(this.parts, agent, running)
    })
  }

  /** The directories, each once, with a session open now that Feishu is not told of (`security.dirs`). */
  outside(): readonly string[] {
    const open = this.sessions.all().filter(({ liveness, cwd }) => liveness === 'attached' && !this.parts.admits(cwd))
    return [...new Set(open.map(({ cwd }) => cwd))].toSorted()
  }

  /** Cancels the core's timers: nothing it counts runs after this. */
  close(): void {
    this.parts.timers.close()
  }

  /** A new handle on the plugin store of `plugin`: its keys only, on the core's connection. */
  store(plugin: string): PluginStore {
    return new PluginStore(this.parts.db, this.parts.clock, plugin)
  }
}

/**
 * Whether a directory is let into Feishu by the `dirs` in effect. Each is looked up on the disk once for one
 * configuration: this is asked every few seconds for every session, and one on a network volume may be slow to answer.
 */
function admittance(dirs: () => readonly string[], home: string): (cwd: string) => boolean {
  let asked: readonly string[] | undefined
  const known = new Map<string, boolean>()
  return (cwd) => {
    const now = dirs()
    if (now !== asked) known.clear()
    asked = now
    const admitted = known.get(cwd) ?? now.some((dir) => isWithin(cwd, dir, home))
    known.set(cwd, admitted)
    return admitted
  }
}

/** The bridge is not stopping, when the host does not say. */
function running(): boolean {
  return false
}

function dropEvents(): void {
  // Nothing hears the core's events when the host gives no outlet.
}

/** No session scope to open or close, when the host gives no port. */
const NO_SCOPES: ScopePort = { open: openNothing, close: closeNothing }

function openNothing(): Promise<void> {
  return Promise.resolve()
}

function closeNothing(): void {
  // There is no scope to close.
}
