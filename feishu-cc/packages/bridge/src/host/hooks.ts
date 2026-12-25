// The host's observation hooks and scope kinds (spec §5.3, §5.4): what the host contract module (src/host/contract.ts)
// declares to the kernel and exports to the plugins. Every observation hook the host owns is a `parallel` hook whose
// handler errors are reported, not thrown (spec §5.4 "观察"); the host sends each through the dispatch queue
// (src/host/dispatch.ts), never a plugin. The table OBSERVED_AT says on which scope each is called: a plugin taps a
// root one in its plugin object or setup(), a session one in its `session` scope handler or at the root, where it hears
// every session's (kernel spec §6: a call sees the taps of its scope and of every ancestor).
//
// The arguments of the hooks the core feeds (sessions, turns, takeover, bindings, inbound) are the core's own records,
// as its event outlet hands them out (src/core/model.ts): the host sends each of the core's events as the hook it names
// (src/host/core-events.ts, ticket 40).

import { hook, scope } from '@excitedjs/dreamux-kernel'
import type {
  Binding,
  CompletedTurn,
  InboundChange,
  Liveness,
  Session,
  SessionMoved,
  SessionState,
  SessionUpdate,
  StuckCommand,
  Takeover,
} from '../core/model.ts'
import type { Config } from './config-schema.ts'
import type { Problem } from './problems.ts'

/**
 * The data of a session scope: the session it is for (spec §5.3). The host opens one per session on demand and closes
 * it again; a plugin reads it with `ctx.data(session)` from a handler at the root.
 */
export interface SessionScope {
  readonly id: string
}

/**
 * The scope kind of a session. The root scope is the kernel's own, kind `root`, where `setup()` builds: the host does
 * not declare it, since a declared `root` kind would take a `root` key on a plugin as a scope handler that never runs
 * at the root (measured, ticket 30).
 */
export const session = scope<SessionScope>('session')

/** The two kinds of scope the host calls hooks on (spec §5.3). */
export type ScopeKindName = 'root' | 'session'

/** A host notice (spec §2 "宿主提示", §18): when, which kind, and what to tell the user. */
export type HostNotice = Problem

/** The observation hooks the host owns (spec §5.4, the rows whose owner is 宿主), by id. */
export const observed = {
  'session.registered': hook.parallel<[session: Session]>('session.registered'),
  'session.forgotten': hook.parallel<[session: string]>('session.forgotten'),
  /** A process went from one session to another, and whether the topic followed it (spec §5.4, §9.7). */
  'session.moved': hook.parallel<[moved: SessionMoved]>('session.moved'),
  /** The session is called otherwise, or has a name now. */
  'session.renamed': hook.parallel<[session: string, name: string]>('session.renamed'),
  'session.liveness': hook.parallel<[session: string, liveness: Liveness]>('session.liveness'),
  'session.state': hook.parallel<[session: string, state: SessionState]>('session.state'),
  'session.update': hook.parallel<[session: string, update: SessionUpdate]>('session.update'),
  'turn.completed': hook.parallel<[session: string, turn: CompletedTurn]>('turn.completed'),
  'takeover.changed': hook.parallel<[session: string, takeover: Takeover]>('takeover.changed'),
  /** The session's binding as the core holds it, as its event outlet hands it out; null once it is unbound. */
  'binding.changed': hook.parallel<[session: string, binding: Binding | null]>('binding.changed'),
  /** The sections that changed, each with its new content. */
  'config.changed': hook.parallel<[changed: Partial<Config>]>('config.changed'),
  'inbound.state': hook.parallel<[change: InboundChange]>('inbound.state'),
  /** A command the session's holder has been running long (spec §4.4 "M6 加的行"); raised once for each command. */
  'inbound.stuck': hook.parallel<[session: string, stuck: StuckCommand]>('inbound.stuck'),
  'host.notice': hook.parallel<[notice: HostNotice]>('host.notice'),
}

export type ObservedId = keyof typeof observed

/** One of the host's observation hooks. */
export type Observed = (typeof observed)[ObservedId]

/**
 * Where each observation hook is called (spec §5.4 "在哪个作用域上调"): on the root, on the session's scope, or, for
 * `inbound.state`, on the session's scope once the message has a session and on the root before.
 */
export const OBSERVED_AT: Readonly<Record<ObservedId, ScopeKindName | 'either'>> = {
  'session.registered': 'root',
  'session.forgotten': 'root',
  'session.moved': 'root',
  'session.renamed': 'session',
  'session.liveness': 'session',
  'session.state': 'session',
  'session.update': 'session',
  'turn.completed': 'session',
  'takeover.changed': 'session',
  'binding.changed': 'session',
  'config.changed': 'root',
  'inbound.state': 'either',
  'inbound.stuck': 'session',
  'host.notice': 'root',
}

/** The host's members (kernel spec §3.1): its observation hooks and the session scope kind. */
export const members = { ...observed, session }
