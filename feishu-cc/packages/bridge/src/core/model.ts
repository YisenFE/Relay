// The core's data as its actions take and give it (spec §4.2, §4.3, §4.4): what a plugin passes in, what it reads back,
// and the events the core hands to its outlet after each commit. Types only; the host contract module re-exports them
// for plugins (src/host/contract.ts).

import type { Json } from './plugin-store.ts'

/** Where a message stands (spec §4.4 "状态与转换"). */
export const INBOUND_STATES = [
  'received',
  'awaiting_pick',
  'queued',
  'sent',
  'submitting',
  'delivered',
  'dropped',
  'failed',
  'unknown',
  'rejected',
  'discarded',
  'handled',
] as const
export type InboundState = (typeof INBOUND_STATES)[number]

/** How a message came (spec §4.4 "定路径"): written when it is registered and never worked out again. */
export const PATHS = ['live', 'catchup', 'pick', 'new', 'watch'] as const
export type Path = (typeof PATHS)[number]

/** The paths of a form that opens a session for its first message (spec §4.4 "开会话路径"). */
export const SPAWN_PATHS = ['new', 'watch'] as const
export type SpawnPath = (typeof SPAWN_PATHS)[number]

/** What a message is (spec §4.2 `inbound.kind`): a prompt, a slash command, or a text command of the main chat. */
export const KINDS = ['prompt', 'slash', 'chat_command'] as const
export type Kind = (typeof KINDS)[number]

/** Whether a process holds the session open (spec §7.2): written by the agent adapter. */
export const LIVENESSES = ['attached', 'blocked', 'detached'] as const
export type Liveness = (typeof LIVENESSES)[number]

/** What the session is doing (spec §6.1). */
export const ACTIVITIES = ['busy', 'waiting', 'idle'] as const
export type Activity = (typeof ACTIVITIES)[number]

/**
 * Whether the session's holder answers (spec §4.4 "M6 加的行", "持有者答不答"), as its agent adapter says it through
 * `sessions.setHolding`: its registration was taken and it polls (`answering`); the member chosen to hold it changed
 * and has not registered yet (`handover`); it holds the session and stopped polling (`silent`). It means something only
 * while the session is attached.
 */
export const HOLDINGS = ['answering', 'handover', 'silent'] as const
export type Holding = (typeof HOLDINGS)[number]

export const SESSION_KINDS = ['terminal', 'bg'] as const
export type SessionKind = (typeof SESSION_KINDS)[number]

/**
 * A process that was on session `from` registering `to` (`sessions.moved`, spec §4.3 "M6 的改动"), as its agent
 * adapter tells the core in that registration's transaction.
 */
export interface SessionMove {
  readonly from: string
  readonly to: string
  /**
   * Every instance the process registered on `from`, the one registering now included: a barrier is matched by process,
   * not by instance (spec §4.4 "屏障落定").
   */
  readonly instances: readonly string[]
}

/** What `session.moved` hands on (spec §5.4): a process went from `from` to `to`, and whether the topic followed. */
export interface SessionMoved {
  readonly from: string
  readonly to: string
  /** True only when a move from Feishu landed and its topic was bound to `to` (spec §9.7 step 2). */
  readonly followed: boolean
}

/** What an agent adapter registers about a session (`sessions.upsert`). */
export interface Registration {
  readonly sessionId: string
  /** The agent kind, the key `agent.adapter` is dispatched by. */
  readonly agent: string
  readonly configDir: string
  readonly cwd: string
  readonly transcriptPath: string
  readonly kind: SessionKind
  /**
   * The session's name; for one the core started, the name it was started with (`Spawn.name`), by which its
   * registration is recognised even without its ticket (spec §4.3 "票 37 的实现", step 1; §7.8).
   */
  readonly name: string | null
  /** The capability flags the session declares (spec §6.1). */
  readonly capabilities: readonly string[]
  /**
   * The launch ticket the adapter gave when the core asked it to start this session (spec §2 "启动凭据"), which the
   * session carries again at its registration; null or absent for a session the core did not start.
   */
  readonly ticket?: string | null
}

/** A session as the core holds it (spec §4.2 `sessions`); the launch ticket of its registration is not stored. */
export interface Session extends Omit<Registration, 'ticket'> {
  /** Null until the adapter first says. */
  readonly liveness: Liveness | null
  /** Since when the session is detached, in ms on the injected clock; null while it is not. */
  readonly detachedSince: number | null
  readonly state: Activity | null
  readonly waitingFor: string | null
  /** The turn running now (spec §7.4). */
  readonly promptId: string | null
  /** When it last registered, in ms on the injected clock. */
  readonly lastSeen: number
  /** When it was forgotten (spec §9.6), in ms on the injected clock; null while it is not. A registration clears it. */
  readonly forgottenAt: number | null
  /**
   * Whether its holder answers, as the adapter last said (`sessions.setHolding`); null when nobody said since the core
   * was made or the session last detached or was blocked.
   */
  readonly holding: Holding | null
  /** Since when `holding` is what it is, in ms on the injected clock; null with it. */
  readonly holdingSince: number | null
}

/**
 * How a turn ended, as the agent adapter says it with the update that ends it (spec §4.3 `sessions.setState`):
 * whether it was interrupted (Esc in the terminal, "中断" in Feishu), which the core acts on, and the reason in the
 * agent's own words, which it only passes on.
 */
export interface TurnEnd {
  readonly interrupted: boolean
  readonly reason: string
}

/** What a session is doing (spec §6.1), as `session.state` hands it on: its activity, what it waits for, its turn. */
export interface SessionState {
  readonly state: Activity
  /** Null unless the activity is `waiting`. */
  readonly waitingFor: string | null
  /** The turn running now (spec §7.4). */
  readonly promptId: string | null
}

/** What `sessions.setState` writes; `ended` when the update ends the turn `promptId` names, never stored. */
export interface ActivityUpdate extends SessionState {
  readonly ended?: TurnEnd
}

/** A turn that ended, as `turn.completed` hands it on: the turn, as the update that ended it names it, and how. */
export interface CompletedTurn {
  readonly promptId: string | null
  readonly ended: TurnEnd
}

/**
 * A neutral update of a session (spec §6.1 "会话更新"), which `sessions.update` passes on as `session.update` and never
 * stores.
 */
export interface SessionUpdate {
  /** `message_chunk`, `tool_call`, `tool_call_update`, `plan`, `usage`, `notice`, `event` or `turn_ended`. */
  readonly kind: string
  /** The transcript entry it comes from; the empty string while `committed` is false (spec §6.1 "M6 交出的那一层"). */
  readonly uuid: string
  /** The turn it belongs to. */
  readonly promptId: string
  /** True from the transcript, false from the live typing display. */
  readonly committed: boolean
  /** What the update says; its shape is the kind's, set by the milestone that uses it. */
  readonly content: Json
}

/** How a tool call counts on one line with those beside it: `Read 2 files`, `Ran 1 shell command`. */
export interface Tally {
  /** The place among the counts of the line: the lowest is named first. */
  readonly rank: number
  /** What says that it was done, and that it is being done: `Read`, `Reading`. */
  readonly done: string
  readonly doing: string
  /** What is counted, one of it and more. */
  readonly one: string
  readonly many: string
  /** What it was done to, when the same twice counts once; null when each call counts. */
  readonly what: string | null
  /** What is said under the line while the call runs: `$ npm test`. */
  readonly now: string
}

/**
 * How the agent's own terminal shows a tool call, in a `tool_call` update as `look`: null for one it does not show. The
 * adapter words it, so that whoever draws a turn knows no tool. What came of the call is the `came` of its
 * `tool_call_update`, a line, empty for nothing.
 */
export interface RowLook {
  /** The tool as the terminal calls it, and what follows its name: `Update` and `(src/a.ts)`. */
  readonly name: string
  readonly rest: string
  /** How it is counted with the calls beside it; null for one with a line of its own. */
  readonly tally: Tally | null
}

/** A topic: what the topic-making port gives back for a session (spec §4.3 `bindings.ensure`). */
export interface Thread {
  readonly chatId: string
  readonly rootMessageId: string
  readonly threadId: string
}

/** A session bound to its topic (spec §4.2 `bindings`): one to one, both ways. */
export interface Binding extends Thread {
  readonly sessionId: string
}

/** A session's takeover (spec §4.2 `takeover`). */
export interface Takeover {
  readonly sessionId: string
  readonly enabled: boolean
  /** Since when it has been on or off, in ms on the injected clock. */
  readonly since: number
  /** Who set it: the plugin or action, as the caller names it. */
  readonly source: string
}

/**
 * What a message waits for while it is `queued` (spec §4.2 `inbound.waiting_for`, §4.4 "等待的上限"): the session to
 * be resumed in the background (`resume`), the agent adapter to report the session (`report`), the person to pick a
 * session (`pick`, for `awaiting_pick`), the new session it opened to register and get its topic (`spawn`, spec §4.4
 * "开会话路径"), the session's holder to change hands (`handover`) or to answer again (`silent`, spec §4.4 "M6 加的行"),
 * or a move from Feishu ahead of it in its session's queue (the barrier, spec §4.4 "排在换会话后面"): to run, with no
 * limit (`move`); to land, once it ran (`landing`); or, unknown whether it ran, for 30 seconds all the same
 * (`move-unknown`); or a slash command ahead of it in its topic to be classified (`classify`, M6 ticket 39).
 */
export const WAIT_FOR = [
  'resume',
  'report',
  'pick',
  'spawn',
  'handover',
  'silent',
  'move',
  'landing',
  'move-unknown',
  'classify',
] as const
export type WaitFor = (typeof WAIT_FOR)[number]

/**
 * Why a message was turned away or failed (spec §4.4 "排不排队"), which the notice and its buttons go by: the session is
 * not taken over ("接管并发送"), has no topic, is open in a terminal not using feishu-cc (`blocked`), or waits for the
 * person (`waitingFor` as the session's activity says it); the turn was interrupted ("回合已被中断"); the session was
 * forgotten; a plugin vetoed it, saying why; an interception hook threw, ran past its limit or was aborted, saying
 * which and why; it waited past the limit of what it waited for; or the agent adapter could not start resuming the
 * session, or a new one, saying why; or the new session's topic could not be made, saying why; or it came more than 30
 * seconds after the session's holder was judged not answering, and it has not answered since (`not-answering`); or,
 * a slash command, the agent adapter refused it from Feishu, saying why (`agent-refused`, which "重新发送" is not for),
 * or no adapter answered when the core asked how to classify it (`agent-absent`, M6 ticket 18); or, behind a move from
 * Feishu, the terminal moved to a session that has a topic of its own (`moved-to-bound`, spec §9.7 step 3).
 */
export type Reason =
  | { readonly code: 'not-taken-over' }
  | { readonly code: 'unbound' }
  | { readonly code: 'blocked' }
  | { readonly code: 'interrupted' }
  | { readonly code: 'forgotten' }
  | { readonly code: 'not-answering' }
  | { readonly code: 'agent-absent' }
  | { readonly code: 'moved-to-bound' }
  | { readonly code: 'waiting'; readonly waitingFor: string | null }
  | { readonly code: 'vetoed'; readonly text: string }
  | { readonly code: 'agent-refused'; readonly text: string }
  | { readonly code: 'intercept-failed'; readonly hook: Intercepting; readonly text: string }
  | { readonly code: 'timed-out'; readonly waitingFor: WaitFor }
  | { readonly code: 'resume-failed'; readonly text: string }
  | { readonly code: 'spawn-failed'; readonly text: string }
  | { readonly code: 'topic-failed'; readonly text: string }
  | { readonly code: 'command-failed'; readonly text: string }

/**
 * The calls the core makes on a message's way into its session whose failure turns it away: the two interception
 * hooks, and a slash command's classification through `agent.adapter` (M6 ticket 18).
 */
export type Intercepting = 'inbound.rewrite' | 'inbound.veto' | 'agent.adapter'

/** One message as the core holds it (spec §4.2 `inbound`). */
export interface Inbound {
  /** The idempotency key: the Feishu message id. */
  readonly key: string
  readonly kind: Kind
  readonly sessionId: string | null
  readonly threadId: string | null
  readonly path: Path
  readonly state: InboundState
  /** The attempt the message stands as now, from 1; a command's id names one (`commandId`). */
  readonly attempt: number
  /** The instance that confirmed the current attempt: the adapter's opaque name for it. */
  readonly confirmedBy: string | null
  /** What the current attempt was reported to have done; null until a report. */
  readonly result: Result | null
  readonly reason: Reason | null
  /** The Feishu create_time, in ms: the queue's order, then the key. */
  readonly createTime: number
  /** The text as it came. */
  readonly text: string
  /** The text sent into the session, as `inbound.rewrite` left it; null until the message is routed that far. */
  readonly sendText: string | null
  /**
   * What the message carried besides its text, as `claim` was given it, in its order (spec §4.2 `inbound.attachments`);
   * every attempt keeps it. Empty for a form's message that `claimSpawn` registered; a session selector's message that a
   * form takes keeps its own.
   */
  readonly attachments: readonly Attachment[]
  /** Since when it waits, in ms on the injected clock: its limit counts from here (spec §4.4 "等待的上限"). */
  readonly waitingSince: number | null
  /** What it waits for; null while it waits for nothing with a limit. */
  readonly waitingFor: WaitFor | null
  /** The session it opens and how far that got, for a message of a form (spec §4.4 "开会话路径"); null otherwise. */
  readonly spawn: Spawn | null
  /**
   * The message id of the notice posted for the state the message is in now (`inbound.setNotice`); null until one is
   * recorded, and again after every change of state, so that `inbound.replayNotices` covers the notice of each state.
   */
  readonly noticeCard: string | null
  /**
   * The card notices go on while the message has no topic (spec §4.4 "在哪里提示"): a form's card, or the session
   * selector it was picked on, or that timed out waiting for a pick; null otherwise.
   */
  readonly originCard: string | null
}

/** The states the person is told about (spec §4.4 "在哪里提示"): a notice is posted for each. */
export const NOTICE_STATES = ['awaiting_pick', 'rejected', 'dropped', 'failed', 'unknown', 'discarded'] as const

/**
 * How far opening a session for a form's first message got (spec §4.2 `inbound.spawn`, §4.4 "开会话路径"): registered,
 * not yet asked of the adapter (`pending`); the adapter asked to start it (`launching`); its launch ticket recorded,
 * waiting for the session to register (`launched`); the session registered, its topic still to make ("会话已到、待建话
 * 题", `arrived`); bound to its topic (`bound`).
 */
export const SPAWN_PROGRESS = ['pending', 'launching', 'launched', 'arrived', 'bound'] as const
export type SpawnProgress = (typeof SPAWN_PROGRESS)[number]

/** The session a form's message opens (spec §4.2 `inbound.spawn`): what to start, and how far it got. */
export interface Spawn {
  /** The agent kind, the key `agent.adapter` is dispatched by. */
  readonly agent: string
  readonly cwd: string
  readonly progress: SpawnProgress
  /** The name the session is started with (`<第一句话的开头> <短码>`); null until the adapter is asked. */
  readonly name: string | null
  /** When the adapter was asked, in ms on the injected clock; null until then. */
  readonly startedAt: number | null
  /** The launch ticket the adapter gave (spec §2 "启动凭据"); null until it answers. */
  readonly ticket: string | null
  /** Set when others read the form's card, which stands in a group: what is written there names nothing of the computer. */
  readonly shared?: true
}

/** A form that opens a session with its first message, as it was submitted (`inbound.claimSpawn`, spec §4.3). */
export interface SpawnForm {
  /** The message id of the form's card: the key is `spawn:<cardId>`, and notices go on it until the topic exists. */
  readonly cardId: string
  /**
   * The message a session selector stood for, when the form was opened from its "新建会话": that message becomes the
   * first one, keeping its key. Null for a form opened otherwise.
   */
  readonly messageId: string | null
  readonly path: SpawnPath
  readonly agent: string
  readonly cwd: string
  /** The first message. */
  readonly text: string
  /** Whether others read the form's card (`Spawn.shared`). */
  readonly shared?: true
}

/** What `inbound.claimSpawn` answers. */
export type SpawnClaimed =
  /** Registered, or registered again after it failed, and routed; `state` is where that left it. */
  | { readonly outcome: 'started'; readonly state: InboundState }
  /** The form was submitted before and its message has not failed: nothing changed ("已经提交过"). */
  | { readonly outcome: 'submitted'; readonly state: InboundState }
  /** The selector's message is gone, or no longer waiting for a pick: nothing changed. */
  | { readonly outcome: 'changed' }

/**
 * What an attachment is (spec §8.5 "附件"): a picture (`image`: an image message, or a picture in rich text), a file
 * (`file`), a voice message (`audio`) or a video (`video`: a video message, Feishu's `media`, or a video in rich text).
 * The core keeps it and reads nothing into it; what is done with each kind is the plugins' (spec §11.3).
 */
export const ATTACHMENT_KINDS = ['image', 'file', 'audio', 'video'] as const
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number]

/**
 * A picture, file, voice message or video a message carries (spec §4.3 "M5 的改动", §8.5 "附件"). Nothing is downloaded
 * as the message comes: before it goes into its session, the `inbound` plugin downloads each through `feishu.download`
 * and writes the path into its text (M7, spec §11.3).
 */
export interface Attachment {
  readonly kind: AttachmentKind
  /** Feishu's key of the resource: a picture's `image_key`, the others' `file_key`. */
  readonly key: string
  /** The file's name, when Feishu gives one; null otherwise. */
  readonly name: string | null
}

/** A message from Feishu, as the Feishu plugin or the catch-up plugin hands it to `inbound.claim`. */
export interface Message {
  readonly messageId: string
  /** The sender's open_id, checked against `security.allowlist`. */
  readonly sender: string
  readonly chatId: string
  /** The topic it was sent in; null in the main chat. */
  readonly threadId: string | null
  /** Feishu's create_time, in ms. */
  readonly createTime: number
  /**
   * When the SDK instance it came over came up, in ms (spec §8.1 "连上的时刻"): a message created before 2 s after that
   * is taken as sent offline, as is one more than 10 s old when the core takes it in (spec §4.4 step 3).
   */
  readonly connectedAt: number
  /** The text as it came; empty for a message with no text, such as a picture alone. */
  readonly text: string
  /** What it carries besides its text, in its order; empty for none. */
  readonly attachments: readonly Attachment[]
}

/** What `inbound.claim` answers. */
export type Claimed =
  /** The sender is not on the allowlist: logged, not registered. */
  | { readonly outcome: 'refused' }
  /** Seen for the first time; `state` is where routing left it. */
  | { readonly outcome: 'first'; readonly state: InboundState }
  /** Seen before: nothing new is registered; `state` is where it stands now. */
  | { readonly outcome: 'seen'; readonly state: InboundState }
  /**
   * Its text was the pairing code (spec §16.3 "配对"): registered as `handled`, the code used up, and the allowlist
   * written as its sender alone. The configuration in effect changes once the reload that write queued has run.
   */
  | { readonly outcome: 'paired' }
  /**
   * Its text was the pairing code: registered as `handled` and the code used up, but config.update refused to write the
   * allowlist, or threw; `reason` is why, in its words, which the core logs (`pair.failed`). The allowlist is as it was.
   */
  | { readonly outcome: 'pair-failed'; readonly reason: string }

/** A click on a card button, as the Feishu plugin hands it to `inbound.click`. */
export interface CardAction {
  /** The operator's open_id, checked against `security.allowlist`. */
  readonly operator: string
  /** The message id of the card. */
  readonly cardId: string
  /** The action's name: the key `card.action` is dispatched by. */
  readonly action: string
  /** The button's value. */
  readonly value: Json
  /** What the form the button submits holds, by the name of each field (spec §8.7); absent for any other button. */
  readonly form?: Readonly<Record<string, Json>>
}

/** The kinds of toast, as Feishu names them (spec §8.7). */
export type ToastKind = 'info' | 'success' | 'warning' | 'error'

/** A toast: the line Feishu pops up over the card that was clicked. */
export interface Toast {
  readonly kind: ToastKind
  readonly text: string
}

/**
 * What a `card.action` handler returns (spec §5.4 `card.action`), and `inbound.click` hands back as it came: the toast
 * to pop up and the card to put in place of the one clicked, each optional. A handler that has nothing to show returns
 * `{}`; one that returns undefined has not handled the click (spec §5.5 item 5). The Feishu plugin answers the click
 * with it (spec §8.7). The shape is the host's, as the hook is: a handler does not depend on the Feishu plugin.
 */
export interface CardAnswer {
  readonly toast?: Toast
  /** A whole card, in JSON 2.0 when the one clicked is (spec §8.7). */
  readonly card?: object
}

/** A click on an item of the bot's menu, as the Feishu plugin hands it to `inbound.menu` (spec §4.3). */
export interface MenuClick {
  /** The operator's open_id, checked against `security.allowlist`. */
  readonly operator: string
  /** The item's event key: the key `menu.click` is dispatched by. */
  readonly eventKey: string
  /** When it was clicked, in ms, as a message's `createTime`; NaN when the event does not say, which counts as now. */
  readonly createTime: number
  /** When the SDK instance it came over came up, as a message's `connectedAt`. */
  readonly connectedAt: number
}

/** What `inbound.menu` answers. */
export type MenuClicked =
  /** The operator is not on the allowlist: logged; `menu.click` was not called. */
  | { readonly outcome: 'unauthorized' }
  /** Clicked while the computer was offline (spec §13.4): logged; `menu.click` was not called. */
  | { readonly outcome: 'offline' }
  /** Past the entry: what `menu.click` did with it. */
  | Dispatched<unknown>

/**
 * `/feishu` typed in a terminal (spec §9.5, protocol rule 13), as the agent adapter hands it to
 * `inbound.terminalCommand`: `command.terminal` is dispatched by the first word of `args`, its subcommand.
 */
export interface TerminalCommand {
  /** The session the terminal has open. */
  readonly sessionId: string
  /** What followed `/feishu`, as typed. */
  readonly args: string
}

/**
 * A text command of the main chat (spec §15.3), as `command.chat` is called with it, dispatched by its first word
 * (`/list`): the message's key and its text as it came.
 */
export interface ChatCommand {
  readonly key: string
  readonly text: string
}

/** What `inbound.click` answers. */
export type Clicked =
  /** The operator is not on the allowlist: the Feishu plugin shows "无权操作"; `card.action` was not called. */
  | { readonly outcome: 'unauthorized' }
  /** The same button of the same card within 10 s of the click that was handled: not handled again. */
  | { readonly outcome: 'duplicate' }
  /** Past the entry: what `card.action` did with it; handled, with the very `CardAnswer` its handler returned. */
  | Dispatched<CardAnswer>

/**
 * What a keyed dispatch hook did (spec §5.4 "分派": `card.action`, `menu.click`, `command.terminal`, `command.chat`),
 * as the core hands it back to its caller: a handler answered, with what it returned (spec §5.5 item 5); no handler
 * answered, since none taps the key or the one that does returned nothing ("没有处理"); or the handler threw, the
 * error given back as it came, and logged.
 */
export type Dispatched<R> =
  | { readonly outcome: 'handled'; readonly result: R }
  | { readonly outcome: 'unhandled' }
  | { readonly outcome: 'failed'; readonly error: unknown }

/** A message's text on its way into a session, which `inbound.rewrite` may change and `inbound.veto` may refuse. */
export interface Draft {
  readonly text: string
}

/** What the interception hooks are told about the message beside its draft. */
export interface InboundContext {
  readonly key: string
  /** Null for a form's first message before its session opened (spec §4.4 "开会话路径"). */
  readonly sessionId: string | null
  readonly kind: Kind
}

/**
 * What the core asks an agent adapter through `agent.adapter` (spec §6.2), by `op`: about a session, to start one,
 * how to classify a slash command, or to interrupt a turn.
 */
export type AdapterRequest =
  | SessionRequest
  | LaunchRequest
  | ClassifyRequest
  | HistoryRequest
  | AnswerRequest
  | AskRequest

/**
 * Ask the agent's smallest model something beside the session (`ask`, spec §7.5), on the session's own account: `text`,
 * as `system` tells it to take that. The session goes on as it is and never knows. The plugins ask through
 * `sessions.ask`.
 */
export interface AskRequest {
  readonly op: 'ask'
  readonly sessionId: string
  readonly system: string
  readonly text: string
}

/**
 * Answer the slash command `text` in the chat, without the session's terminal (`answer`, spec §7.5): one that only shows
 * something of the session, which in a terminal opens a screen. Which commands those are, and the words, are the
 * agent's. The plugins ask through `sessions.answer`.
 */
export interface AnswerRequest {
  readonly op: 'answer'
  readonly sessionId: string
  readonly text: string
}

/** What `answer` answers, for a card: a title, each fact under its label, and of when they are, or why there are none. */
export interface Answer {
  readonly title: string
  readonly facts: readonly { readonly label: string; readonly value: string }[]
  readonly note: string
  /** What the command takes, when it was sent without: a button each, which sends `command`. */
  readonly choices?: readonly { readonly label: string; readonly command: string }[]
}

/**
 * Read back what a session's transcript holds (`history`, M7): the updates of the turn `promptId`, or, null, of the
 * whole session, those a rewind left behind excluded. What "详情" and "完整记录" show, what a card is redrawn from, and
 * where the sync progress is set when a takeover is turned on. The plugins ask through `sessions.history`.
 */
export interface HistoryRequest {
  readonly op: 'history'
  readonly sessionId: string
  readonly promptId: string | null
}

/** What `history` answers: the updates in the transcript's order, and its last entry's uuid (null when it has none). */
export interface History {
  readonly updates: readonly SessionUpdate[]
  readonly lastUuid: string | null
  /**
   * How the session's latest turn ended, as far as the transcript tells: with its answer, interrupted, or on an error of
   * the API, whose words are its last text. Left out while it runs, when it ended otherwise, and when the transcript
   * does not say.
   */
  readonly ended?: 'answer' | 'interrupted' | 'error'
}

/**
 * About a session: the commands it may list changed, so answer its held poll now (`listableChanged`); resume it in the
 * background (`resume`, spec §7.7); or interrupt one of its turns (`cancel`).
 */
export type SessionRequest = { readonly op: 'listableChanged' | 'resume'; readonly sessionId: string } | CancelRequest

/**
 * Interrupt the turn `promptId` of the session (spec §4.3 "M6 的改动", §7.5 "中断"): the core accepted it and took back
 * what nobody confirmed. The adapter answers `true` once it queued its abort, `{ ended: true }` when that turn is no
 * longer the session's current one, or `{ failed }` when it cannot reach the holder.
 */
export interface CancelRequest {
  readonly op: 'cancel'
  readonly sessionId: string
  readonly promptId: string
}

/**
 * Start a session in the background in `cwd`, named `name`, with no message (`spawn`, spec §4.4 "开会话路径", §7.8):
 * the adapter answers with its launch ticket, which the session carries again when it registers.
 */
export interface LaunchRequest {
  readonly op: 'spawn'
  readonly cwd: string
  readonly name: string
}

/**
 * How a slash command is to go (`classify`, spec §4.4 "路由（消息）", the paragraph after the table): the core asks once
 * as it routes the command, past interception, the adapter of the session's agent, or, on the open-session path, of the
 * agent to open, with no session yet. The adapter answers with a refusal or whether the command moves its terminal to
 * another session: which commands those are is the agent's knowledge, never the core's (spec §7.5).
 */
export interface ClassifyRequest {
  readonly op: 'classify'
  readonly sessionId: string | null
  /** The command as it is to be sent, as interception left it. */
  readonly text: string
}

/**
 * What an agent adapter answers through `agent.adapter`: `true`, handled (for `resume`: started, whose success the
 * session's registration shows; for `cancel`: its abort queued); for `spawn`, started, with its launch ticket; for
 * `cancel`, that the turn already ended (`ended`); or, for `resume`, `spawn` and `cancel`, why it failed at once; for
 * `classify`, the command refused from Feishu, saying why in the words the notice shows, or whether it moves the
 * session; for `history`, what the transcript holds; for `answer`, what the command shows, or `true` when it is not one
 * the agent answers itself; for `ask`, what the model said.
 */
export type AdapterAnswer =
  | true
  | { readonly ticket: string }
  | { readonly ended: true }
  | { readonly failed: string }
  | { readonly refuse: string }
  | { readonly movesSession: boolean }
  | { readonly history: History }
  | { readonly answer: Answer }
  | { readonly said: string }

/** What `spawn.newSession` is asked to start (spec §4.3 `spawn`): no message goes with it. */
export interface SpawnRequest {
  /** The agent kind, the key `agent.adapter` is dispatched by. */
  readonly agent: string
  readonly cwd: string
  /** The name to start it with, which the adapter can find it by (spec §7.8). */
  readonly name: string
}

/** What `spawn.newSession` answers: started, with its launch ticket, or why it failed at once. */
export type Launched = { readonly outcome: 'launched'; readonly ticket: string } | Failed

/** What `spawn.resume` answers: started, or why it failed at once. */
export type Started = { readonly outcome: 'started' } | Failed

/** Why the adapter could not start what it was asked to, at once. */
export interface Failed {
  readonly outcome: 'failed'
  readonly reason: string
}

/** A command the holder may be given (`delivery.listable`): one attempt at a message, by its id. */
export interface Listed {
  /** `<key>~<attempt>`: unique across sessions (protocol rule 8). */
  readonly id: string
  readonly key: string
  readonly attempt: number
  readonly kind: Kind
  /** The text to send, as rewritten. */
  readonly text: string
}

/** A command the holder has been running long, as `inbound.stuck` hands it on (spec §4.4 "M6 加的行"). */
export interface StuckCommand {
  readonly key: string
  readonly attempt: number
  /** How long it has run, in ms, as the agent adapter timed it. */
  readonly elapsedMs: number
}

/**
 * What `delivery.confirm` decides (protocol rule 5); `again` names the attempt the message stands as now, when that is
 * another one, queued and nobody confirmed it.
 */
export type StartDecision = { readonly decision: 'execute' } | { readonly decision: 'void'; readonly again?: string }

/** A result that makes the message `delivered` (spec §4.4 `submitting`): the command went into the session. */
export type DeliveredResult =
  | { readonly outcome: 'accepted' }
  | { readonly outcome: 'ran'; readonly text?: string }
  | { readonly outcome: 'dialog' }

/**
 * What a confirmed command did, as protocol rule 6 words it, and as `delivery.report` takes it (spec §4.4
 * `submitting`): the delivered ones; `dropped` (the session refused it); `sessionLeft` (nothing ran: queued again);
 * `unsupported` (this mod cannot run it: `failed`); `failed` (Claude Code threw: `unknown`). `aborted` and `stale`
 * answer an abort, which the agent adapter keeps (spec §4.2 "不在核心表里的").
 */
export type Result =
  | DeliveredResult
  | { readonly outcome: 'dropped'; readonly reason: string }
  | { readonly outcome: 'sessionLeft' }
  | { readonly outcome: 'unsupported'; readonly reason: string }
  | { readonly outcome: 'failed'; readonly error: string }

/**
 * A command an instance lists at its registration as confirmed and not reported (protocol rule 7), as the agent
 * adapter hands it to `delivery.reconcile`: its id, and its result when it finished.
 */
export interface UnfinishedCommand {
  readonly id: string
  readonly result?: Result
}

/** What `delivery.withdraw` did (protocol rule 8). */
export type Withdrawn =
  /** Nobody had confirmed its latest attempt: it is `discarded`, listed no more, and runs nowhere. */
  | { readonly outcome: 'withdrawn' }
  /** Its latest attempt was confirmed and may have run: nothing changed; tell the person it was sent already. */
  | { readonly outcome: 'already-sent' }
  /** No such message, or it waits for nothing and did not run (turned away, discarded, dropped, failed, handled). */
  | { readonly outcome: 'not-waiting' }

/** What `delivery.cancel` answers (spec §4.3 "M6 的改动"): the button's side says it to the person who pressed. */
export type Cancelled =
  /** Accepted: what nobody confirmed was taken back, and the adapter queued the interruption for the terminal. */
  | { readonly outcome: 'sent' }
  /** The turn is not the session's current one, or the session is not registered: "这个回合已经结束". */
  | { readonly outcome: 'ended' }
  /** The session is not taken over, has no topic, or was forgotten: said as for a message turned away. */
  | { readonly outcome: 'refused'; readonly reason: Reason }
  /** The terminal cannot be reached now, saying why: "终端现在连不上，没能中断，稍后再按". */
  | { readonly outcome: 'unreachable'; readonly reason: string }

/** What a button's action did (spec §4.4 "按钮先校验状态"). */
export type Pressed =
  /** The action was taken; `state` is where the message stands after it. */
  | { readonly outcome: 'done'; readonly state: InboundState }
  /** The message is no longer in the state the button was for, or the attempt is another: nothing changed. */
  | { readonly outcome: 'changed' }

/**
 * A change of a message's state (spec §4.4), as `inbound.state` hands it on: on its session's scope, or on the root
 * while it has none. The attempt and the reason are what a notice and its buttons go by ("重新发送" takes the attempt).
 */
export interface InboundChange {
  readonly key: string
  /** Null while the message has no session. */
  readonly sessionId: string | null
  readonly state: InboundState
  readonly attempt: number
  readonly reason: Reason | null
  /** Whether it replays a state broadcast before, whose notice is not recorded (`inbound.replayNotices`). */
  readonly replay: boolean
}

/**
 * The state of a message a notice is of (`inbound.setNotice`): the `inbound.state` event the notice was posted for will
 * do. A message stands in one state twice at one attempt only when an `unknown` one with no result is reported
 * `failed` (it stays `unknown`, now final) or a `sent` one goes back to `queued` as its session detaches: a late notice of the first then
 * still lands on the second.
 */
export type NoticeOf = Pick<InboundChange, 'key' | 'state' | 'attempt'>

/**
 * What the core hands its outlet after a commit (spec §5.4 observation hooks); the host sends each out through its
 * dispatch queue as the hook it names (src/host/core-events.ts).
 */
export type CoreEvent =
  | ({ readonly hook: 'inbound.state' } & InboundChange)
  | { readonly hook: 'session.registered'; readonly session: Session }
  | { readonly hook: 'session.forgotten'; readonly sessionId: string }
  | ({ readonly hook: 'session.moved' } & SessionMoved)
  | SessionEvent

/** The events of the core that go on their session's scope. */
export type SessionEvent =
  | { readonly hook: 'session.renamed'; readonly sessionId: string; readonly name: string }
  | { readonly hook: 'session.liveness'; readonly sessionId: string; readonly liveness: Liveness }
  | ({ readonly hook: 'session.state'; readonly sessionId: string } & SessionState)
  | { readonly hook: 'session.update'; readonly sessionId: string; readonly update: SessionUpdate }
  | ({ readonly hook: 'turn.completed'; readonly sessionId: string } & CompletedTurn)
  | { readonly hook: 'takeover.changed'; readonly sessionId: string; readonly takeover: Takeover }
  | { readonly hook: 'binding.changed'; readonly sessionId: string; readonly binding: Binding | null }
  | ({ readonly hook: 'inbound.stuck'; readonly sessionId: string } & StuckCommand)
