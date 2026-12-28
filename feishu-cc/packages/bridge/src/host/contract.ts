// The host contract module (spec §2 "宿主契约模块", §3.1): what a plugin imports from the host side. It holds the host
// (its hooks and scope kinds: the observation hooks and the session scope kind from src/host/hooks.ts, ticket 30; the
// hooks the core calls and waits for, tickets 33, 38 and 40, and `topic.create`, M5 ticket 18; `local.endpoint`,
// ticket 32), the tokens of the core's services, and the shape of a plugin module and of what its factory receives
// (spec §5.2 "加载器", "工厂收到的东西").
// Hooks and services a plugin publishes or provides itself are exported by a contract file in that plugin's own
// directory.

import { type AnyPlugin, defineHost, hook, service } from '@excitedjs/dreamux-kernel'
import type { BindingsService } from '../core/bindings.ts'
import type { CardsService } from '../core/cards.ts'
import type { ConfigService } from '../core/config-service.ts'
import type { DeliveryService } from '../core/delivery.ts'
import type { InboundService } from '../core/inbound.ts'
import type {
  AdapterAnswer,
  AdapterRequest,
  CardAction,
  CardAnswer,
  ChatCommand,
  Draft,
  InboundContext,
  MenuClick,
  TerminalCommand,
  Thread,
} from '../core/model.ts'
import type { Store } from '../core/plugin-store.ts'
import type { QuestionsService } from '../core/questions.ts'
import type { SessionsService } from '../core/sessions.ts'
import type { SpawnService } from '../core/spawn.ts'
import type { SyncService } from '../core/sync.ts'
import type { TakeoverService } from '../core/takeover.ts'
import type { Clock } from './clock.ts'
import type { Config } from './config-schema.ts'
import { localEndpoint } from './endpoints.ts'
import { members } from './hooks.ts'
import type { Log } from './log.ts'
import type { PluginReport } from './reports.ts'
import type { AdminStatus } from './server.ts'

export type { BindingsService } from '../core/bindings.ts'
export { pathOf } from '../core/inbound.ts'
export { commandId } from '../core/inbound-rows.ts'
export { NOT_ADMITTED } from '../core/takeover.ts'
export type { Card, CardFilter, CardsService, NewCard } from '../core/cards.ts'
export type { ConfigPatchItem, ConfigService } from '../core/config-service.ts'
export type { DeliveryService } from '../core/delivery.ts'
export type { InboundService } from '../core/inbound.ts'
export type * from '../core/model.ts'
export type { Entry, Json, Store } from '../core/plugin-store.ts'
export type {
  Closed,
  NewQuestion,
  Question,
  QuestionKind,
  QuestionsService,
  QuestionStatus,
} from '../core/questions.ts'
export type { SessionsService } from '../core/sessions.ts'
export type { SpawnService } from '../core/spawn.ts'
export type { SyncCursor, SyncService } from '../core/sync.ts'
export type { TakeoverService } from '../core/takeover.ts'
export type { Clock } from './clock.ts'
export { momentOf, timeOfDay, untilMidnight } from './clock.ts'
export type { WriteResult } from './config-file.ts'
export { type EndpointRequest, localEndpoint } from './endpoints.ts'
export { type HostNotice, OBSERVED_AT, type ScopeKindName, type SessionScope, session } from './hooks.ts'
export type { PluginReport } from './reports.ts'
export type { AdminStatus, PluginView } from './server.ts'

/**
 * The core asks an agent adapter to act (spec §5.4 dispatch, §6.2), keyed by agent kind; the handler returns true for
 * "handled" (spec §5.5 item 5), or, to a `resume`, why it failed at once; to a `classify`, a refusal or whether the slash
 * command moves the session (M6 ticket 18).
 */
export const agentAdapter = hook.first<[request: AdapterRequest], AdapterAnswer>('agent.adapter', { keyed: true })

/**
 * A card click past the entry, keyed by the action's name (spec §5.4 `card.action`): the handler returns a `CardAnswer`,
 * `{}` when it has nothing to show, which goes back to the caller as it came; undefined is "not handled".
 */
export const cardAction = hook.first<[action: CardAction], CardAnswer>('card.action', { keyed: true })

/**
 * The other keyed dispatch hooks the core calls and waits for (spec §5.4 "分派"): a click on the bot's menu by its event
 * key, past `inbound.menu`; `/feishu` typed in a terminal by its subcommand, the first word of its arguments, from
 * `inbound.terminalCommand` (the handler returns the one line the terminal shows, protocol rule 13); and a text command
 * of the main chat by its first word (`/list`), as the core routes it. A handler returns what it did, anything but
 * undefined, for "handled" (spec §5.5 item 5); a `/` word of the main chat no handler answers is no text command (spec
 * §4.4).
 */
export const menuClick = hook.first<[click: MenuClick], unknown>('menu.click', { keyed: true })
export const commandTerminal = hook.first<[command: TerminalCommand], string>('command.terminal', { keyed: true })
export const commandChat = hook.first<[command: ChatCommand], unknown>('command.chat', { keyed: true })

/**
 * The core asks for the topic of a session (spec §5.4 "分派", §8.4 "谁来建"), by the session's id, through the port
 * `bindings.ensure` makes topics with (src/host/topics.ts): the handler makes the topic and returns it, and the core
 * binds it. Not keyed: one plugin at a time should answer, the one that owns how a topic's header looks (`takeover`
 * from M7; in M5 a fixture of the acceptance run). None answering, or one that returns nothing, makes no topic.
 */
export const topicCreate = hook.first<[sessionId: string], Thread>('topic.create')

/** Rewrites a message on its way into a session (spec §5.4 interception), before `inbound.veto` is asked. */
export const inboundRewrite = hook.waterfall<Draft, [context: InboundContext]>('inbound.rewrite')

/** Refuses a message on its way into a session: a handler that returns a reason vetoes it, and later ones are not asked. */
export const inboundVeto = hook.first<[draft: Draft, context: InboundContext], string>('inbound.veto')

/**
 * The host: its observation hooks and the session scope kind (src/host/hooks.ts), the hooks the core calls and waits
 * for, and the session endpoints the socket server calls (src/host/endpoints.ts).
 */
export const host = defineHost({
  ...members,
  'agent.adapter': agentAdapter,
  'card.action': cardAction,
  'menu.click': menuClick,
  'command.terminal': commandTerminal,
  'command.chat': commandChat,
  'topic.create': topicCreate,
  'inbound.rewrite': inboundRewrite,
  'inbound.veto': inboundVeto,
  'local.endpoint': localEndpoint,
})

/** The core's transaction (spec §4.3, "`core` 的事务"). */
export interface Transaction {
  /**
   * Runs `fn` in one transaction with what it writes through the core's actions and the plugin store: committed when
   * it returns, rolled back when it throws or returns a Promise. Synchronous: through the service facade the value
   * arrives at once, and an error is thrown at once, as a KernelError whose `cause` is what was thrown (spec §4.1 item
   * 6).
   */
  transaction<T>(fn: () => T): T
}

/** The token of the core's transaction, which the `core` plugin provides. */
export const transaction = service<Transaction>('core/transaction', { transaction: true })

/** The core's services (spec §4.3), which the `core` plugin provides; a plugin lists the ones it calls in `deps`. */
export const sessions = service<SessionsService>('core/sessions', {
  upsert: true,
  rename: true,
  setLiveness: true,
  setHolding: true,
  moved: true,
  setState: true,
  update: true,
  forget: true,
  history: true,
  answer: true,
  ask: true,
  get: true,
  list: true,
  all: true,
  admits: true,
})

export const bindings = service<BindingsService>('core/bindings', {
  get: true,
  byThread: true,
  byRoot: true,
  ensure: true,
  rebind: true,
  unbind: true,
})

export const takeover = service<TakeoverService>('core/takeover', { set: true, get: true, list: true })

export const inbound = service<InboundService>('core/inbound', {
  claim: true,
  claimSpawn: true,
  click: true,
  menu: true,
  terminalCommand: true,
  setNotice: true,
  replayNotices: true,
  get: true,
  list: true,
})

export const delivery = service<DeliveryService>('core/delivery', {
  listable: true,
  confirm: true,
  report: true,
  lost: true,
  stuck: true,
  reconcile: true,
  withdraw: true,
  pick: true,
  resend: true,
  discard: true,
  takeoverAndSend: true,
  queue: true,
  cancel: true,
  runNow: true,
})

export const spawn = service<SpawnService>('core/spawn', { newSession: true, resume: true })

export const sync = service<SyncService>('core/sync', { advance: true, rebase: true, get: true })

export const questions = service<QuestionsService>('core/questions', {
  open: true,
  answer: true,
  expire: true,
  get: true,
  list: true,
})

export const cards = service<CardsService>('core/cards', {
  record: true,
  setState: true,
  setOpen: true,
  get: true,
  list: true,
})

/** The configuration in effect, and changes written back to config.yaml (spec §4.3 `config`, §16.1 "写回"). */
export const config = service<ConfigService>('core/config', { get: true, update: true })

/** A section of the configuration a plugin may read: a top-level key of config.yaml. */
export type Section = keyof Config

/** A log writer bound to the plugin's name: each line it writes carries it (spec §18). */
export type PluginLog = Pick<Log, 'write'>

/** What the host hands a plugin's factory, prepared for that plugin (spec §5.2 "工厂收到的东西"). */
export interface FactoryInput<S extends Section = Section> {
  /** The sections the plugin declared, each as validated, by section name: an object even for one section. */
  readonly config: Pick<Config, S>
  /** The plugin's own store; it joins the core's transaction. */
  readonly store: Store
  readonly log: PluginLog
  readonly clock: Clock
  /**
   * The report port: tells the host the plugin's state now. The host keeps the latest report of the plugin's current
   * object, until the plugin stops, and `feishu-cc status` prints its message under the plugin (src/host/reports.ts).
   * Throws a TypeError for a detail that is not a JSON object with a string `message`.
   */
  readonly report: (detail: PluginReport) => void
  /**
   * Resolves once the kernel took this object as the plugin's current one (src/host/reports.ts): at once after a start
   * or an upgrade commits it, never for one the upgrade it was staged for is refused. A plugin that tells other plugins
   * of its state through a hook waits for it before telling them, so that a staged object that never runs tells nothing.
   */
  readonly current: Promise<void>
  /**
   * The plugin's own cache directory, `<cache root>/<plugin name>`, the same for each of its objects. The host only
   * names it: neither it nor the cache root is made until the plugin makes it.
   */
  readonly cacheDir: string
  /**
   * The config directories the mod was installed into: install.json's `configDirs`, read again at each call; none while
   * the file or the key is not there, or the file cannot be read (spec §5.2 "工厂收到的东西", §3.3). The `claude-code`
   * adapter scans them for Claude Code's records (protocol rules 1 and 18).
   */
  readonly installed: () => readonly string[]
  /** The status summary as of this call (spec §18), what `feishu-cc status` prints: `/status` in Feishu shows it. */
  readonly status: () => AdminStatus
}

/**
 * What a plugin's `index.ts` exports as `plugin`. `factory` is a named top-level function the object refers to, so that
 * the quality tools see it (CONTRIBUTING.md, "What the tools must see"). The object it returns must be named as its
 * directory is.
 */
export interface PluginModule<S extends Section = Section> {
  readonly sections: readonly S[]
  readonly factory: (input: FactoryInput<S>) => AnyPlugin
}
