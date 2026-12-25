// What the wiring fixtures share with test/wiring.test.ts: the core's services as the fake adapter
// (wiring-plugins/adapter) reaches them, through the kernel, so that the test drives the core's actions as a plugin
// would; set by each of its setups, so the latest bridge's. What the fake adapter finds when it starts: the sessions it
// reports in its setup(), as an adapter that checks its members there does (protocol rule 17); and the sessions it was
// asked to start. And how the topic maker (wiring-plugins/maker) answers `topic.create`, and whom it was asked about.
// And what the factory's `installed()` gave the plugins that read it (the fake adapter and wiring-plugins/reader).

import type { AdapterAnswer, AdapterRequest, History, LaunchRequest, Liveness, Thread } from '../../src/core/model.ts'
import type {
  BindingsService,
  DeliveryService,
  InboundService,
  SessionsService,
  SyncService,
  TakeoverService,
} from '../../src/host/contract.ts'

/** The agent kind the fake adapter taps `agent.adapter` for. */
export const WIRED_AGENT = 'test-agent'

/** The core's services, as the fake adapter got them in its setup. */
export interface Via {
  readonly sessions: SessionsService
  readonly bindings: BindingsService
  readonly takeover: TakeoverService
  readonly inbound: InboundService
  readonly delivery: DeliveryService
  readonly sync: SyncService
}

/** What `installed()` gave a plugin in its latest setup(), and the function itself, to read it again later. */
export interface Installs {
  readonly atSetup: readonly string[]
  readonly now: () => readonly string[]
}

/** What the topic maker answers `topic.create` with for a session: a topic, nothing, or a promise of either. */
export type Making = (sessionId: string) => Thread | undefined | Promise<Thread | undefined>

/** The topic `omt_<session>` in chat `oc_chat`, under the header card `om_root_<session>`: what the maker makes. */
export function topicOf(sessionId: string): Thread {
  return { chatId: 'oc_chat', rootMessageId: `om_root_${sessionId}`, threadId: `omt_${sessionId}` }
}

export const wired: {
  via: Via | undefined
  /** The sessions each setup() of the fake adapter reports, with their liveness; none unless a test sets them. */
  found: ReadonlyMap<string, Liveness>
  /** What the fake adapter answers before its own answer: undefined, unless a test sets another, leaves it that. */
  answer: (request: AdapterRequest) => AdapterAnswer | undefined
  /** What the fake adapter was asked to start, in order. */
  launches: LaunchRequest[]
  /** What the fake adapter reads back of any session's transcript; it answers as to any request unless a test sets it. */
  history: History | undefined
  /** Whether the fake adapter says a slash command moves the session; it answers `true` unless a test sets it. */
  moves: boolean | undefined
  /** How the topic maker answers `topic.create`: `topicOf` the session unless a test sets another. */
  making: Making
  /** The sessions the topic maker was asked to make a topic for, in order. */
  asked: string[]
  /** By plugin, what `installed()` gave the plugins that read it. */
  installed: Map<string, Installs>
} = {
  via: undefined,
  found: new Map(),
  answer: () => undefined,
  launches: [],
  history: undefined,
  moves: undefined,
  making: topicOf,
  asked: [],
  installed: new Map(),
}
