// The `feishu` plugin's contract (spec §3.1, §8.8): what a plugin that sends to Feishu or hears from it imports. The
// token of the `feishu` service, whose methods come with the actions that implement them (tickets 26 to 28), the plugin
// providing it from ticket 26 on, and the types its actions take and give; FeishuError, which those actions throw; and
// the three hooks the plugin publishes. A
// published hook's id is `<plugin>/<hook>` (spec §5.4 "钩子的 id"): the spec's tables write them `feishu.connection` and
// `feishu.inbound`, for reading.

import { hook, service } from '@excitedjs/dreamux-kernel'
import type { Attachment, AttachmentKind, Json, Withdrawn } from '../../host/contract.ts'

/** What `upload` uploads a local file as: a picture (its key is an image_key) or a file (a file_key). */
export type UploadKind = 'image' | 'file'

/**
 * Where `history` reads (spec §8.6): the main chat, by its chat_id, from `since` (ms since the epoch) on, oldest first;
 * or a topic, by its thread_id, newest first, since Feishu filters a topic by no time.
 */
export type HistorySource = { readonly chat: string; readonly since: number } | { readonly thread: string }

/**
 * One page of `history`: Feishu's message items, each as its list API gives it (normalize.ts, `readListed`, reads one),
 * and the cursor that gets the next page, null on the last one. The cursor is opaque: it goes back to `history` with the
 * same source (spec §8.6).
 */
export interface HistoryPage {
  readonly messages: readonly Json[]
  readonly cursor: string | null
}

/**
 * Where `send` sends (spec §8.8 "目标"): a chat by its chat_id, or a user by open_id, whose one-to-one chat Feishu
 * finds.
 */
export type Target = { readonly chat: string } | { readonly user: string }

/** A JSON 2.0 card as its caller made it (spec §8.3): the service sends it as it is. */
export type Card = Readonly<Record<string, Json>>

/**
 * What a message holds (spec §8.8 "内容"): text; a card; or a file, by the file_key `upload` gave it as a file. A
 * picture to send as such would need a content of its own, added with its first caller.
 */
export type Content = { readonly text: string } | { readonly card: Card } | { readonly file: string }

/**
 * How soon a queued request goes in its bucket (spec §8.2 "严格按优先级发"), first to last: P0 questions and approvals,
 * P1 final answers and notices, P2 progress.
 */
export const PRIORITIES = ['P0', 'P1', 'P2'] as const

export type Priority = (typeof PRIORITIES)[number]

/** The priority of a request that names none. */
export const DEFAULT_PRIORITY: Priority = 'P1'

/**
 * The options of `send` (spec §8.8 "选项"): its priority, and its uuid, Feishu's key against sending a message twice,
 * at most 50 characters; a random one when none is given (spec §8.2 "发送去重").
 */
export interface SendOptions {
  readonly priority?: Priority
  readonly uuid?: string
}

/** The options of `reply`: those of `send`, and whether the reply starts or goes in a topic (reply_in_thread). */
export interface ReplyOptions extends SendOptions {
  readonly inThread?: boolean
}

/**
 * The options of `patch`: its priority, and its merge key (spec §2 "合并键"), the message's ID when none is given. Only
 * `patch` merges: a message sent or a reply is a message of its own, not a newer frame of one (spec §8.8).
 */
export interface PatchOptions {
  readonly priority?: Priority
  readonly coalesce?: string
}

/** A message `send` sent: its ID, and its chat's. */
export interface Sent {
  readonly messageId: string
  readonly chatId: string
}

/**
 * A reply `reply` sent: its ID; its chat's, null when Feishu did not say; and its topic's when it is in one (always with
 * `inThread`), else null.
 */
export interface Replied {
  readonly messageId: string
  readonly chatId: string | null
  readonly threadId: string | null
}

/**
 * What became of a frame `patch` queued (spec §8.2 "合并键"): sent, or superseded by a newer frame of its merge key,
 * which carries the whole card.
 */
export type Patched = 'sent' | 'superseded'

/**
 * Where `stream` sends the message that shows its card (spec §8.8 `stream`): to a target, as `send` sends; or as
 * `reply` replies, to the message `reply` of the chat `chatId`, in its topic or starting one when `inThread`.
 */
export type StreamTo = Target | { readonly reply: string; readonly chatId: string; readonly inThread?: boolean }

/**
 * The options of `stream`, those of `send`: the priority of its message and of its card's writes, which go in a bucket
 * of their own (spec §8.2); and the uuid of its message.
 */
export type StreamOptions = SendOptions

/**
 * A card `stream` streams (spec §8.8 "`stream` 的句柄"): the message that shows it, and its card entity. `write` makes
 * the card show `card`, a whole card each time; `close` ends its streaming, once it has written `card` when one is
 * given. Their promises do not go through the kernel: a failure rejects with the FeishuError itself, `stopped` once
 * the plugin has stopped.
 */
export interface StreamHandle {
  readonly messageId: string
  readonly cardId: string
  /**
   * Writes `card` in the card's bucket, merged by the card: a newer write replaces this one while it waits, and this
   * one then settles as the newer does. Resolves once Feishu took the whole of the frame that carried it.
   */
  write(card: Card): Promise<void>
  /** Writes `card` when given, as `write` does, then ends the card's streaming; resolves once both are done. */
  close(card?: Card): Promise<void>
}

/**
 * The `feishu` service (spec §8.8). An action that fails throws a FeishuError; through the kernel, its caller gets the
 * kernel's error for a provider that threw (HANDLER), the FeishuError its `cause`. Send, reply and patch go through
 * the send queue, by bucket (spec §8.2), and so do a stream's message and its card's writes; upload, download, history
 * and the making of a stream's card entity are direct calls, not queued: each waits out a rate limit and retries a
 * temporary failure for itself alone.
 */
export interface FeishuService {
  /** Sends `content` to `target` (spec §8.8 `send`); resolves with the message's ID and its chat's. */
  send(target: Target, content: Content, options?: SendOptions): Promise<Sent>
  /**
   * Replies `content` to the message `messageId` of the chat `chatId` (spec §8.8 `reply`): `chatId` only says which
   * bucket the reply goes in. Resolves with the reply's ID, its chat's and its topic's.
   */
  reply(messageId: string, chatId: string, content: Content, options?: ReplyOptions): Promise<Replied>
  /** Puts `card` in place of the card of the message `messageId` (spec §8.8 `patch`): sent or superseded. */
  patch(messageId: string, card: Card, options?: PatchOptions): Promise<Patched>
  /**
   * Makes a card entity of `card`, streaming, and sends a message that shows it where `to` says (spec §8.8 `stream`);
   * resolves with the handle that writes it from then on.
   */
  stream(to: StreamTo, card: Card, options?: StreamOptions): Promise<StreamHandle>
  /** Uploads the local file at `path` as `kind`; resolves with the key Feishu gives it. */
  upload(path: string, kind: UploadKind): Promise<string>
  /**
   * Downloads the resource `key` of the message `messageId` (an attachment of kind `kind`) into the attachment cache,
   * `<cacheDir>/attachments/<messageId>/`, and resolves with its path there (spec §3.3, §8.8).
   */
  download(messageId: string, key: string, kind: AttachmentKind): Promise<string>
  /**
   * Adds the bot's reaction `emoji` (Feishu's emoji_type, `OneSecond`) to the message `messageId`; resolves with the
   * reaction's ID, which takes it off again.
   */
  react(messageId: string, emoji: string): Promise<string>
  /** Takes the bot's reaction `reactionId` off the message `messageId`. */
  unreact(messageId: string, reactionId: string): Promise<void>
  /** One page of the messages of `source`; `cursor`, from the page before, gets the one after it (spec §8.6). */
  history(source: HistorySource, cursor?: string): Promise<HistoryPage>
  /**
   * Whether `chatId` is a group, where others read what the bot says; else the person's one-to-one chat (groups.ts).
   * Answered at once, from what the plugin heard.
   */
  isGroup(chatId: string): boolean
}

/** The token of the `feishu` service. Its id is the plugin's name: the one service the plugin provides. */
export const feishu = service<FeishuService>('feishu', {
  send: true,
  reply: true,
  patch: true,
  stream: true,
  upload: true,
  download: true,
  react: true,
  unreact: true,
  history: true,
  isGroup: true,
})

/** How an action of the `feishu` service failed (spec §8.8 "错误"); see FeishuError. */
export const FEISHU_ERROR_KINDS = ['transient', 'permanent', 'streaming', 'too-large', 'stopped'] as const

export type FeishuErrorKind = (typeof FEISHU_ERROR_KINDS)[number]

/**
 * An action of the `feishu` service failed (spec §8.8 "错误"), and `kind` says how:
 * - transient: a temporary failure, and the retries ran out (spec §8.2);
 * - permanent: Feishu refused;
 * - streaming: the card is streaming, and cannot be changed (200810);
 * - too-large: the card is over Feishu's size limit (200860);
 * - stopped: the plugin is stopping, and the queued request was dropped.
 * A rate limit never ends here: the send queue waits it out.
 */
export class FeishuError extends Error {
  override readonly name = 'FeishuError'
  readonly kind: FeishuErrorKind
  /** Feishu's error code, when Feishu answered with one; undefined for a network error, a timeout or a stop. */
  readonly code: number | undefined

  constructor(kind: FeishuErrorKind, message: string, code?: number) {
    super(message)
    this.kind = kind
    this.code = code
  }
}

/** Why the connection to Feishu is down (spec §5.4 `feishu.connection`, §8.1 "连接状态"); see ConnectionChange. */
export const DISCONNECT_REASONS = ['network', 'credentials', 'failed'] as const

export type DisconnectReason = (typeof DISCONNECT_REASONS)[number]

/**
 * A change of the connection to Feishu (spec §5.4, §8.1 "连接状态"), the plugin's as a whole, told each time it changes:
 * up, with when; or down, with when and why. `at` is in ms since the epoch, on the plugin's clock. Why it is down:
 * - network: the SDK is reconnecting by itself;
 * - credentials: Feishu refused the credentials (spec §16.3);
 * - failed: the SDK gave up with a fatal error, and the connection is rebuilt a minute later.
 * The plugin tells nothing when it stops: by then the kernel refuses its calls (spec §8.1 "连接状态").
 */
export type ConnectionChange =
  | { readonly state: 'connected'; readonly at: number }
  | { readonly state: 'disconnected'; readonly at: number; readonly reason: DisconnectReason }

/**
 * A message of a group chat, normalized as a one-to-one message is for the core's entry (spec §5.4 `feishu.inbound`,
 * §8.5 "归一化"): its IDs, who sent it, when, its text as plain text, and what it carries; the moment its connection came
 * up, with which a plugin may hand it to the entry itself; and which bots it mentions. One-to-one messages never come
 * this way (they go to the core's entry), nor a bot's or a system message; nothing it carries is downloaded.
 */
export interface GroupMessage {
  readonly messageId: string
  /** The sender's open_id. */
  readonly sender: string
  readonly chatId: string
  /** The topic it was sent in; null for a message of no topic. */
  readonly threadId: string | null
  /** Feishu's create_time, in ms. */
  readonly createTime: number
  /** Its text as plain text (spec §8.5 "文本"); empty for a message with none, such as a picture alone. */
  readonly text: string
  /** The pictures, files, voice messages and videos it carries, in its order (spec §8.5 "附件"); empty for none. */
  readonly attachments: readonly Attachment[]
  /** When the SDK instance it came over came up, in ms, as a one-to-one message's. */
  readonly connectedAt: number
  /**
   * The names of the bots it mentions, each written `@<name>` in its text. Without `im:message.group_msg` Feishu sends
   * only messages that mention this one.
   */
  readonly bots: readonly string[]
}

/**
 * A person recalled a message (spec §4.4 "撤回即取消"), and what the core did about it: the event names the message and
 * nothing of its topic. `already-sent` is the one the person is told of; a message withdrawn shows in `inbound.state`.
 */
export interface Recall {
  readonly messageId: string
  readonly outcome: Withdrawn['outcome']
}

/** The connection to Feishu changed (spec §5.4): an observation hook on root, the plugin's own. */
export const feishuConnection = hook.parallel<[change: ConnectionChange]>('feishu/connection')

/** A group message came (spec §5.4): an observation hook on root, the plugin's own. */
export const feishuInbound = hook.parallel<[message: GroupMessage]>('feishu/inbound')

/** A message was recalled, and the core was told (spec §5.4): an observation hook on root, the plugin's own. */
export const feishuRecalled = hook.parallel<[recall: Recall]>('feishu/recalled')
