// One generation of the `claude-code` plugin (spec §7.2 "状态库"): what its handlers share. The members, rebuilt from
// the plugin's store in its setup() with `Members.restored`, so that each generation, after a restart or an upgrade,
// knows the members the store kept and nothing else (protocol rule 18: the stored holder is chosen, not registered).
// Every change of the members runs in one transaction of the core's with what it writes through the core's actions,
// and stores the members, whole, under one key at its end (`MembersStore`, members.ts); a transaction that throws
// rolls the store back, and the members are rebuilt from it, so that memory never holds what the store does not. And,
// under one key per session, the `CLAUDE_CONFIG_DIR` the session's process had and its working directory, which a
// resume runs with (spec §3.4, §7.7), and what Claude Code last counted of the session (answer.ts); both deleted with
// the session once it is forgotten (spec §9.6).

import type { PluginCtx } from '@excitedjs/dreamux-kernel'
import type { Figures } from '@feishu-cc/mod/protocol'
import {
  bindings,
  type Clock,
  delivery,
  type FactoryInput,
  inbound,
  type PluginLog,
  sessions,
  type Store,
  sync,
  takeover,
  transaction,
} from '../../host/contract.ts'
import { Aborts } from './abort.ts'
import { Events } from './events.ts'
import { Loads } from './loads.ts'
import { Members, type MembersPorts, type MembersStore } from './members.ts'
import type { ClaudeCodePorts } from './plugin.ts'
import { Polls } from './poll.ts'
import { Stuck } from './stuck.ts'
import { Unregistered } from './unregistered.ts'

/** The core's services the plugin reaches. */
export const DEPS = [transaction, sessions, delivery, takeover, sync, inbound, bindings] as const

/** The `ctx` the plugin's handlers reach the core through. */
export type ClaudeCodeCtx = PluginCtx<readonly [], typeof DEPS, readonly []>

/** The agent kind the plugin adapts: the key it taps `agent.adapter` with, and the agent of its sessions. */
export const AGENT = 'claude-code'

/** The store's key for the members, whole (spec §7.2 "形状"). */
export const MEMBERS_KEY = 'members'

/** The store's key for what a session's process ran with (spec §3.4): one per session. */
export function launchKey(sessionId: string): string {
  return `session:${sessionId}`
}

/** The store's key for what Claude Code last counted of a session: one per session, none before the mod reported any. */
export function figuresKey(sessionId: string): string {
  return `figures:${sessionId}`
}

/** What a session's process ran with, as its registration said (spec §3.4, §7.7). */
export interface Launch {
  /** `CLAUDE_CONFIG_DIR` as the process had it; null when it was not set. */
  readonly configDirEnv: string | null
  readonly cwd: string
}

/** What a generation is made of: from the factory's input, the plugin's ports, and its setup's `ctx`. */
export interface GenerationParts {
  readonly store: Store
  readonly clock: Clock
  readonly log: PluginLog
  /** The config dirs the mod was installed into, read again at each call (spec §5.2 "工厂收到的东西"). */
  readonly installed: () => readonly string[]
  /** The `claude` section the generation was built from: its config dirs and its command (spec §16.2). */
  readonly claude: FactoryInput<'claude'>['config']['claude']
  readonly ports: ClaudeCodePorts
  readonly ctx: ClaudeCodeCtx
  readonly report: FactoryInput['report']
}

/** The members a store with none keeps. */
const NO_MEMBERS: MembersStore = { places: [], newest: [], configDirs: [] }

export class Generation {
  readonly parts: GenerationParts
  /** The held polls, and whether each holder answers (poll.ts). */
  readonly polls: Polls
  /** The sessions' running turns and the events taken (events.ts). */
  readonly events: Events
  /** The commands timed while the terminal runs them (stuck.ts). */
  readonly stuck: Stuck
  /** The aborts queued (abort.ts). */
  readonly aborts: Aborts
  /** The unregistered processes seen on detached sessions, and the sessions being resumed (unregistered.ts). */
  readonly unregistered: Unregistered
  /** What the host is told of the processes connected (loads.ts). */
  private readonly loads: Loads
  private members: Members

  constructor(parts: GenerationParts) {
    this.parts = parts
    this.polls = new Polls(this)
    this.events = new Events(this)
    this.stuck = new Stuck(this)
    this.aborts = new Aborts(this)
    this.unregistered = new Unregistered()
    this.loads = new Loads(parts)
    this.members = this.restored()
  }

  /**
   * Runs `fn` on the members in one transaction of the core's, the aborts no longer about the session's holder and turn
   * dropped (`Aborts.settle`), and the held polls looked at and the holding reported (`Polls.settle`) at its end, storing the members, and returns what `fn` did once it committed, the polls it answers
   * answered then. When it throws, nothing it wrote stays, the members are rebuilt from the store, and it throws on.
   */
  change<T>(fn: (members: Members) => T): T {
    let done: { readonly value: T; readonly answer: () => void; readonly kept: MembersStore }
    try {
      done = this.parts.ctx.use(transaction).transaction(() => {
        const value = fn(this.members)
        this.aborts.settle(this.members)
        const answer = this.polls.settle(this.members)
        const kept = this.members.store()
        this.parts.store.set(MEMBERS_KEY, storable(kept))
        return { value, answer, kept }
      })
    } catch (error) {
      this.members = this.restored()
      throw error
    }
    done.answer()
    this.loads.tell(done.kept)
    return done.value
  }

  /** Runs `fn` on the members as this generation holds them, outside any transaction, storing nothing. */
  peek<T>(fn: (members: Members) => T): T {
    return fn(this.members)
  }

  /** Keeps what the process of `sessionId` ran with, writing it only when it changed (spec §3.4). */
  keepLaunch(sessionId: string, launch: Launch): void {
    const key = launchKey(sessionId)
    const kept = this.parts.store.get(key) as Partial<Launch> | undefined
    if (kept?.configDirEnv === launch.configDirEnv && kept.cwd === launch.cwd) return
    this.parts.store.set(key, { configDirEnv: launch.configDirEnv, cwd: launch.cwd })
  }

  /** Keeps what Claude Code counted of the session, the latest only: it outlasts the session's process. */
  keepFigures(sessionId: string, figures: Figures): void {
    const { rateLimits, context, ...rest } = figures
    const kept = { ...rest, context: { ...context }, rateLimits: rateLimits.map((limit) => ({ ...limit })) }
    this.parts.store.set(figuresKey(sessionId), kept)
  }

  /** What Claude Code last counted of the session; undefined before the mod reported any. */
  figures(sessionId: string): Figures | undefined {
    return this.parts.store.get(figuresKey(sessionId)) as Figures | undefined
  }

  /**
   * The instance is lost (protocol rule 6: replaced, left, its process ended): what it confirmed and never reported is
   * `unknown`, and what memory kept of it goes.
   */
  lost(instanceId: string): void {
    this.parts.ctx.use(delivery).lost(instanceId)
    this.gone(instanceId)
  }

  /** The instance is gone (protocol rule 6: replaced, left, its process ended): what memory kept of it goes. */
  gone(instanceId: string): void {
    this.polls.gone(instanceId)
    this.events.gone(instanceId)
    this.stuck.gone(instanceId)
  }

  /** The session was forgotten (spec §9.6): what its process ran with, what was counted of it and what was seen on it go. */
  forgotten(sessionId: string): void {
    this.parts.store.delete(launchKey(sessionId))
    this.parts.store.delete(figuresKey(sessionId))
    this.unregistered.forget(sessionId)
  }

  /** The members as the store keeps them. */
  private restored(): Members {
    const kept = this.parts.store.get(MEMBERS_KEY) as MembersStore | undefined
    return Members.restored(this.membersPorts(), kept ?? NO_MEMBERS)
  }

  private membersPorts(): MembersPorts {
    const { clock, ports } = this.parts
    return {
      now: () => clock.now(),
      startOf: ports.startOf,
      sessionOf: ports.records.sessionOf,
      ended: (instanceIds) => {
        for (const instanceId of instanceIds) this.lost(instanceId)
      },
    }
  }
}

/** The members as the store takes them: JSON, a session with no holder written without one. */
function storable(kept: MembersStore) {
  return {
    places: kept.places.map(({ sessionId, members, holder }) => ({
      sessionId,
      members: members.map((member) => ({ ...member })),
      ...(holder === undefined ? {} : { holder }),
    })),
    newest: kept.newest.map((load) => ({ ...load })),
    configDirs: kept.configDirs,
  }
}
