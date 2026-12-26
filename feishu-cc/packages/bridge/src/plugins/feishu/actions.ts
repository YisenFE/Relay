// The actions of the `feishu` service (spec §8.8) the plugin binds to its token. Send, reply and patch go through the
// send queue (queue.ts), each in its bucket (spec §8.2): a message in its recipient's, by open_id or chat_id, and a
// card's update in its message's. Stream makes a CardKit card entity, sends the message that shows it as send or reply
// does, and hands back the handle that writes it, through the card entity's own bucket (stream.ts). Upload, download,
// history and the making of a card entity are direct calls (spec §8.2 "哪些请求进队列"): not "sending", with limits of
// their own, and a download may be large and slow, so none waits in the send queue behind messages; each is a bucket of
// its own, which waits out a rate limit and retries a temporary failure for itself alone (`SendQueue.direct`); a card
// entity has no bucket to wait in before it is made.

import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { AttachmentKind, Json } from '../../host/contract.ts'
import { type ApiRequest, field, isObject, type JsonObject, judgeFile, judgeJson } from './api.ts'
import { Attachments, extensionOf } from './attachments.ts'
import { createRequest, entityCard, streamingCard } from './cardkit.ts'
import {
  type Card,
  type Content,
  DEFAULT_PRIORITY,
  type FeishuService,
  type HistoryPage,
  type HistorySource,
  type InTopic,
  type Patched,
  type PatchOptions,
  type Replied,
  type ReplyOptions,
  type Sent,
  type SendOptions,
  type StreamHandle,
  type StreamOptions,
  type StreamTo,
  type Target,
  type UploadKind,
} from './contract.ts'
import {
  chatBucket,
  judgeReacted,
  judgeReplied,
  judgeSent,
  MESSAGES_PATH,
  messageBucket,
  messageIdOf,
  patchRequest,
  reactRequest,
  replyRequest,
  SEGMENT,
  sendRequest,
  targetBucket,
  unreactRequest,
  userBucket,
  uuidOf,
} from './messages.ts'
import { SendQueue, Single, SUPERSEDED } from './queue.ts'
import { Stream, Streaming } from './stream.ts'

/** Where pictures are uploaded, as pictures to send (image_type message). */
export const IMAGES_PATH = '/open-apis/im/v1/images'

/** Where files are uploaded, as files of no type Feishu previews (file_type stream). */
export const FILES_PATH = '/open-apis/im/v1/files'

/** How many messages a page of `history` asks for: the most Feishu gives (spec §8.6). */
export const PAGE_SIZE = 50

/** What the actions reach Feishu and the attachment cache through, and the record of the cards they stream. */
export interface Reach {
  readonly queue: SendQueue
  readonly attachments: Attachments
  readonly streaming: Streaming
  /** Told of each message put into a topic. */
  readonly replied: (message: Omit<InTopic, 'at'>) => void
}

/** The actions of the `feishu` service for one generation of the plugin. */
export class Actions implements FeishuService {
  private readonly queue: SendQueue
  private readonly attachments: Attachments
  private readonly streaming: Streaming
  private readonly replied: Reach['replied']

  constructor({ queue, attachments, streaming, replied }: Reach) {
    this.queue = queue
    this.attachments = attachments
    this.streaming = streaming
    this.replied = replied
  }

  /**
   * Sends `content` to `target` in its recipient's bucket (spec §8.2, §8.8 `send`), with the caller's uuid or a random
   * one, the same through its retries. A uuid too long is a TypeError, before any request. Once a message to a user
   * came back with its chat's ID, what is queued for that chat goes in the user's bucket too, as the same recipient's.
   */
  async send(target: Target, content: Content, options: SendOptions = {}): Promise<Sent> {
    const { priority = DEFAULT_PRIORITY, uuid = randomUUID() } = options
    const request = sendRequest(target, content, uuidOf('send', uuid))
    const sent = await this.queue.send(new Single(request, judgeSent), { ...targetBucket(target), priority })
    if ('user' in target) this.queue.alias(chatBucket(sent.chatId).bucket, userBucket(target.user).bucket)
    return sent
  }

  /**
   * Replies `content` to the message `messageId` in the bucket of its chat, `chatId` (spec §8.2, §8.8 `reply`): in a
   * topic, or starting one, when `inThread`; one put into a topic is told of (`replied`). The uuid as `send`'s; a message ID that is not one name of a path is a
   * TypeError, before any request.
   */
  async reply(messageId: string, chatId: string, content: Content, options: ReplyOptions = {}): Promise<Replied> {
    const { inThread = false, priority = DEFAULT_PRIORITY, uuid = randomUUID() } = options
    const request = replyRequest(messageIdOf('reply', messageId), content, inThread, uuidOf('reply', uuid))
    const sent = await this.queue.send(new Single(request, judgeReplied), { ...chatBucket(chatId), priority })
    const { threadId } = sent
    if (threadId !== null) this.replied({ messageId: sent.messageId, threadId })
    return sent
  }

  /**
   * Puts `card` in place of the card of `messageId`, in the bucket of that message (spec §8.2, §8.8 `patch`), merged by
   * its merge key, the message's ID unless the caller gives one: a newer frame of the key that comes while this one
   * waits replaces it, and this one resolves as superseded. No uuid: an update is the whole card each time.
   */
  async patch(messageId: string, card: Card, options: PatchOptions = {}): Promise<Patched> {
    const { priority = DEFAULT_PRIORITY, coalesce = messageId } = options
    const frame = new Single(patchRequest(messageIdOf('patch', messageId), card), judgeJson)
    const outcome = await this.queue.send(frame, { ...messageBucket(messageId), priority, coalesce })
    return outcome === SUPERSEDED ? 'superseded' : 'sent'
  }

  /**
   * Makes a card entity of `card` in streaming mode, a direct call, and sends the message that shows it where `to`
   * says, as send or reply sends, in that bucket (spec §8.2, §8.8 `stream`); the card then streams (Streaming). Resolves
   * with the handle that writes the card from then on, its frames at `priority` in the card entity's own bucket. A uuid
   * too long, or a message to reply to whose ID is not one name of a path, is a TypeError, before any request.
   */
  async stream(to: StreamTo, card: Card, options: StreamOptions = {}): Promise<StreamHandle> {
    const { priority = DEFAULT_PRIORITY, uuid = randomUUID() } = options
    const sending = { priority, uuid: uuidOf('stream', uuid) }
    if ('reply' in to) messageIdOf('stream', to.reply)
    const shown = streamingCard(card)
    const cardId = field(await this.queue.direct(createRequest(shown), judgeJson), 'card_id')
    const content = { card: entityCard(cardId) }
    const { messageId } =
      'reply' in to
        ? await this.reply(to.reply, to.chatId, content, { ...sending, inThread: to.inThread === true })
        : await this.send(to, content, sending)
    this.streaming.open(messageId)
    return new Stream({ queue: this.queue, streaming: this.streaming, cardId, messageId, card: shown, priority })
  }

  /**
   * Uploads the file at `path`: a picture as image_type message, a file as file_type stream under its own name.
   * Resolves with the image_key or the file_key; a file that cannot be read rejects as the file system says, before
   * any request.
   */
  async upload(path: string, kind: UploadKind): Promise<string> {
    const file = new Blob([await readFile(path)])
    const form = new FormData()
    if (kind === 'image') {
      form.set('image_type', 'message')
      form.set('image', file)
      return field(await this.queue.direct(posted(IMAGES_PATH, form), judgeJson), 'image_key')
    }
    const name = basename(path)
    form.set('file_type', 'stream')
    form.set('file_name', name)
    form.set('file', file, name)
    return field(await this.queue.direct(posted(FILES_PATH, form), judgeJson), 'file_key')
  }

  /**
   * Downloads the resource `key` of `messageId` after a sweep of the attachment cache (spec §3.3), into
   * `<cacheDir>/attachments/<messageId>/<key><extension>` (attachments.ts, `extensionOf`); resolves with its path.
   * A picture is asked for as `image`, a file, voice message or video as `file`. An ID or a key that is not one name
   * of a path is a TypeError, before any request.
   */
  async download(messageId: string, key: string, kind: AttachmentKind): Promise<string> {
    if (!SEGMENT.test(messageId) || !SEGMENT.test(key))
      throw new TypeError(`download: not a Feishu ID and key: ${messageId}, ${key}`)
    this.attachments.sweep()
    const type = kind === 'image' ? 'image' : 'file'
    const path = `${MESSAGES_PATH}/${messageId}/resources/${key}?type=${type}`
    const response = await this.queue.direct({ method: 'GET', path, headers: {}, body: null }, judgeFile)
    return this.attachments.save(messageId, `${key}${extensionOf(response.headers)}`, response.body)
  }

  /**
   * Adds the reaction `emoji` to `messageId`, queued in that message's bucket at P2: it is a mark, which waits for what
   * is said (spec §4.4 "撤回即取消").
   */
  async react(messageId: string, emoji: string): Promise<string> {
    const request = reactRequest(messageIdOf('react', messageId), emoji)
    return await this.queue.send(new Single(request, judgeReacted), { ...messageBucket(messageId), priority: 'P2' })
  }

  /** Takes the reaction `reactionId` off `messageId`, queued as `react` is. */
  async unreact(messageId: string, reactionId: string): Promise<void> {
    const request = unreactRequest(messageIdOf('unreact', messageId), reactionId)
    await this.queue.send(new Single(request, judgeJson), { ...messageBucket(messageId), priority: 'P2' })
  }

  /**
   * One page of `source` (spec §8.6): the main chat from `since` on, oldest first, filtered by Feishu's start_time
   * (seconds); a topic newest first, as Feishu filters a topic by no time. `cursor` is the page_token of the page
   * before.
   */
  async history(source: HistorySource, cursor?: string): Promise<HistoryPage> {
    const query = new URLSearchParams(container(source))
    query.set('page_size', String(PAGE_SIZE))
    if (cursor !== undefined) query.set('page_token', cursor)
    const path = `${MESSAGES_PATH}?${query.toString()}`
    return pageOf(await this.queue.direct({ method: 'GET', path, headers: {}, body: null }, judgeJson))
  }
}

/** A POST of a multipart form to `path`. */
function posted(path: string, form: FormData): ApiRequest {
  return { method: 'POST', path, headers: {}, body: form }
}

/** The query that names the container of `source` and the order of its messages. */
function container(source: HistorySource): Record<string, string> {
  if ('thread' in source) {
    return { container_id_type: 'thread', container_id: source.thread, sort_type: 'ByCreateTimeDesc' }
  }
  const startTime = String(Math.floor(source.since / 1000))
  return { container_id_type: 'chat', container_id: source.chat, start_time: startTime, sort_type: 'ByCreateTimeAsc' }
}

/** A page of the list API's answer: its items, and its page_token when Feishu says there are more. */
function pageOf(answer: JsonObject): HistoryPage {
  const given = answer['data']
  const data = isObject(given) ? given : {}
  const items = data['items']
  const token = data['page_token']
  return {
    messages: isList(items) ? items : [],
    cursor: data['has_more'] === true && typeof token === 'string' ? token : null,
  }
}

/** Whether a JSON value is a list. */
function isList(value: Json | undefined): value is readonly Json[] {
  return Array.isArray(value)
}
