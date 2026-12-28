// The `feishu` plugin's constructor (spec §8.9 "分层"): the plugin made from what the host's factory gets and the ports
// it reaches the world through. index.ts gives it the real ports, and the tests fakes, through a fixture plugin, so that
// the plugin's logic is tested without Feishu or the keychain. Each generation's setup() sweeps the attachment cache
// (spec §3.3), reads the App Secret (spec §16.3 "读法": a read that fails fails the setup, and the fault boundary tries
// the plugin again a minute later, spec §5.2), builds its own long connection (connection.ts; spec §8.1 "每一代自己建、
// 自己关连接"), a resource no later generation adopts, which the kernel closes with the generation, taps power.event for
// that connection, which a full wake or a clock jump rebuilds (spec §8.1 "重建的时机"), and binds the `feishu` service:
// its actions over the open API, the direct ones (ticket 26), the queued ones (ticket 27) and the stream (ticket 28),
// through a send queue of the generation's own that its dispose() stops. What the connection hands over goes to the
// generation's intake: messages to the core's entry or to feishu.inbound (receive.ts, ticket 30), and the clicks, a
// card button's and a menu item's, to the core's entry (clicks.ts, ticket 31). The stream and the intake share the
// generation's record of the cards that are streaming (stream.ts, Streaming; spec §8.7 "流式卡片"). The token endpoint
// refusing the credentials stops the long connection as the endpoint refusing them does (spec §16.3). The long
// connection's port is defined here and its real shell is long-connection.ts (ticket 36).

import { type Fragment, type PluginCtx, type PluginSetupCtx, provide } from '@excitedjs/dreamux-kernel'
import manifest from '../../../package.json' with { type: 'json' }
import {
  type Clock,
  delivery,
  type FactoryInput,
  host,
  inbound,
  type PluginLog,
  type Store,
  type ToastKind,
} from '../../host/contract.ts'
import { Actions } from './actions.ts'
import { Api, type OpenApi } from './api.ts'
import { Attachments } from './attachments.ts'
import { powerEvent } from '../power/contract.ts'
import { clickCard, clickMenu, MENU_EVENT } from './clicks.ts'
import { announcer, Link, REFUSED_CODES } from './connection.ts'
import { Groups } from './groups.ts'
import { feishu, feishuConnection, feishuInbound, feishuRecalled, type FeishuService } from './contract.ts'
import { MESSAGE_EVENT } from './normalize.ts'
import { SendQueue } from './queue.ts'
import { recalled, RECALL_EVENT } from './recall.ts'
import { messageInlet } from './receive.ts'
import { Streaming } from './stream.ts'

/** Reads the App Secret of the app `appId` from the keychain; rejects, saying why, when it cannot (spec §16.3). */
export type ReadSecret = (appId: string) => Promise<string>

/** What a long connection authenticates with: the app's App ID and App Secret (spec §16.3). */
export interface Credentials {
  readonly appId: string
  readonly appSecret: string
}

/**
 * A Feishu event or card callback as the long connection hands it over: the SDK merges a 2.0 event's `header` and
 * `event` into one object, the event's field winning where both have one of a name (`token`: a card callback's is the
 * card's update token). Unchecked: it comes from outside.
 */
export type FeishuEvent = Readonly<Record<string, unknown>>

/**
 * Handles a Feishu event. Feishu is answered once the promise settles: with success when it fulfils, and with code 500
 * when it rejects, which Feishu sends again later (spec §8.5).
 */
export type EventHandler = (event: FeishuEvent) => Promise<void>

/** A card callback's answer as Feishu takes it (spec §8.7): a toast, a card in place of the one clicked, both or none. */
export interface CardResponse {
  readonly toast?: { readonly type: ToastKind; readonly content: string }
  readonly card?: { readonly type: 'raw'; readonly data: object }
}

/** Why the SDK gave up on a connection for good (spec §8.1 "重建"): it connects no more. */
export interface ConnectionFailure {
  /** The SDK's words. */
  readonly message: string
  /** The error code the endpoint refused the connection with; absent when the reconnects ran out. */
  readonly code?: number
}

/**
 * What a long connection tells the plugin, and asks it (spec §8.9 "分层"). `ready`: it is up for the first time, before
 * which failed attempts are retried without a word; `dropped`: it was lost, and the SDK reconnects by itself;
 * `reconnected`: it is up again; `failed`: the SDK gave up for good. An event goes to the handler of its type in
 * `events`; a type with none is answered with success and goes nowhere (spec §8.5). A card callback goes to
 * `cardAction`, and what that fulfils with is the answer: undefined answers with nothing; a rejection, with code 500.
 */
export interface ConnectionListener {
  readonly ready: () => void
  readonly dropped: () => void
  readonly reconnected: () => void
  readonly failed: (failure: ConnectionFailure) => void
  readonly events: Readonly<Record<string, EventHandler>>
  readonly cardAction: (action: FeishuEvent) => Promise<CardResponse | undefined>
}

/** One long connection, an SDK instance of its own (spec §8.1 "重建：先建后关"): started once, closed once. */
export interface Connection {
  /** Starts connecting, and returns at once: `ready` says when it is up. Once started or closed, it does nothing. */
  start(): void
  /** Closes it at once, socket and timers, at any point: nothing reconnects, and an answer not yet sent never is. */
  close(): void
}

/** Makes a new long connection with `credentials`, telling `listener`; it reaches the network only once started. */
export type OpenConnection = (credentials: Credentials, listener: ConnectionListener) => Connection

/** The ports the plugin reaches the world through (spec §8.9 "分层"). */
export interface FeishuPorts {
  readonly readSecret: ReadSecret
  readonly openApi: OpenApi
  /** Opens a long connection: long-connection.ts's sdkConnections in index.ts. */
  readonly openConnection: OpenConnection
}

/** The hooks the plugin publishes (spec §5.4). */
const PUBLISHES = [feishuConnection, feishuInbound, feishuRecalled] as const

/**
 * The core's services the plugin reaches: the entry, which Feishu's events go to (spec §8.5, §8.7; tickets 30, 31), and
 * `delivery`, which a recall goes to (spec §4.4 "撤回即取消").
 */
const DEPS = [inbound, delivery] as const

/**
 * The hooks of other plugins the plugin taps, each of which may have no publisher: power.event, the hook itself and
 * not the name of the power plugin (spec §5.4 "谁的钩子", §8.1), so that the plugin is active
 * without it.
 */
const OPTIONAL = [powerEvent] as const

/** The `ctx` of the plugin's handlers: what its intake reaches the core through. */
export type FeishuCtx = PluginCtx<typeof PUBLISHES, typeof DEPS, typeof OPTIONAL>

/** The `ctx` of the plugin's setup(). */
type FeishuSetupCtx = PluginSetupCtx<typeof PUBLISHES, typeof DEPS, typeof OPTIONAL>

/** What a generation's setup() registers at the root: the `feishu` service's actions, and its tap on power.event. */
type FeishuFragment = Fragment<typeof host.members, FeishuCtx>

/**
 * Hands an event of one type over, given the moment the SDK instance it came over came up (spec §8.1 "连上的时刻"); what
 * its promise does is what an EventHandler's does. It reaches the core before it awaits anything (spec §5.5 item 16).
 */
export type Inlet = (event: FeishuEvent, connectedAt: number) => Promise<void>

/** Where a generation's long connections hand what Feishu sends (spec §8.5, §8.7): events by type, and card callbacks. */
export interface Intake {
  readonly events: Readonly<Record<string, Inlet>>
  readonly cardAction: (action: FeishuEvent) => Promise<CardResponse | undefined>
}

/**
 * What a generation's intake works with beside its `ctx`: from what the host gave the generation's factory, the clock a
 * card callback's 3 s and a group message's call of feishu.inbound run on, the log, and the plugin's store, which
 * keeps the menu events seen (spec §8.7); the generation's own actions, through which the plugin replies outside the
 * kernel (spec §8.5 "配对"); and, from the generation's record of the cards that are streaming (stream.ts, Streaming),
 * whether the card of the message `messageId` is streaming now, which a click on a card asks (spec §8.7 "流式卡片"); and
 * which chats are groups, where it notes the ones messages come from.
 */
export interface IntakeParts {
  readonly clock: Clock
  readonly log: PluginLog
  readonly store: Store
  readonly actions: Pick<FeishuService, 'reply'>
  readonly streaming: (messageId: string) => boolean
  readonly groups: Groups
}

/** Makes the intake of a generation, which reaches the core through the generation's `ctx`. */
export type MakeIntake = (ctx: FeishuCtx, parts: IntakeParts) => Intake

/**
 * What a test may give the constructor in place of the plugin's own (index.ts gives nothing): an intake, which sees
 * what the long connections hand over and through which generation; and the endpoint's error codes that say Feishu
 * refused the credentials, the one measured on the test app by default (connection.ts, REFUSED_CODES).
 */
export interface FeishuOptions {
  readonly intake?: MakeIntake
  readonly refusedCodes?: ReadonlySet<number>
}

/** The `feishu` plugin for the App ID of its configuration, versioned as the bridge is. */
export function createFeishu(input: FactoryInput<'feishu'>, ports: FeishuPorts, options: FeishuOptions = {}) {
  return host.plugin({
    name: 'feishu',
    version: manifest.version,
    publishes: PUBLISHES,
    deps: DEPS,
    optional: OPTIONAL,
    provides: [feishu],
    setup: (ctx) => start(input, ports, options, ctx),
  })
}

/**
 * The plugin's own intake: messages (receive.ts; spec §8.5), recalls (recall.ts; spec §4.4 "撤回即取消"), and menu
 * events, handed to the core's entry once per event ID (clicks.ts; spec §8.7); no other event, so that the SDK answers a
 * reaction, the bot's own included, with success and hands it nowhere (spec §8.0, §8.5). A card callback goes to the core's entry and is answered with what came of it (clicks.ts).
 */
export function feishuIntake(ctx: FeishuCtx, parts: IntakeParts): Intake {
  return {
    events: {
      [MESSAGE_EVENT]: messageInlet(ctx, parts),
      [RECALL_EVENT]: (event) => recalled(ctx, parts, event),
      [MENU_EVENT]: (event, connectedAt) => clickMenu(ctx, parts, event, connectedAt),
    },
    cardAction: (callback) => clickCard(ctx, parts, callback),
  }
}

/**
 * One generation's setup(): the attachment cache swept, the secret read, the generation's own long connection built and
 * started, its events handed to the generation's intake, power.event tapped for it, and the `feishu` service bound to
 * actions that call the open API as this app, with a token of their own, through a send queue of their own (spec §8.2),
 * keeping the generation's record of the cards that are streaming (spec §8.7 "流式卡片"), which the intake asks.
 * The token endpoint refusing the credentials stops that connection (`Link.refuse`, spec §16.3): the API is made before
 * the connection, whose intake replies through it, and is first asked for a token by a request no sooner than setup()
 * made both. The tap is the generation's root fragment's, so it lives as long as the connection it tells. The
 * fragment's dispose() stops the queue: what it has not sent is given up (`stopped`). The kernel disposes a generation
 * only once the calls through it have settled or, after 5 s, been aborted (spec §8.2 "插件停下时"), so a caller through
 * the kernel that was still waiting then has had the kernel's error already; `stopped` reaches whoever holds the queue's
 * promise outside the kernel, as a stream's handle does.
 */
async function start(
  input: FactoryInput<'feishu'>,
  ports: FeishuPorts,
  options: FeishuOptions,
  ctx: FeishuSetupCtx,
): Promise<FeishuFragment> {
  const { cacheDir, clock, log, report, current, store } = input
  const attachments = new Attachments(cacheDir, clock, log)
  attachments.sweep()
  const appId = input.config.feishu.app_id
  const appSecret = await ports.readSecret(appId)
  const api = new Api(ports.openApi, appId, appSecret, clock, (code) => {
    link.refuse(code)
  })
  const queue = new SendQueue(api, clock)
  const streaming = new Streaming(clock)
  const groups = new Groups(store)
  const actions = new Actions({ queue, attachments, streaming, groups })
  const { intake = feishuIntake, refusedCodes = REFUSED_CODES } = options
  const link = ctx.resource<Link>(
    'ws',
    () =>
      new Link({
        open: ports.openConnection,
        credentials: { appId, appSecret },
        intake: intake(ctx, { clock, log, store, actions, streaming: (messageId) => streaming.has(messageId), groups }),
        refusedCodes,
        clock,
        log,
        report,
        current,
        announce: announcer(ctx, clock, log),
        signal: ctx.signal,
      }),
    closeLink,
  )
  link.start()
  return {
    provides: [provide(feishu, actions)],
    taps: (tap) => [
      tap(powerEvent, (event) => {
        link.power(event)
      }),
    ],
    dispose: () => {
      queue.stop()
    },
  }
}

function closeLink(link: Link): void {
  link.close()
}
