// The contract of the `feishu` service (spec §8.8, §8.9 "测试", M5 ticket 32): what a plugin sees of the service and of
// the plugin's two hooks, written once and run twice, against each `feishu` a test can put in its plugin roots: the
// fake `feishu` service of the test helpers (fake-feishu-service.ts), by its fixture (test/fixtures/fake-feishu-plugins/),
// and the real plugin on its real shells at the local fake Feishu (test/fixtures/feishu-real-plugins/;
// fake-feishu-ws.ts, fake-feishu-http.ts). Each run is a Side: how the bridge starts with that `feishu`, how Feishu is
// made to refuse a request or hold one, and how a message, a click or a change of the connection comes from Feishu.
// What reached Feishu is read the same way for both, on Feishu's side as the two fakes keep it (fake-feishu-side.ts).
// The plugins around `feishu` are the same fixtures for both, not a line changed: the user of the service
// (feishu-user-plugins), the watcher of feishu.connection (feishu-link-plugins), the receiver of feishu.inbound
// (feishu-receive-plugins), the buttons (feishu-click-plugins), and the claimer, through which the test reads the
// core's rows (pair-plugins). What depends on time, the retries and the rate limits, is the plugin's own tests' (tickets
// 26, 27). Then what the fake does beyond the contract (its controls), what the local fake Feishu holds CardKit's
// requests to, and the likeness of the fake's fixture to the real plugin.

import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { Entry, Json } from '../src/host/contract.ts'
import { PAGE_SIZE } from '../src/plugins/feishu/actions.ts'
import { type ApiRequest, isObject, type JsonObject, TOKEN_PATH } from '../src/plugins/feishu/api.ts'
import { callRequest, createRequest, streamingCard } from '../src/plugins/feishu/cardkit.ts'
import {
  type Card,
  FEISHU_ERROR_KINDS,
  FeishuError,
  type FeishuErrorKind,
  type FeishuService,
} from '../src/plugins/feishu/contract.ts'
import { plugin as realPlugin } from '../src/plugins/feishu/index.ts'
import { jsonRequest } from '../src/plugins/feishu/messages.ts'
import { fetchApi } from '../src/plugins/feishu/open-api.ts'
import type { CardResponse } from '../src/plugins/feishu/plugin.ts'
import { PAIRED_REPLY } from '../src/plugins/feishu/receive.ts'
import { type Click, FAKE_FEISHU_ROOT, fakeService, type MessageFields } from './fake-feishu-service.ts'
import type { FeishuSide } from './fake-feishu-side.ts'
import { fakeFeishu } from './fake-feishu-ws.ts'
import { clickFrame, type Incoming, messageFrame } from './feishu-frames.ts'
import { LINK_ROOT, settle, type World } from './feishu-link.ts'
import { SECRET, world } from './feishu-world.ts'
import { BUTTON, buttons } from './fixtures/buttons.ts'
import { plugin as fakePlugin } from './fixtures/fake-feishu-plugins/feishu/index.ts'
import { receiving } from './fixtures/feishu-receive.ts'
import { user } from './fixtures/feishu-user.ts'
import { watch } from './fixtures/feishu-watch.ts'
import { keychain } from './fixtures/keychain.ts'
import { realFeishu } from './fixtures/real-feishu.ts'
import { APP_ID, FakeClock, scratch, until } from './helpers.ts'
import { inbound, PAIR_ROOT } from './pair-world.ts'

/** The root of the real plugin on its real shells, at the local fake Feishu the test started. */
const REAL_ROOT = fileURLToPath(new URL('fixtures/feishu-real-plugins/', import.meta.url))

/** The roots of the plugins around `feishu`, the same for both runs. */
const AROUND = [
  fileURLToPath(new URL('fixtures/feishu-user-plugins/', import.meta.url)),
  LINK_ROOT,
  fileURLToPath(new URL('fixtures/feishu-receive-plugins/', import.meta.url)),
  fileURLToPath(new URL('fixtures/feishu-click-plugins/', import.meta.url)),
  PAIR_ROOT,
]

/** The person on the allowlist, and one who is not. */
const USER = 'ou_contract_user'
const STRANGER = 'ou_contract_stranger'

/** A group chat. */
const GROUP = 'oc_contract_group'

/** A bridge started with one `feishu`, and what the test does through its side. */
interface Run {
  readonly w: World
  /** The service, as the user fixture reaches it through the kernel. */
  readonly feishu: FeishuService
  /** Feishu's side: what reached Feishu, and what it serves. */
  readonly side: FeishuSide
  /** Feishu refuses the next request of `action` with `code` and `msg`. */
  refuse(action: 'send' | 'patch', code: number, msg: string): void
  /** Holds the next request of `patch` until the function this returns is called. */
  holdPatch(): () => void
  /** A person's message of a one-to-one chat: 'answered' once Feishu may be answered, else 'failed'. */
  message(incoming: Incoming): Promise<string>
  /** A group's message; settles once the receiver heard it. */
  group(incoming: Incoming): Promise<void>
  /** A click on a card button; resolves with the answer Feishu gets. */
  click(click: Click): Promise<CardResponse | undefined>
  /** The connection drops for the network, and comes up again; settles once the watcher heard both. */
  drop(): Promise<void>
}

/** One of the two `feishu` the contract runs against. */
interface Side {
  readonly name: string
  /** A bridge started with it, the fixtures around it and USER on the allowlist, connected 5 s ago on its clock. */
  start(t: TestContext): Promise<Run>
}

/** The fake `feishu` service, by its fixture: the test sets what Feishu does, directly. */
const FAKE: Side = {
  name: 'the fake feishu service',
  async start(t) {
    const w = world(t, { allowlist: [USER] }, [FAKE_FEISHU_ROOT, ...AROUND])
    receiving.reset()
    await w.start()
    await fakeService.connection({ state: 'connected', at: w.clock.now() })
    await w.walk(5000)
    assert.ok(user.feishu)
    return {
      w,
      feishu: user.feishu,
      side: fakeService.side,
      refuse: (action, code, msg) => {
        fakeService.refuse(action, code, msg)
      },
      holdPatch: () => fakeService.hold('patch'),
      message: (incoming) =>
        fakeService.message(fieldsOf(incoming)).then(
          () => 'answered',
          () => 'failed',
        ),
      group: (incoming) => fakeService.group(fieldsOf(incoming)),
      click: (click) => fakeService.click(click),
      drop: async () => {
        await fakeService.connection({ state: 'disconnected', at: w.clock.now(), reason: 'network' })
        await fakeService.connection({ state: 'connected', at: w.clock.now() })
      },
    }
  },
}

/** The real plugin on its real shells: the local fake Feishu does what Feishu does, over HTTP and the long connection. */
const REAL: Side = {
  name: 'the real plugin at the local fake Feishu',
  async start(t) {
    const { domain, http, ws } = await fakeFeishu(t)
    realFeishu.domain = domain
    const w = world(t, { allowlist: [USER] }, [REAL_ROOT, ...AROUND])
    receiving.reset()
    keychain.put(APP_ID, SECRET)
    await w.start()
    await until(() => watch.heard.length === 1)
    await w.walk(5000)
    assert.ok(user.feishu)
    let clicks = 0
    return {
      w,
      feishu: user.feishu,
      side: http.side,
      refuse: (action, code, msg) => {
        http.next(action, { status: 400, json: { code, msg } })
      },
      holdPatch: () => {
        const gate = Promise.withResolvers<undefined>()
        http.next('patch', { until: gate.promise })
        return () => {
          gate.resolve(undefined)
        }
      },
      message: async (incoming) => {
        http.side.place(incoming.id, incoming.chatId, incoming.threadId)
        const { code } = await ws.push(messageFrame(incoming, 'p2p')).answer
        return code === 200 ? 'answered' : 'failed'
      },
      group: async (incoming) => {
        http.side.place(incoming.id, incoming.chatId, incoming.threadId)
        assert.deepEqual(await ws.push(messageFrame(incoming, 'group')).answer, { code: 200 })
        await until(() => receiving.heard.some((message) => message.messageId === incoming.id))
      },
      click: async (click) => {
        clicks += 1
        const { code, data } = await ws.push(clickFrame(click, clicks)).answer
        assert.equal(code, 200)
        return data as CardResponse | undefined
      },
      drop: async () => {
        const heard = watch.heard.length
        ws.drop()
        await until(() => watch.heard.length === heard + 2)
      },
    }
  },
}

/** `incoming` as the fake service takes a message to simulate. */
function fieldsOf({ id, sender, chatId, threadId, text, at }: Incoming): MessageFields {
  return { messageId: id, sender, chatId, threadId, text, createTime: at }
}

/** A JSON 2.0 card with a title, and the answer so far in a markdown element a stream writes as text alone. */
function card(answer: string, title = '进行中'): Card {
  return {
    schema: '2.0',
    header: { title: { tag: 'plain_text', content: title } },
    body: { elements: [{ tag: 'markdown', element_id: 'answer', content: answer }] },
  }
}

/** A card over Feishu's 30 KB: 11,000 characters of three bytes each. */
const BIG = card('长'.repeat(11_000))

/** What `action` rejected with through the kernel: what the provider threw, the cause of the kernel's HANDLER. */
async function causeOf(action: Promise<unknown>): Promise<unknown> {
  try {
    await action
  } catch (error) {
    assert.ok(error instanceof Error && 'code' in error && 'plugin' in error, String(error))
    assert.deepEqual([error.code, error.plugin], ['HANDLER', 'feishu'])
    return error.cause
  }
  return assert.fail('it did not reject')
}

/** The kind, code and message of the FeishuError `error` is. */
function failure(error: unknown): [FeishuErrorKind, number | undefined, string] {
  assert.ok(error instanceof FeishuError, String(error))
  return [error.kind, error.code, error.message]
}

/** What the card entity `cardId` shows on Feishu's side, and whether it streams. */
function shown(side: FeishuSide, cardId: string): [JsonObject | undefined, boolean | undefined] {
  const entity = side.cards.get(cardId)
  return [entity?.card, entity?.streaming]
}

/** The core's row of the message `id`, what of it the contract decides; undefined for none. */
function row(id: string): unknown[] | undefined {
  const got = inbound().get(id)
  return got && [got.threadId, got.createTime, got.text, got.attachments, got.path, got.state]
}

for (const side of [FAKE, REAL]) {
  describe(side.name, () => {
    test('send to a user goes to the one-to-one chat with them and to a chat to that chat, resolving with the message ID and the chat ID; a reply resolves with its ID and no topic, or, in a topic, with the topic it starts, which a reply to any of its messages is in too; each content reaches Feishu as given', async (t) => {
      const s = await side.start(t)
      const chat = s.side.chatOf(USER)
      const toUser = await s.feishu.send({ user: USER }, { text: '你好' })
      const again = await s.feishu.send({ user: USER }, { card: card('卡片') }, { uuid: 'uuid-again', priority: 'P0' })
      const toChat = await s.feishu.send({ chat: GROUP }, { file: 'file_v3_given' })
      assert.deepEqual(
        [toUser, again, toChat].map((sent) => [Object.keys(sent).sort(), sent.chatId]),
        [
          [['chatId', 'messageId'], chat],
          [['chatId', 'messageId'], chat],
          [['chatId', 'messageId'], GROUP],
        ],
      )
      assert.equal(new Set([toUser.messageId, again.messageId, toChat.messageId]).size, 3)
      // A recipient's bucket sends 5 a second (spec §8.2), and the replies in the chat go in the user's: a second on,
      // so that none waits for the rate, which the contract leaves to the plugin's own tests.
      await s.w.walk(1000)
      const plain = await s.feishu.reply(toUser.messageId, chat, { text: '回复' })
      const opened = await s.feishu.reply(again.messageId, chat, { text: '开个话题' }, { inThread: true })
      const joined = await s.feishu.reply(opened.messageId, chat, { text: '话题里' })
      const toRoot = await s.feishu.reply(again.messageId, chat, { text: '回复话题的第一条' })
      assert.deepEqual(Object.keys(plain).sort(), ['chatId', 'messageId', 'threadId'])
      assert.equal(plain.threadId, null)
      assert.ok(opened.threadId !== null)
      assert.deepEqual([joined.threadId, toRoot.threadId], [opened.threadId, opened.threadId])
      assert.deepEqual(
        s.side.posted.map((posted) => [
          posted.messageId,
          posted.chatId,
          posted.threadId,
          posted.replyTo,
          posted.content,
        ]),
        [
          [toUser.messageId, chat, null, undefined, { text: '你好' }],
          [again.messageId, chat, null, undefined, { card: card('卡片') }],
          [toChat.messageId, GROUP, null, undefined, { file: 'file_v3_given' }],
          [plain.messageId, chat, null, toUser.messageId, { text: '回复' }],
          [opened.messageId, chat, opened.threadId, again.messageId, { text: '开个话题' }],
          [joined.messageId, chat, opened.threadId, opened.messageId, { text: '话题里' }],
          [toRoot.messageId, chat, opened.threadId, again.messageId, { text: '回复话题的第一条' }],
        ],
      )
      assert.equal(s.side.posted[1]?.uuid, 'uuid-again', 'the uuid given')
    })

    test('a reaction is added to a message, by an ID that ends in =, and taken off again by it; a message ID that is no name of a path is a TypeError', async (t) => {
      const s = await side.start(t)
      const reaction = await s.feishu.react('om_mine', 'OneSecond')
      assert.match(reaction, /==$/)
      assert.deepEqual([...s.side.reactions], [[reaction, { messageId: 'om_mine', emoji: 'OneSecond' }]])
      await s.feishu.unreact('om_mine', reaction)
      assert.equal(s.side.reactions.size, 0)
      assert.ok((await causeOf(s.feishu.react('om 1', 'OneSecond'))) instanceof TypeError)
      assert.ok((await causeOf(s.feishu.unreact('om/1', reaction))) instanceof TypeError)
    })

    test('patches of one message in a row: the first goes out at once; of those that wait, a newer one of the same merge key replaces the one before, which resolves superseded, and one of another key waits its turn; what reaches Feishu is the first, then each that was not replaced, in order', async (t) => {
      const s = await side.start(t)
      const { messageId } = await s.feishu.send({ user: USER }, { card: card('0') })
      const release = s.holdPatch()
      const patched = [
        s.feishu.patch(messageId, card('1')),
        s.feishu.patch(messageId, card('2')),
        s.feishu.patch(messageId, card('3')),
        s.feishu.patch(messageId, card('k'), { coalesce: 'another-key' }),
        s.feishu.patch(messageId, card('4')),
      ]
      await settle()
      release()
      assert.deepEqual(await Promise.all(patched), ['sent', 'superseded', 'superseded', 'sent', 'sent'])
      assert.deepEqual(s.side.updates, [
        { messageId, card: card('1') },
        { messageId, card: card('k') },
        { messageId, card: card('4') },
      ])
    })

    test('Feishu refusing a request: the action rejects through the kernel with the FeishuError the plugin makes of it, permanent with Feishu’s code and words, streaming for 200810; what the plugin refuses before Feishu, a uuid too long or an ID that is no name of a path, rejects as a TypeError; nothing reaches Feishu', async (t) => {
      const s = await side.start(t)
      s.refuse('send', 230002, 'Bot/User can NOT be out of the chat.')
      assert.deepEqual(failure(await causeOf(s.feishu.send({ chat: GROUP }, { text: '在吗' }))), [
        'permanent',
        230002,
        '飞书拒绝了请求：错误码 230002（Bot/User can NOT be out of the chat.）',
      ])
      s.refuse('patch', 200810, 'card is being clicked')
      assert.deepEqual(failure(await causeOf(s.feishu.patch('om_contract_card', card('x')))), [
        'streaming',
        200810,
        '飞书拒绝了请求：错误码 200810（card is being clicked）',
      ])
      const long = 'u'.repeat(51)
      const refused = [
        s.feishu.send({ user: USER }, { text: 'x' }, { uuid: long }),
        s.feishu.reply('../om_1', 'oc_1', { text: 'x' }),
        s.feishu.patch('om 1', card('x')),
        s.feishu.stream({ reply: 'om/1', chatId: 'oc_1' }, card('x')),
        s.feishu.stream({ user: USER }, card('x'), { uuid: long }),
        s.feishu.download('om_1', '../key', 'file'),
      ]
      const causes = await Promise.all(refused.map(causeOf))
      assert.deepEqual(
        causes.map((cause) => (cause instanceof TypeError ? cause.message : cause)),
        [
          `send: a uuid longer than 50 characters: ${long}`,
          'reply: not a Feishu message ID: ../om_1',
          'patch: not a Feishu message ID: om 1',
          'stream: not a Feishu message ID: om/1',
          `stream: a uuid longer than 50 characters: ${long}`,
          'download: not a Feishu ID and key: om_1, ../key',
        ],
      )
      assert.deepEqual([s.side.posted, s.side.updates, s.side.cards.size], [[], [], 0])
    })

    test('stream makes a card entity in streaming mode and sends the message that shows it, or replies it in a topic; its handle writes the card, text alone or whole, and closes it: Feishu shows the last card written, streaming no more; a card over 30 KB is refused too-large, made or written, and the card stays as it was', async (t) => {
      const s = await side.start(t)
      const chat = s.side.chatOf(USER)
      const handle = await s.feishu.stream({ user: USER }, card('…'))
      assert.deepEqual(
        s.side.posted.map((posted) => [posted.messageId, posted.chatId, posted.threadId, posted.content]),
        [[handle.messageId, chat, null, { card: { type: 'card', data: { card_id: handle.cardId } } }]],
      )
      assert.deepEqual(shown(s.side, handle.cardId), [streamingCard(card('…')), true])
      await Promise.all([
        handle.write(card('第一段')),
        handle.write(card('第一段，第二段')),
        handle.write(card('第一段，第二段，第三段', '完成')),
      ])
      assert.deepEqual(shown(s.side, handle.cardId), [streamingCard(card('第一段，第二段，第三段', '完成')), true])
      await handle.write(card('第一段，第二段，第三段。', '完成'))
      await handle.close()
      const last = card('第一段，第二段，第三段。', '完成')
      assert.deepEqual(shown(s.side, handle.cardId), [{ ...last, config: { streaming_mode: false } }, false])
      const replied = await s.feishu.stream({ reply: handle.messageId, chatId: chat, inThread: true }, card('…'))
      const posted = s.side.posted.at(-1)
      assert.deepEqual(
        [posted?.messageId, posted?.replyTo, typeof posted?.threadId],
        [replied.messageId, handle.messageId, 'string'],
      )
      await assert.rejects(replied.write(BIG), (error: unknown) => {
        assert.deepEqual(failure(error), [
          'too-large',
          200860,
          '飞书拒绝了请求：错误码 200860（Card content exceeds limit.）',
        ])
        return true
      })
      assert.deepEqual(shown(s.side, replied.cardId), [streamingCard(card('…')), true])
      await replied.close(card('完了'))
      assert.deepEqual(shown(s.side, replied.cardId), [{ ...card('完了'), config: { streaming_mode: false } }, false])
      const made = await causeOf(s.feishu.stream({ user: USER }, BIG))
      assert.deepEqual(failure(made).slice(0, 2), ['too-large', 200860])
      assert.deepEqual([s.side.posted.length, s.side.cards.size], [2, 2], 'no card entity made, no message sent')
    })

    test('upload resolves with the key Feishu gives a picture or a file, and a file that cannot be read rejects as the file system says; download saves a resource into the attachment cache, named by its key and the extension Feishu gives, and one Feishu does not have rejects permanent; history gives a chat’s messages from a time on, a page and the cursor of the next at a time, and a topic’s newest first', async (t) => {
      const s = await side.start(t)
      const dir = scratch(t, '')
      const local = join(dir, 'notes.md')
      writeFileSync(local, '# notes\n')
      const picture = await s.feishu.upload(local, 'image')
      const file = await s.feishu.upload(local, 'file')
      assert.match(picture, /^img_v3_\d+$/)
      assert.match(file, /^file_v3_\d+$/)
      const unread = await causeOf(s.feishu.upload(join(dir, 'gone.md'), 'file'))
      assert.ok(unread instanceof Error && 'code' in unread && unread.code === 'ENOENT', String(unread))
      const bytes = new Uint8Array([35, 32, 104, 105, 10])
      const disposition = { 'Content-Disposition': 'attachment; filename="notes.md"' }
      s.side.resources.set('om_contract_1/file_v3_9', { headers: disposition, bytes })
      s.side.resources.set('om_contract_1/img_v3_9', { headers: { 'Content-Type': 'image/png' }, bytes })
      const saved = await s.feishu.download('om_contract_1', 'file_v3_9', 'file')
      const cache = join(s.w.cacheDir, 'attachments', 'om_contract_1')
      assert.equal(saved, join(cache, 'file_v3_9.md'))
      assert.deepEqual(new Uint8Array(readFileSync(saved)), bytes)
      assert.equal(await s.feishu.download('om_contract_1', 'img_v3_9', 'image'), join(cache, 'img_v3_9.png'))
      assert.deepEqual(failure(await causeOf(s.feishu.download('om_contract_1', 'file_v3_0', 'file'))), [
        'permanent',
        234003,
        '飞书拒绝了请求：错误码 234003（File not in msg.）',
      ])
      const since = s.w.clock.now() - 3_600_000
      const item = (n: number, at: number, thread?: string): JsonObject => ({
        message_id: `om_h${String(n)}`,
        chat_id: 'oc_history',
        ...(thread === undefined ? {} : { thread_id: thread }),
        create_time: String(at),
      })
      for (let n = 0; n <= PAGE_SIZE; n += 1) s.side.messages.push(item(n, since + n * 1000))
      s.side.messages.push(item(100, since - 1000), item(101, since - 3000, 'omt_h'), item(102, since - 2000, 'omt_h'))
      const first = await s.feishu.history({ chat: 'oc_history', since })
      assert.deepEqual([first.messages, first.cursor], [s.side.messages.slice(0, PAGE_SIZE), String(PAGE_SIZE)])
      const second = await s.feishu.history({ chat: 'oc_history', since }, String(PAGE_SIZE))
      assert.deepEqual([second.messages, second.cursor], [[s.side.messages[PAGE_SIZE]], null])
      const topic = await s.feishu.history({ thread: 'omt_h' })
      assert.deepEqual(
        [topic.messages, topic.cursor],
        [[item(102, since - 2000, 'omt_h'), item(101, since - 3000, 'omt_h')], null],
      )
    })

    test('a person’s message of a one-to-one chat reaches the core’s entry with its fields, in the main chat or in a topic, live; one off the allowlist is not registered; a group’s message goes to feishu.inbound alone, normalized; a pairing code pairs the computer, and the bot replies to it in its chat', async (t) => {
      const s = await side.start(t)
      const now = s.w.clock.now()
      const chat = s.side.chatOf(USER)
      const main = { id: 'om_in_main', sender: USER, chatId: chat, threadId: null, text: '你好', at: now - 1000 }
      const inTopic = { ...main, id: 'om_in_topic', threadId: 'omt_in', text: '话题里', at: now - 500 }
      const stranger = { ...main, id: 'om_in_stranger', sender: STRANGER, chatId: s.side.chatOf(STRANGER), at: now }
      assert.deepEqual(
        [await s.message(main), await s.message(inTopic), await s.message(stranger)],
        ['answered', 'answered', 'answered'],
      )
      assert.deepEqual(
        [row(main.id), row(inTopic.id), row(stranger.id)],
        [
          [null, now - 1000, '你好', [], 'live', 'awaiting_pick'],
          ['omt_in', now - 500, '话题里', [], 'live', 'awaiting_pick'],
          undefined,
        ],
      )
      await s.group({ id: 'om_in_group', sender: USER, chatId: GROUP, threadId: null, text: '群里说的', at: now })
      const heard = receiving.heard.map(({ bots: _bots, connectedAt, ...rest }) => ({
        ...rest,
        live: connectedAt <= now,
      }))
      assert.deepEqual(heard, [
        {
          messageId: 'om_in_group',
          sender: USER,
          chatId: GROUP,
          threadId: null,
          createTime: now,
          text: '群里说的',
          attachments: [],
          live: true,
        },
      ])
      assert.equal(row('om_in_group'), undefined, 'the core registers no group message')
      const issued = (await s.w.admin('/admin/pair', { op: 'issue' })) as { code: string }
      const code = { ...stranger, id: 'om_in_code', text: issued.code }
      assert.equal(await s.message(code), 'answered')
      assert.equal(inbound().get(code.id)?.state, 'handled')
      await until(() => s.side.posted.length === 1)
      assert.deepEqual(
        s.side.posted.map((posted) => [posted.chatId, posted.threadId, posted.replyTo, posted.content]),
        [[s.side.chatOf(STRANGER), null, code.id, { text: PAIRED_REPLY }]],
      )
    })

    test('a click on a card button reaches the core’s entry, and Feishu gets the answer its result makes: the handler’s toast and card; 无权操作 for one off the allowlist; 这个按钮已失效 for an action no plugin handles; on a card that streams, the toast alone, and the card again once it closed', async (t) => {
      const s = await side.start(t)
      const chosen = card('选好了', '已选')
      buttons.card = () => ({ toast: { kind: 'success', text: '选好了' }, card: chosen })
      const toast = { type: 'success', content: '选好了' }
      const answer = { toast, card: { type: 'raw', data: chosen } }
      const on = (messageId: string, operator: string, value: Json): Click => ({ operator, messageId, value })
      assert.deepEqual(await s.click(on('om_card_1', USER, { action: BUTTON, n: 1 })), answer)
      assert.deepEqual(await s.click(on('om_card_1', STRANGER, { action: BUTTON, n: 2 })), {
        toast: { type: 'error', content: '无权操作' },
      })
      assert.deepEqual(await s.click(on('om_card_1', USER, { action: 'nobody' })), {
        toast: { type: 'warning', content: '这个按钮已失效' },
      })
      const handle = await s.feishu.stream({ user: USER }, card('…'))
      assert.deepEqual(await s.click(on(handle.messageId, USER, { action: BUTTON, n: 3 })), { toast })
      await handle.close()
      assert.deepEqual(await s.click(on(handle.messageId, USER, { action: BUTTON, n: 4 })), answer)
      assert.deepEqual(
        buttons.clicks.map((click) => [click.operator, click.cardId, click.value]),
        [
          [USER, 'om_card_1', { action: BUTTON, n: 1 }],
          [USER, handle.messageId, { action: BUTTON, n: 3 }],
          [USER, handle.messageId, { action: BUTTON, n: 4 }],
        ],
      )
    })

    test('a change of the connection is told to feishu.connection: its watcher, the same fixture for both, hears it come up, go down for the network and come up again', async (t) => {
      const s = await side.start(t)
      const up = s.w.clock.now() - 5000
      assert.deepEqual(watch.heard, [{ state: 'connected', at: up }])
      await s.drop()
      const now = s.w.clock.now()
      assert.deepEqual(watch.heard, [
        { state: 'connected', at: up },
        { state: 'disconnected', at: now, reason: 'network' },
        { state: 'connected', at: now },
      ])
    })
  })
}

test('the fake service beyond the contract: each call recorded with its arguments as given, a handle’s with its card; what the test queues for an action comes before the action’s own, in order: a value, a FeishuError of each kind, a refusal, a promise; a held call does its own once let go', async (t) => {
  const s = await FAKE.start(t)
  fakeService.next('send', { messageId: 'om_given', chatId: 'oc_given' })
  assert.deepEqual(await s.feishu.send({ chat: 'oc_x' }, { text: 'a' }), { messageId: 'om_given', chatId: 'oc_given' })
  assert.equal(s.side.posted.length, 0, 'what was queued came instead: nothing reached Feishu')
  for (const kind of FEISHU_ERROR_KINDS) fakeService.next('history', new FeishuError(kind, `failed: ${kind}`, 1))
  for (const kind of FEISHU_ERROR_KINDS) {
    assert.deepEqual(failure(await causeOf(s.feishu.history({ thread: 'omt_1' }))), [kind, 1, `failed: ${kind}`])
  }
  assert.deepEqual(await s.feishu.history({ thread: 'omt_1' }), { messages: [], cursor: null }, 'then its own')
  const local = join(scratch(t, ''), 'notes.md')
  writeFileSync(local, '# notes\n')
  const given = Promise.withResolvers<string>()
  fakeService.next('upload', given.promise)
  const uploaded = s.feishu.upload(local, 'file')
  given.resolve('file_v3_given')
  assert.equal(await uploaded, 'file_v3_given')
  const release = fakeService.hold('send')
  let sent = false
  const held = s.feishu.send({ user: USER }, { text: 'held' }).then((value) => {
    sent = true
    return value
  })
  await settle()
  assert.equal(sent, false, 'held')
  release()
  assert.deepEqual(await held, { messageId: s.side.posted[0]?.messageId, chatId: s.side.chatOf(USER) })
  const handle = await s.feishu.stream({ chat: 'oc_x' }, card('…'))
  fakeService.refuse('write', 200810, 'card is being clicked')
  await assert.rejects(handle.write(card('一')), (error: unknown) => failure(error)[0] === 'streaming')
  await handle.close(card('二'))
  assert.deepEqual(
    fakeService.taken.map((call) => [call.action, call.cardId]),
    [
      ['send', undefined],
      ...FEISHU_ERROR_KINDS.map(() => ['history', undefined]),
      ['history', undefined],
      ['upload', undefined],
      ['send', undefined],
      ['stream', undefined],
      ['write', handle.cardId],
      ['close', handle.cardId],
    ],
  )
  assert.deepEqual(fakeService.calls('send'), [
    [{ chat: 'oc_x' }, { text: 'a' }],
    [{ user: USER }, { text: 'held' }],
  ])
  assert.deepEqual([fakeService.calls('write'), fakeService.calls('close')], [[[card('一')]], [[card('二')]]])
})

test('the local fake Feishu holds CardKit’s requests to its rules, so that a plugin that broke one would fail the real run of the contract: a sequence not greater than the one before is refused (300317), text is written only while the card streams (300309), a card it did not make is refused (200740), and so is a card over 30 KB (200860)', async (t) => {
  const { domain, http } = await fakeFeishu(t)
  const port = fetchApi(domain)
  const answer = async (request: ApiRequest, token?: string): Promise<JsonObject> => {
    const headers = token === undefined ? request.headers : { ...request.headers, authorization: `Bearer ${token}` }
    const { body } = await port({ ...request, headers })
    return JSON.parse(new TextDecoder().decode(body)) as JsonObject
  }
  const token = (await answer(jsonRequest('POST', TOKEN_PATH, { app_id: APP_ID, app_secret: SECRET })))[
    'tenant_access_token'
  ]
  assert.ok(typeof token === 'string')
  const made = (await answer(createRequest(streamingCard(card('…'))), token))['data']
  const cardId = isObject(made) ? made['card_id'] : undefined
  assert.ok(typeof cardId === 'string')
  const text = (content: string, element = 'answer') => ({ kind: 'text', element, content }) as const
  const codes: unknown[] = []
  for (const [id, call, sequence] of [
    [cardId, text('一'), 1],
    [cardId, text('二'), 1],
    [cardId, { kind: 'mode', streaming: false }, 3],
    [cardId, text('三'), 4],
    [cardId, { kind: 'mode', streaming: true }, 5],
    [cardId, text('四', 'nothing'), 6],
    ['card_none', { kind: 'mode', streaming: true }, 1],
    [cardId, { kind: 'card', card: BIG }, 7],
  ] as const) {
    codes.push((await answer(callRequest(id, call, sequence), token))['code'])
  }
  assert.deepEqual(codes, [0, 300317, 0, 300309, 0, 10002, 200740, 200860])
  assert.deepEqual(shown(http.side, cardId), [streamingCard(card('一')), true])
  assert.equal(http.side.cards.get(cardId)?.sequence, 7, 'a sequence is spent once checked, refused or not')
})

test("the fake service's fixture declares what the real plugin declares: named feishu, versioned as the bridge, reading the feishu section, publishing the same three hooks, listing the same deps and optional hooks, and providing the same service", () => {
  const entries = new Map<string, Json>()
  const input = {
    config: { feishu: { app_id: APP_ID } },
    store: {
      get: (key: string) => entries.get(key),
      set: (key: string, value: Json) => {
        entries.set(key, value)
      },
      delete: (key: string) => {
        entries.delete(key)
      },
      list: (): readonly Entry[] => [],
    },
    log: { write: () => undefined },
    clock: new FakeClock(),
    report: () => undefined,
    current: Promise.resolve(),
    cacheDir: '/cache/feishu',
    installed: () => [],
    status: () => assert.fail('no plugin asked'),
  }
  const declared = (made: object): unknown[] =>
    ['name', 'version', 'publishes', 'deps', 'optional', 'provides'].map((key) => [
      key,
      (made as Record<string, unknown>)[key],
    ])
  assert.deepEqual(fakePlugin.sections, realPlugin.sections)
  assert.deepEqual(declared(fakePlugin.factory(input)), declared(realPlugin.factory(input)))
})
