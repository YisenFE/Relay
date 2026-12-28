// The `feishu` plugin's reading of the messages Feishu sends (spec §8.5 "归一化", "文本", "附件"): an event of
// im.message.receive_v1, as the SDK hands it over (its header and event merged, docs/research/feishu-node-sdk.md §5),
// read into whether a person sent it, in which kind of chat, and the message as the core's entry and the subscribers of
// feishu.inbound take it. A text message's text is taken as it came but for its mentions' placeholders; a post is
// written out as plain text by the rules of spec §8.5, which ticket 29's samples settled
// (test/fixtures/feishu-messages/, docs/research/feishu-rich-text-samples.md), whether it comes as the samples did or
// keyed by language, as the send API writes one. A picture, file, voice message or video goes in the attachment list by
// its key, and nothing is downloaded here. An event that cannot be read as a message is a TypeError naming what is
// wrong, never quoting what the message says: the SDK logs what a handler throws (spec §18).

import type { Attachment, AttachmentKind, Message } from '../../host/contract.ts'
import { isObject } from './api.ts'
import type { FeishuEvent } from './plugin.ts'

/** The event of a message sent to the bot: one-to-one, or in a group that it hears (spec §8.0). */
export const MESSAGE_EVENT = 'im.message.receive_v1'

/** A message as the plugin hands it on: the core's `Message` but for the moment its connection came up. */
export type Normalized = Omit<Message, 'connectedAt'>

/**
 * A message a person sent, read (spec §8.5 "交给谁"): whether it came in a one-to-one chat (chat_type p2p), its main
 * chat or a topic of it, which goes to the core's entry; otherwise in a group, which goes to feishu.inbound.
 */
export interface Received {
  readonly p2p: boolean
  readonly message: Normalized
  /** The names of the bots it mentions, in its order. */
  readonly bots: readonly string[]
}

/** What a message says and carries. */
interface Body {
  readonly text: string
  readonly attachments: readonly Attachment[]
}

/** An object of the event, or of a message's content, as it came: unchecked. */
type Fields = Readonly<Record<string, unknown>>

/** Mentions' placeholders in a text message's text: `@_user_` and a number, matched whole (`@_user_10`). */
const PLACEHOLDER = /@_user_\d+/g

/** A create_time as Feishu gives it: ms since the epoch, in digits. */
const MS = /^\d+$/

/** The languages a post keyed by language is read in, in this order, before any other it has (spec §8.5 "文本"). */
const LANGUAGES = ['zh_cn', 'en_us']

/**
 * `event`, read as a message (spec §8.5): undefined for a system message, whatever its sender, and for a bot's message
 * (its sender is no user: the event carries only users' messages, by Feishu's documents, and the bot's own never came in
 * ticket 29's samples), which go nowhere. Throws a TypeError for an event that is no readable message.
 */
export function readMessage(event: FeishuEvent): Received | undefined {
  const message = objectAt(event, 'message', '')
  if (message['message_type'] === 'system') return undefined
  const sender = objectAt(event, 'sender', '')
  if (sender['sender_type'] !== 'user') return undefined
  const { text, attachments } = bodyOf(stringAt(message, 'message_type', 'message.'), contentOf(message), message)
  return {
    p2p: stringAt(message, 'chat_type', 'message.') === 'p2p',
    message: {
      messageId: stringAt(message, 'message_id', 'message.'),
      sender: stringAt(objectAt(sender, 'sender_id', 'sender.'), 'open_id', 'sender.sender_id.'),
      chatId: stringAt(message, 'chat_id', 'message.'),
      threadId: stringOr(message['thread_id'], null),
      createTime: createTimeOf(message),
      text,
      attachments,
    },
    bots: botsOf(message),
  }
}

/** The names of the bots `message` mentions, as its mentions give them. */
function botsOf(message: Fields): string[] {
  const bots = listOf(message['mentions'])
    .map(objectOf)
    .filter((mention) => mention['mentioned_type'] === 'bot')
  return bots.flatMap(({ name }) => (typeof name === 'string' ? [name] : []))
}

/**
 * `item`, a message as Feishu's list API gives it (spec §8.6), read as the event of the same message is: undefined for
 * one recalled, and for what `readMessage` reads none of. An item says some things elsewhere than an event does: its
 * type is `msg_type`, its content is in `body`, and its sender's open_id is `sender.id`. Throws as `readMessage` does.
 */
export function readListed(item: unknown): Normalized | undefined {
  const message = objectOf(item)
  if (message['deleted'] === true) return undefined
  const sender = objectOf(message['sender'])
  return readMessage({
    sender: { sender_type: sender['sender_type'], sender_id: { open_id: sender['id'] } },
    message: {
      ...message,
      message_type: message['msg_type'],
      chat_type: 'p2p',
      content: objectOf(message['body'])['content'],
    },
  })?.message
}

/**
 * The text and attachments of a message of `type` whose content is `content` (spec §8.5): a text message's text, a
 * post written out, the one attachment of a picture, a file, a voice message or a video (Feishu's `media`, spec §4.3
 * "实现时定的"); a message of any other type, a sticker or a shared chat, says nothing the core can take.
 */
function bodyOf(type: string, content: Fields, message: Fields): Body {
  switch (type) {
    case 'text':
      return { text: mentioned(stringOr(content['text'], ''), message), attachments: [] }
    case 'post':
      return posted(content)
    case 'image':
      return carrying('image', content, 'image_key')
    case 'file':
      return carrying('file', content, 'file_key')
    case 'audio':
      return carrying('audio', content, 'file_key')
    case 'media':
      return carrying('video', content, 'file_key')
    default:
      return { text: '', attachments: [] }
  }
}

/**
 * A text message's text with each placeholder of a mention (`@_user_1`) written `@<name>`, the name of the item of
 * `message.mentions` whose key is that placeholder; one no item names stays as it is (spec §8.5 "普通文本").
 */
function mentioned(text: string, message: Fields): string {
  const names = new Map<unknown, unknown>(listOf(message['mentions']).map((item) => nameOf(objectOf(item))))
  return text.replace(PLACEHOLDER, (key) => {
    const name = names.get(key)
    return typeof name === 'string' ? `@${name}` : key
  })
}

/** A mention as a key and its name. */
function nameOf(mention: Fields): [unknown, unknown] {
  return [mention['key'], mention['name']]
}

/** A message of nothing but the attachment of `kind` its content names by `key`, with its file name when it has one. */
function carrying(kind: AttachmentKind, content: Fields, key: string): Body {
  const name = stringOr(content['file_name'], null)
  return { text: '', attachments: [{ kind, key: stringAt(content, key, 'message.content.'), name }] }
}

/**
 * A post written out as plain text (spec §8.5 "富文本"): its title, when it has one, on the first line; each paragraph a
 * line, its elements one after another; the whole trimmed. Its pictures and videos are its attachments, in order.
 */
function posted(content: Fields): Body {
  const post = postOf(content)
  const paragraphs = listOf(post['content']).map((paragraph) => listOf(paragraph).map(objectOf))
  const lines = paragraphs.map((elements) => elements.map(written).join(''))
  const title = stringOr(post['title'], '')
  const text = (title === '' ? lines : [title, ...lines]).join('\n').trim()
  return { text, attachments: paragraphs.flat().flatMap(attachedBy) }
}

/**
 * The title and paragraphs of the post `content` holds (spec §8.5 "文本"): `content` itself when it has a list of
 * paragraphs of its own, as the event gave every post of ticket 29's samples; otherwise, as the send API writes a post
 * (`{ zh_cn: { title, content } }`), the first of its languages whose layer has such a list, zh_cn first, then en_us,
 * then the others in their order; and with neither, `content` as it is, which has no paragraphs.
 */
function postOf(content: Fields): Fields {
  if (Array.isArray(content['content'])) return content
  for (const language of [...LANGUAGES, ...Object.keys(content)]) {
    const layer = content[language]
    if (isObject(layer) && Array.isArray(layer['content'])) return layer
  }
  return content
}

/**
 * An element of a post as plain text (spec §8.5 "富文本"): a link as "text (URL)", the URL alone when the text is the
 * URL; a mention as "@name"; an emoji as its type in brackets; a code block in a fence with its language as Feishu gives
 * it; a divider as `---`; anything else as its text, none for a picture or a video.
 */
function written(element: Fields): string {
  const text = stringOr(element['text'], '')
  switch (element['tag']) {
    case 'a':
      return linked(text, stringOr(element['href'], ''))
    case 'at':
      return `@${stringOr(element['user_name'], '')}`
    case 'emotion':
      return `[${stringOr(element['emoji_type'], '')}]`
    case 'code_block':
      return fenced(stringOr(element['language'], ''), text)
    case 'hr':
      return '---'
    default:
      return text
  }
}

/** A link as plain text: "text (URL)", or the URL alone when the text is the URL. */
function linked(text: string, href: string): string {
  return text === href ? href : `${text} (${href})`
}

/** A code block in a ``` fence with its language, the closing fence on a line of its own. */
function fenced(language: string, code: string): string {
  return `\`\`\`${language}\n${code}${code.endsWith('\n') ? '' : '\n'}\`\`\``
}

/** The attachment an element of a post is: a picture by its image_key, a video by its file_key; none for the rest. */
function attachedBy(element: Fields): Attachment[] {
  if (element['tag'] === 'img') return [{ kind: 'image', key: stringAt(element, 'image_key', 'img.'), name: null }]
  if (element['tag'] === 'media') return [{ kind: 'video', key: stringAt(element, 'file_key', 'media.'), name: null }]
  return []
}

/** A message's content, the JSON object `message.content` holds as a string. */
function contentOf(message: Fields): Fields {
  const value = parsedJson(stringAt(message, 'content', 'message.'))
  if (isObject(value)) return value
  throw unreadable('message.content is not a JSON object')
}

/** What `text` holds as JSON; undefined for what is not JSON, whose error would quote it. */
function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** A message's create_time, in ms. */
function createTimeOf(message: Fields): number {
  const value = stringAt(message, 'create_time', 'message.')
  if (MS.test(value)) return Number(value)
  throw unreadable('message.create_time is not a number of ms')
}

/** The object `fields[name]`, named `<where><name>` when it is none. */
function objectAt(fields: Fields, name: string, where: string): Fields {
  const value = fields[name]
  if (isObject(value)) return value
  throw unreadable(`${where}${name} is not an object`)
}

/** The string `fields[name]`, named `<where><name>` when it is none. */
function stringAt(fields: Fields, name: string, where: string): string {
  const value = fields[name]
  if (typeof value === 'string') return value
  throw unreadable(`${where}${name} is not a string`)
}

/** `value` when it is a string, `otherwise` when it is not. */
function stringOr<T>(value: unknown, otherwise: T): string | T {
  return typeof value === 'string' ? value : otherwise
}

/** `value` when it is a list, an empty one when it is not. */
function listOf(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

/** `value` when it is an object, an empty one when it is not. */
function objectOf(value: unknown): Fields {
  return isObject(value) ? value : {}
}

/** An event that is no readable message, saying what is wrong with it. */
function unreadable(what: string): TypeError {
  return new TypeError(`${MESSAGE_EVENT}: ${what}`)
}
