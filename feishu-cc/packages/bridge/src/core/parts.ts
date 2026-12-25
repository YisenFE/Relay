// What the core's services share: the store's connection, the commits that carry their events, and the ports the host
// gives the core (spec §4.3, brief seam 1). Each service is a class of its own over these parts, since services name
// their methods alike (`get`, `list`) and the kernel calls each method on the object bound to its token.

import type { DatabaseSync } from 'node:sqlite'
import type { Scope } from '@excitedjs/dreamux-kernel'
import type { Clock } from '../host/clock.ts'
import type { Config } from '../host/config-schema.ts'
import type { host } from '../host/contract.ts'
import type { Log } from '../host/log.ts'
import type { Commits } from './commits.ts'
import type { Decide } from './decide.ts'
import type { Binding, Thread } from './model.ts'
import type { Timers } from './waits.ts'
import type { Withdrawals } from './withdrawals.ts'

/** The port `bindings.ensure` makes a topic through: a network call, made outside any transaction (spec §4.3). */
export interface Threads {
  create(sessionId: string): Promise<Thread>
}

/**
 * Where the core calls the host's hooks it waits for, interception and dispatch: the kernel's root scope. A plugin taps
 * them at the root, never in a session's scope: a form's first message is intercepted before its session exists, and
 * a dispatch hook's key is checked for clashes among the root's taps only (spec §5.2 "加载后自查").
 */
export type HookCaller = Pick<Scope<typeof host.members>, 'call'>

/**
 * How the core opens and closes session scopes (spec §5.3), through the host: the host opens a session's scope before
 * it sends an event there, and the core opens it, too, before it hands the session's adapter a message. It closes one
 * when the core says the session no longer needs it, once the events already posted on it are sent, and not when more
 * were posted meanwhile.
 */
export interface ScopePort {
  open(sessionId: string): Promise<unknown>
  close(sessionId: string): void
}

export interface Parts {
  readonly db: DatabaseSync
  readonly clock: Clock
  readonly commits: Commits
  /** The configuration in effect, read each time it is needed: the core is not rebuilt when it changes (spec §5.6). */
  readonly config: () => Config
  /** Whether Feishu may be told of the sessions opened in `cwd` (`security.dirs`), by the configuration in effect. */
  readonly admits: (cwd: string) => boolean
  readonly log: Pick<Log, 'write'>
  readonly hooks: HookCaller
  readonly scopes: ScopePort
  readonly threads: Threads
  readonly decide: Decide
  /** The timers of the waits' limits, cancelled when the core is closed. */
  readonly timers: Timers
  /**
   * When the resume in flight for each session started, in ms on the injected clock: until its wait's limit, or until
   * the session attaches or the resume fails at once, no other resume of that session is started.
   */
  readonly resumes: Map<string, number>
  /**
   * The turn the core itself interrupted in each session (`delivery.cancel` accepted it, spec §4.3 "M6 的改动"), by its
   * prompt id: its interrupted end takes nothing back, since the cancel did that already. Dropped once the session's
   * activity names another prompt id. Kept in memory only: a restart forgets it (spec §20).
   */
  readonly cancelled: Map<string, string>
  /**
   * The routes in flight, by message key, each until it has written where its message goes (or failed to): a second
   * route of the key waits for it instead of routing the message again (src/core/routing.ts, `route`). Settles, never
   * rejects.
   */
  readonly routing: Map<string, Promise<void>>
  /**
   * When each session's messages nobody confirmed were last taken back, against when each route in flight began: a
   * message routed across such a moment is written taken back too (src/core/withdrawals.ts). In memory only.
   */
  readonly withdrawals: Withdrawals
  /**
   * The agent kinds whose adapter runs, as the host last told the core (`Core.adapterChanged`): none when the core is
   * made, since the host says so only once an adapter's setup() has committed. A session of another kind is not
   * reported, whatever its adapter said (spec §4.4 "适配插件不在或还没报上会话时").
   */
  readonly running: Set<string>
  /** The topics being made now, by session: calls of `bindings.ensure` for one session share its making. */
  readonly topics: Map<string, Promise<Binding>>
}

/** A request the core turns down because it would break one of its constraints, saying which. */
export class Refused extends Error {
  override readonly name = 'Refused'
}

/** Throws `Refused` with `message`: for `value ?? refuse(...)`, where a thing a write needs is not there. */
export function refuse(message: string): never {
  throw new Refused(message)
}
