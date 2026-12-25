// What the `feishu` service's three sending actions send (spec §8.8): a message to a chat or a user, a reply to a
// message, a card in place of a sent one's, as Feishu's messages API takes them; what their answers give back; and
// which bucket of the send queue each goes in (spec §8.2 "分桶照飞书文档的限额"). Read from Feishu's documents of
// sending a message, replying to one and updating a sent card (2026-12-16): a message's content is its JSON as a
// string, a uuid is at most 50 characters, and the answer's data has the message_id, the chat_id and, for a message
// of a topic, the thread_id.

import type { ApiRequest, ApiResponse, JsonObject, Judged } from './api.ts'
import { field, isObject, judgeJson } from './api.ts'
import type { Card, Content, Replied, Sent, Target } from './contract.ts'

/** The messages of a chat or a topic; a message is sent, replied to, patched, and its resources downloaded, under it. */
export const MESSAGES_PATH = '/open-apis/im/v1/messages'

/**
 * How many requests a bucket of messages sends a second, to one recipient or patching one message: the 5 QPS of
 * Feishu's documents (spec §8.2).
 */
export const MESSAGE_RATE = 5

/** The longest uuid Feishu takes (spec §8.2 "发送去重"): 50 characters. */
export const UUID_MAX = 50

/** A Feishu ID or key, as one name in a path: letters, digits, `_` and `-`, as Feishu's are. */
export const SEGMENT = /^[\w-]+$/

/** The headers of a request with a JSON body. */
const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' }

/** A bucket of the send queue, by its name, and how many requests it sends a second. */
export interface BucketOf {
  readonly bucket: string
  readonly rate: number
}

/** The bucket of the messages to a user, by open_id (spec §8.2). */
export function userBucket(openId: string): BucketOf {
  return { bucket: `user:${openId}`, rate: MESSAGE_RATE }
}

/** The bucket of the messages to a chat and the replies in it, by chat_id (spec §8.2). */
export function chatBucket(chatId: string): BucketOf {
  return { bucket: `chat:${chatId}`, rate: MESSAGE_RATE }
}

/** The bucket of the updates of a message's card, by message ID (spec §8.2). */
export function messageBucket(messageId: string): BucketOf {
  return { bucket: `message:${messageId}`, rate: MESSAGE_RATE }
}

/** The bucket of a message to `target`: its user's or its chat's. */
export function targetBucket(target: Target): BucketOf {
  return 'user' in target ? userBucket(target.user) : chatBucket(target.chat)
}

/** `messageId`, refused before any request as a TypeError when it is not one name of a path, where it goes. */
export function messageIdOf(action: string, messageId: string): string {
  if (!SEGMENT.test(messageId)) throw new TypeError(`${action}: not a Feishu message ID: ${messageId}`)
  return messageId
}

/** `uuid`, refused before any request as a TypeError when it is longer than Feishu takes (spec §8.2 "发送去重"). */
export function uuidOf(action: string, uuid: string): string {
  if (uuid.length > UUID_MAX)
    throw new TypeError(`${action}: a uuid longer than ${String(UUID_MAX)} characters: ${uuid}`)
  return uuid
}

/** Sending `content` to `target`, with `uuid` against sending it twice. */
export function sendRequest(target: Target, content: Content, uuid: string): ApiRequest {
  const [type, id] = 'user' in target ? ['open_id', target.user] : ['chat_id', target.chat]
  return jsonRequest('POST', `${MESSAGES_PATH}?receive_id_type=${type}`, { receive_id: id, ...bodyOf(content), uuid })
}

/** Replying `content` to the message `messageId`: in its topic, or starting one, when `inThread`. */
export function replyRequest(messageId: string, content: Content, inThread: boolean, uuid: string): ApiRequest {
  const body = { ...bodyOf(content), reply_in_thread: inThread, uuid }
  return jsonRequest('POST', `${MESSAGES_PATH}/${messageId}/reply`, body)
}

/** Putting `card` in place of the card of the message `messageId`. */
export function patchRequest(messageId: string, card: Card): ApiRequest {
  return jsonRequest('PATCH', `${MESSAGES_PATH}/${messageId}`, { content: JSON.stringify(card) })
}

/** Adding the bot's reaction `emoji` to the message `messageId`. */
export function reactRequest(messageId: string, emoji: string): ApiRequest {
  return jsonRequest('POST', `${MESSAGES_PATH}/${messageId}/reactions`, { reaction_type: { emoji_type: emoji } })
}

/** Taking the bot's reaction `reactionId` off the message `messageId`: an ID that may end in `=`, so it is encoded. */
export function unreactRequest(messageId: string, reactionId: string): ApiRequest {
  const path = `${MESSAGES_PATH}/${messageId}/reactions/${encodeURIComponent(reactionId)}`
  return { method: 'DELETE', path, headers: {}, body: null }
}

/** A request of `method` to `path` whose body is `body` as JSON. */
export function jsonRequest(
  method: ApiRequest['method'],
  path: string,
  body: Readonly<Record<string, unknown>>,
): ApiRequest {
  return { method, path, headers: JSON_TYPE, body: JSON.stringify(body) }
}

/** A message's type and content as Feishu takes them: the content's JSON, as a string. */
function bodyOf(content: Content): { readonly msg_type: string; readonly content: string } {
  if ('text' in content) return { msg_type: 'text', content: JSON.stringify({ text: content.text }) }
  if ('card' in content) return { msg_type: 'interactive', content: JSON.stringify(content.card) }
  return { msg_type: 'file', content: JSON.stringify({ file_key: content.file }) }
}

/** A sent message's answer: its ID and its chat's, a refusal when Feishu gave either not. */
export function judgeSent(response: ApiResponse): Judged<Sent> {
  return read(judgeJson(response), sentOf)
}

/** A reply's answer: its ID, a refusal when Feishu gave none, its chat's, and its topic's when it is in one. */
export function judgeReplied(response: ApiResponse): Judged<Replied> {
  return read(judgeJson(response), repliedOf)
}

/** A reaction's answer: its ID, a refusal when Feishu gave none. */
export function judgeReacted(response: ApiResponse): Judged<string> {
  return read(judgeJson(response), (answer) => field(answer, 'reaction_id'))
}

/** What `judged` says, its answer read as `as` reads it. */
function read<T>(judged: Judged<JsonObject>, as: (answer: JsonObject) => T): Judged<T> {
  return judged.kind === 'answer' ? { kind: 'answer', value: as(judged.value) } : judged
}

function sentOf(answer: JsonObject): Sent {
  return { messageId: field(answer, 'message_id'), chatId: field(answer, 'chat_id') }
}

function repliedOf(answer: JsonObject): Replied {
  const messageId = field(answer, 'message_id')
  return { messageId, chatId: given(answer, 'chat_id'), threadId: given(answer, 'thread_id') }
}

/** The string at `name` of the answer's data; null when Feishu gave none. */
function given(answer: JsonObject, name: string): string | null {
  const data = answer['data']
  const value = isObject(data) ? data[name] : undefined
  return typeof value === 'string' ? value : null
}
