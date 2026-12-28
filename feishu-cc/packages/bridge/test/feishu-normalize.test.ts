// The `feishu` plugin's reading of a message (brief seam 1; spec §8.5 "归一化", "文本", "附件"), readMessage called
// directly. Ticket 29's samples (test/fixtures/feishu-messages/) are the acceptance: each payload, flattened as the SDK
// hands it to a handler (its header and event merged, docs/research/feishu-node-sdk.md §5), reads as its `expected`
// message. The rules no sample shows are written by hand: placeholders of two digits and those no mention names, a
// code block that does not end in a newline, a post with whitespace around it, a post keyed by language, videos and
// voice messages, messages of other types, elements and paragraphs of other shapes; who is no person; a group's
// message; and events that cannot be read, whose errors name what is wrong and never quote the message.

import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import { MESSAGE_EVENT, type Received, readMessage } from '../src/plugins/feishu/normalize.ts'

const SAMPLES = new URL('fixtures/feishu-messages/', import.meta.url)

/** A sample of ticket 29 as its fixture holds it. */
interface Sample {
  readonly expected: unknown
  readonly payload: { readonly schema: string; readonly header: object; readonly event: object }
}

function sample(file: string): Sample {
  return JSON.parse(readFileSync(new URL(file, SAMPLES), 'utf8')) as Sample
}

/** The fixtures, by file name: 17 samples, 01 to 18 but 11 (research §2: sample 11 is sample 10 again). */
const FILES = readdirSync(SAMPLES).filter((file) => file.endsWith('.json'))

/** The sender of the hand-written messages: the user, as the samples have them. */
const USER = {
  is_agent: false,
  sender_id: { open_id: 'ou_fake_user', union_id: 'on_fake_user', user_id: null },
  sender_type: 'user',
  tenant_key: 'fake_tenant_key',
}

/** A message of `type` in the main chat whose content is `content`, as a fixture's `event.message` is. */
function message(type: string, content: unknown, more: object = {}): Record<string, unknown> {
  return {
    chat_id: 'oc_fake_p2p_chat',
    chat_type: 'p2p',
    content: JSON.stringify(content),
    create_time: '1797439726767',
    message_id: 'om_fake_hand',
    message_type: type,
    ...more,
  }
}

/** The event of `fields` as the SDK hands it over: a 2.0 event's header and event merged. */
function event(fields: Record<string, unknown>, sender: object = USER): Record<string, unknown> {
  return { schema: '2.0', event_id: 'fake_event_hand', event_type: MESSAGE_EVENT, message: fields, sender }
}

/** What `fields` reads as, a person's message. */
function read(fields: Record<string, unknown>): Received {
  const received = readMessage(event(fields))
  assert.ok(received, "a person's message")
  return received
}

/** The text of a post whose content is `content`. */
function postText(content: unknown): string {
  return read(message('post', content)).message.text
}

/** The error reading `value` throws. */
function thrown(value: Record<string, unknown>): TypeError {
  try {
    readMessage(value)
  } catch (error) {
    assert.ok(error instanceof TypeError, String(error))
    return error
  }
  assert.fail('read as a message')
}

test('the fixtures are the 17 samples of ticket 29', () => {
  assert.equal(FILES.length, 17)
})

for (const file of FILES) {
  test(`ticket 29's sample ${file}: its payload, merged as the SDK hands it over, reads as its expected message, one of a one-to-one chat`, () => {
    const { expected, payload } = sample(file)
    const merged = { schema: payload.schema, ...payload.header, ...payload.event }
    const bots = JSON.stringify(expected).includes('@fake-bot') ? ['fake-bot'] : []
    assert.deepEqual(readMessage(merged), { p2p: true, message: expected, bots })
  })
}

test("a text message's placeholders are replaced whole, by the mention whose key each is: @_user_10 is not @_user_1 and a 0; one no mention names stays as it came, @_all among them, and so does one whose mention has no name", () => {
  const mentions = [{ key: '@_user_1', name: '甲' }, null, { key: '@_user_3' }]
  const text = '@_user_1 和 @_user_10、@_user_3、@_all，再 @_user_1'
  assert.equal(read(message('text', { text }, { mentions })).message.text, '@甲 和 @_user_10、@_user_3、@_all，再 @甲')
  const both = [...mentions, { key: '@_user_10', name: '乙' }]
  assert.equal(read(message('text', { text }, { mentions: both })).message.text, '@甲 和 @乙、@_user_3、@_all，再 @甲')
  assert.equal(read(message('text', { text: '没有提到人 @_user_1' })).message.text, '没有提到人 @_user_1')
})

test('a code block whose code does not end in a newline gets one before its closing fence, with its language or with none', () => {
  const code = (language: string | undefined) => [[{ tag: 'code_block', language, text: 'print(1)' }]]
  assert.equal(postText({ title: '', content: code('PYTHON') }), '```PYTHON\nprint(1)\n```')
  assert.equal(postText({ title: '', content: code(undefined) }), '```\nprint(1)\n```')
})

test('a post is trimmed of the whitespace it starts and ends with, its title too; whitespace within stays', () => {
  const content = [
    [{ tag: 'text', text: '  前面有空格  ', style: [] }],
    [{ tag: 'text', text: '后面有换行 \n', style: [] }],
  ]
  assert.equal(postText({ title: '', content }), '前面有空格  \n后面有换行')
  assert.equal(postText({ title: '  标题', content: [[{ tag: 'text', text: '正文  ' }]] }), '标题\n正文')
})

test('a video in a post is an attachment of kind video by its file_key; so is a video message, with its file name; a voice message is one of kind audio, with none', () => {
  const post = read(
    message('post', {
      title: '',
      content: [
        [{ tag: 'text', text: '看这段视频' }],
        [{ tag: 'media', file_key: 'file_fake_clip', image_key: 'img_fake_cover' }],
      ],
    }),
  )
  assert.deepEqual(
    [post.message.text, post.message.attachments],
    ['看这段视频', [{ kind: 'video', key: 'file_fake_clip', name: null }]],
  )
  const video = { file_key: 'file_fake_video', image_key: 'img_fake_cover', file_name: 'clip.mp4', duration: 2000 }
  assert.deepEqual(read(message('media', video)).message, {
    messageId: 'om_fake_hand',
    sender: 'ou_fake_user',
    chatId: 'oc_fake_p2p_chat',
    threadId: null,
    createTime: 1797439726767,
    text: '',
    attachments: [{ kind: 'video', key: 'file_fake_video', name: 'clip.mp4' }],
  })
  const voice = read(message('audio', { file_key: 'file_fake_voice', duration: 3000 })).message
  assert.deepEqual([voice.text, voice.attachments], ['', [{ kind: 'audio', key: 'file_fake_voice', name: null }]])
})

test('a message of another type, a sticker or a shared chat, says nothing the core can take: no text, no attachment', () => {
  for (const [type, content] of [
    ['sticker', { file_key: 'file_fake_sticker' }],
    ['share_chat', { chat_id: 'oc_fake_shared' }],
  ] as const) {
    const { text, attachments } = read(message(type, content)).message
    assert.deepEqual([text, attachments], ['', []], type)
  }
})

test('a post keyed by language, as the send API writes one, is read in that layer by the same rules: zh_cn alone, or en_us alone, its title, paragraphs and pictures', () => {
  assert.equal(postText({ zh_cn: { title: '标题', content: [[{ tag: 'text', text: '中文正文' }]] } }), '标题\n中文正文')
  const link = { tag: 'a', text: 'docs', href: 'https://example.com/docs' }
  const english = { en_us: { title: 'Title', content: [[link], [{ tag: 'img', image_key: 'img_fake_en' }]] } }
  const { text, attachments } = read(message('post', english)).message
  assert.deepEqual(
    [text, attachments],
    ['Title\ndocs (https://example.com/docs)', [{ kind: 'image', key: 'img_fake_en', name: null }]],
  )
})

test('a post in both zh_cn and en_us is read in zh_cn, whichever comes first; a language whose layer has no list of paragraphs is passed over, for the first in order that has one', () => {
  const both = {
    en_us: { title: '', content: [[{ tag: 'text', text: 'English' }]] },
    zh_cn: { title: '', content: [[{ tag: 'text', text: '中文' }]] },
  }
  assert.equal(postText(both), '中文')
  const others = {
    zh_cn: { title: '没有段落' },
    ja_jp: { title: '', content: [[{ tag: 'text', text: '日本語' }]] },
    ko_kr: { title: '', content: [[{ tag: 'text', text: '한국어' }]] },
  }
  assert.equal(postText(others), '日本語')
})

test('a post with a list of paragraphs of its own is read as it is, a language beside it left alone; one with neither is read as before, its own title alone', () => {
  const layer = { title: '', content: [[{ tag: 'text', text: '语言层' }]] }
  assert.equal(postText({ title: '', content: [[{ tag: 'text', text: '顶层' }]], zh_cn: layer }), '顶层')
  assert.equal(postText({ title: '只有标题', zh_cn: { title: '语言层的标题' }, en_us: 'no layer' }), '只有标题')
})

test("a post's element of another tag gives its text if it has one, nothing if not, and one that is no object nothing; a paragraph that is no list is an empty line, as an empty paragraph is; a post of no paragraphs has no text", () => {
  const content = [
    [{ tag: 'text', text: '前' }],
    'not a paragraph',
    [null, { tag: 'md', text: '**粗体**' }, { tag: 'unknown' }, 7],
    [],
    [{ tag: 'text', text: '后' }],
  ]
  assert.equal(postText({ title: '', content }), '前\n\n**粗体**\n\n后')
  assert.equal(postText({}), '')
})

test("a bot's message, its sender no user, and a system message, whatever its sender or none, are no person's: read as none", () => {
  assert.equal(readMessage(event(message('text', { text: 'from a bot' }), { ...USER, sender_type: 'app' })), undefined)
  assert.equal(readMessage(event(message('system', { template: 'divider' }))), undefined)
  assert.equal(readMessage({ schema: '2.0', message: message('system', { template: 'divider' }) }), undefined)
})

test("a group's message is read as one, not of a one-to-one chat, its topic kept; so is a message of any chat type but p2p", () => {
  const group = read(
    message('text', { text: '群里说的话' }, { chat_type: 'group', chat_id: 'oc_fake_group', thread_id: 'omt_g' }),
  )
  assert.deepEqual([group.p2p, group.message.chatId, group.message.threadId], [false, 'oc_fake_group', 'omt_g'])
  assert.equal(read(message('text', { text: '话题群' }, { chat_type: 'topic_group' })).p2p, false)
})

test('an event that is no readable message is a TypeError naming what is wrong, never what the message says', () => {
  const secret = '只有用户知道的话'
  const ok = message('text', { text: secret })
  const cases: [Record<string, unknown>, string][] = [
    [{ schema: '2.0', sender: USER }, 'message is not an object'],
    [{ schema: '2.0', message: ok }, 'sender is not an object'],
    [event({ ...ok, message_id: 7 }), 'message.message_id is not a string'],
    [event({ ...ok, chat_type: undefined }), 'message.chat_type is not a string'],
    [event({ ...ok, create_time: '17974397x' }), 'message.create_time is not a number of ms'],
    [event({ ...ok, content: `{"text":"${secret}` }), 'message.content is not a JSON object'],
    [event({ ...ok, content: JSON.stringify(secret) }), 'message.content is not a JSON object'],
    [event(ok, { ...USER, sender_id: null }), 'sender.sender_id is not an object'],
    [event(message('image', { file_key: 'img' })), 'message.content.image_key is not a string'],
    [event(message('post', { content: [[{ tag: 'img' }]] })), 'img.image_key is not a string'],
    [event(message('post', { content: [[{ tag: 'media' }]] })), 'media.file_key is not a string'],
  ]
  for (const [value, what] of cases) {
    const error = thrown(value)
    assert.equal(error.message, `${MESSAGE_EVENT}: ${what}`)
    assert.ok(!error.message.includes(secret))
  }
})
