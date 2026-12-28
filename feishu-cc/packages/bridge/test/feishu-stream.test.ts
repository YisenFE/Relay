// The `feishu` service's stream (brief seam 1; spec §8.2, §8.7 "流式卡片", §8.8 "`stream` 的句柄"): Actions and SendQueue
// made directly on a fake open API port that answers as Feishu's messages API and CardKit do (`Desk`,
// test/feishu-desk.ts), the fake clock, and a record of the cards that stream. How `stream` makes its card entity and
// sends the message that shows it; the sequence; frames merged by the card, and the 10 a second of its bucket; how a
// whole card becomes calls (cardkit.ts, `changes`, also on its own), against the card Feishu shows, as each call it took
// left it; a frame that fails partway; close; streaming that Feishu closed, turned on again; a card too large; the record
// of the cards that stream; and the plugin's stop. Nothing waits on the real clock.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Actions } from '../src/plugins/feishu/actions.ts'
import type { Json } from '../src/host/contract.ts'
import { Api, type ApiRequest, isObject, type JsonObject } from '../src/plugins/feishu/api.ts'
import { Attachments } from '../src/plugins/feishu/attachments.ts'
import {
  CARD_RATE,
  CARDS_PATH,
  type Call,
  changes,
  STREAMING_CLOSED,
  streamingCard,
  TEXT_MAX,
} from '../src/plugins/feishu/cardkit.ts'
import { type Card, FeishuError, type StreamHandle } from '../src/plugins/feishu/contract.ts'
import { MESSAGES_PATH } from '../src/plugins/feishu/messages.ts'
import { RATE_SPAN_MS, RETRY_MS, SendQueue } from '../src/plugins/feishu/queue.ts'
import { STREAMING_MS, Streaming } from '../src/plugins/feishu/stream.ts'
import { by, Desk, failure, settle, times, walk } from './feishu-desk.ts'
import { json } from './fixtures/open-api.ts'
import { APP_ID, FakeClock } from './helpers.ts'

const SECRET = 'fake-secret-61c0e9d4'

/** Actions, their queue and their record of the cards that stream, on a desk and the fake clock. */
function world() {
  const clock = new FakeClock()
  const desk = new Desk(clock)
  const queue = new SendQueue(new Api(desk.fake.port, APP_ID, SECRET, clock, () => undefined), clock)
  const streaming = new Streaming(clock)
  const attachments = new Attachments('/nonexistent/feishu', clock, { write: () => undefined })
  return {
    clock,
    desk,
    queue,
    streaming,
    actions: new Actions({ queue, attachments, streaming, groups: { has: () => false } }),
    start: clock.now(),
  }
}

/** What a test changes of a turn card: the content of its three text elements, and anything else. */
interface Parts {
  readonly a?: string
  readonly b?: string
  readonly c?: string
}

/**
 * A turn card as M7 might draw one: a line of markdown without an element_id, two markdown elements and a plain_text
 * with element_ids (md_a, md_b, pt_c inside a div), and a button.
 */
function turn({ a = 'A', b = 'B', c = 'C' }: Parts = {}): Card {
  return {
    schema: '2.0',
    config: { update_multi: true },
    body: {
      elements: [
        { tag: 'markdown', content: '终端输入：hi' },
        { tag: 'markdown', element_id: 'md_a', content: a },
        { tag: 'markdown', element_id: 'md_b', content: b, text_size: 'normal' },
        { tag: 'div', element_id: 'div_c', text: { tag: 'plain_text', element_id: 'pt_c', content: c } },
        {
          tag: 'button',
          element_id: 'stop',
          text: { tag: 'plain_text', content: '中断' },
          behaviors: [{ type: 'callback', value: { action: 'stop' } }],
        },
      ],
    },
  }
}

/** The JSON a string field of `body` holds. */
function parsed(body: Readonly<Record<string, unknown>>, name: string): unknown {
  return JSON.parse(String(body[name]))
}

/** The card a whole card's request carries, as CardKit takes it: a card_json whose data is the card as a string. */
function cardOf(body: Readonly<Record<string, unknown>>): unknown {
  const card = body['card']
  assert.ok(typeof card === 'object' && card !== null && 'type' in card && 'data' in card)
  assert.equal(card.type, 'card_json')
  return JSON.parse(String(card.data))
}

/** Each request the desk took on a card entity, in order: a text written, a whole card, or the mode set, with its sequence. */
function writes(desk: Desk): unknown[][] {
  return desk.taken
    .filter(({ request }) => request.path.startsWith(`${CARDS_PATH}/`))
    .map(({ request, body }) => {
      const [, element] = /\/elements\/([^/]+)\/content$/.exec(request.path) ?? []
      if (element !== undefined) return ['text', element, body['content'], body['sequence']]
      if (request.path.endsWith('/settings')) return ['mode', parsed(body, 'settings'), body['sequence']]
      return ['card', cardOf(body), body['sequence']]
    })
}

/** `card` with the elements of its body as `edit` makes them. */
function edited(card: Card, edit: (elements: JsonObject[]) => Json[]): Card {
  const body = card['body']
  assert.ok(isObject(body))
  const elements = body['elements']
  assert.ok(Array.isArray(elements))
  return { ...card, body: { ...body, elements: edit(elements.filter(isObject)) } }
}

/** Sets `key` of the element at `index` to `value`, for `edited`. */
function set(index: number, key: string, value: Json): (elements: JsonObject[]) => Json[] {
  return (elements) => elements.map((element, i) => (i === index ? { ...element, [key]: value } : element))
}

/** Drops `key` from every element, for `edited`. */
function drop(key: string): (elements: JsonObject[]) => Json[] {
  return (elements) => elements.map((element) => Object.fromEntries(Object.entries(element).filter(([k]) => k !== key)))
}

/** Turning streaming on and off, as the settings request writes it. */
const ON = { config: { streaming_mode: true } }
const OFF = { config: { streaming_mode: false } }

/** Feishu refusing a write with `code`, as CardKit's documents give its refusals: HTTP 400. */
function refused(code: number, msg = 'refused'): ReturnType<typeof json> {
  return json({ code, msg }, 400)
}

/** A stream to the user ou_a of `card`, made at once; the desk's records start after it. */
async function streamed(w: ReturnType<typeof world>, card = turn()): Promise<StreamHandle> {
  const handle = await w.actions.stream({ user: 'ou_a' }, card)
  w.desk.taken.length = 0
  return handle
}

test("stream makes the card entity at once, a direct call even while the recipient's bucket waits out a rate limit, in streaming mode; then sends the message that shows it in that bucket, and resolves with the handle", async () => {
  const { clock, desk, actions, start } = world()
  desk.next(json({ code: 99991400, msg: 'request trigger frequency limit' }, 429, { 'x-ogw-ratelimit-reset': '3' }))
  const busy = actions.send({ user: 'ou_a' }, { text: 'busy' })
  await settle()
  const card = { ...turn(), config: { update_multi: true, streaming_mode: false, width_mode: 'fill' } }
  const made = actions.stream({ user: 'ou_a' }, card, { uuid: 'u-1' })
  await settle()
  assert.deepEqual(times(desk, start), [0, 0], 'the card entity is made while the bucket waits')
  assert.equal(await by(made), 'pending')
  await walk(clock, 3000)
  const handle = await made
  await busy
  assert.deepEqual([handle.messageId, handle.cardId], ['om_4', 'card_2'])
  assert.deepEqual(times(desk, start), [0, 0, 3000, 3000])
  const [, create, , message] = desk.taken
  assert.ok(create && message)
  assert.deepEqual(
    [create.request.method, create.request.path, create.request.headers['content-type'], create.body['type']],
    ['POST', CARDS_PATH, 'application/json; charset=utf-8', 'card_json'],
  )
  assert.deepEqual(parsed(create.body, 'data'), {
    ...card,
    config: { update_multi: true, streaming_mode: true, width_mode: 'fill' },
  })
  assert.deepEqual(
    [message.request.method, message.request.path, message.body],
    [
      'POST',
      `${MESSAGES_PATH}?receive_id_type=open_id`,
      {
        receive_id: 'ou_a',
        msg_type: 'interactive',
        content: JSON.stringify({ type: 'card', data: { card_id: 'card_2' } }),
        uuid: 'u-1',
      },
    ],
  )
})

test('stream to a chat sends as send does; as a reply, to the reply endpoint, in the topic when inThread; its uuid is random unless given; a uuid too long or a message ID that is not one name of a path is a TypeError, before any request', async () => {
  const { desk, actions } = world()
  const toChat = await actions.stream({ chat: 'oc_g' }, turn(), { priority: 'P2' })
  const inTopic = await actions.stream({ reply: 'om_root', chatId: 'oc_a', inThread: true }, turn(), { uuid: 'u-2' })
  const asReply = await actions.stream({ reply: 'om_root', chatId: 'oc_a' }, turn())
  assert.deepEqual(
    [toChat, inTopic, asReply].map((handle) => [handle.messageId, handle.cardId]),
    [
      ['om_2', 'card_1'],
      ['om_4', 'card_3'],
      ['om_6', 'card_5'],
    ],
  )
  const messages = desk.taken.filter(({ request }) => request.path.startsWith(MESSAGES_PATH))
  assert.deepEqual(
    messages.map(({ request, body }) => [request.path, body['receive_id'], body['reply_in_thread'], body['msg_type']]),
    [
      [`${MESSAGES_PATH}?receive_id_type=chat_id`, 'oc_g', undefined, 'interactive'],
      [`${MESSAGES_PATH}/om_root/reply`, undefined, true, 'interactive'],
      [`${MESSAGES_PATH}/om_root/reply`, undefined, false, 'interactive'],
    ],
  )
  const uuids = messages.map(({ body }) => body['uuid'])
  assert.equal(uuids[1], 'u-2')
  assert.match(String(uuids[0]), /^[\da-f-]{36}$/)
  assert.notEqual(uuids[0], uuids[2])
  const before = desk.taken.length
  const longer = 'u'.repeat(51)
  await assert.rejects(actions.stream({ user: 'ou_a' }, turn(), { uuid: longer }), {
    name: 'TypeError',
    message: `stream: a uuid longer than 50 characters: ${longer}`,
  })
  await assert.rejects(actions.stream({ reply: 'om_1/../x', chatId: 'oc_a' }, turn()), {
    name: 'TypeError',
    message: 'stream: not a Feishu message ID: om_1/../x',
  })
  assert.equal(desk.taken.length, before, 'no request for either, not even the card entity')
})

test("a write's requests go to the card entity, each with a sequence greater than the one before: three writes, 1, 2 and 3; a call that timed out goes again with the next", async () => {
  const w = world()
  const handle = await streamed(w)
  await handle.write(turn({ a: 'A1' }))
  await handle.write(turn({ a: 'A12' }))
  await handle.write(turn({ a: 'A123', b: 'B1' }))
  w.desk.next(new FeishuError('transient', '飞书 10 秒没有回答'))
  const retried = handle.write(turn({ a: 'A1234', b: 'B1' }))
  await walk(w.clock, RETRY_MS[0] ?? 0)
  await retried
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'A1', 1],
    ['text', 'md_a', 'A12', 2],
    ['text', 'md_a', 'A123', 3],
    ['text', 'md_b', 'B1', 4],
    ['text', 'md_a', 'A1234', 5],
    ['text', 'md_a', 'A1234', 6],
  ])
  const [first] = w.desk.taken
  assert.deepEqual(
    [first?.request.method, first?.request.path, first?.request.headers['content-type']],
    ['PUT', `${CARDS_PATH}/card_1/elements/md_a/content`, 'application/json; charset=utf-8'],
  )
  assert.deepEqual(Object.keys(first?.body ?? {}), ['content', 'sequence'], 'no uuid: the sequence orders them')
})

test('writes merge by the card: of those that wait behind the one out, only the newest is sent, and the ones it replaced settle as it does, resolved once it is written whole or rejected with its failure', async () => {
  const w = world()
  const handle = await streamed(w)
  w.desk.next('hold')
  const out = handle.write(turn({ a: 'A1' }))
  await settle()
  const replaced = handle.write(turn({ a: 'A12' }))
  const newest = handle.write(turn({ a: 'A123' }))
  await settle()
  assert.equal(await by(replaced), 'pending', 'it follows the newest, which waits for the one out')
  w.desk.release()
  await Promise.all([out, replaced, newest])
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'A1', 1],
    ['text', 'md_a', 'A123', 2],
  ])
  w.desk.taken.length = 0
  w.desk.next('hold', refused(300311, 'no permission'))
  const held = handle.write(turn({ a: 'X' }))
  await settle()
  const others = [handle.write(turn({ a: 'XY' })), handle.write(turn({ a: 'XYZ' }))].map(failure)
  w.desk.release()
  await held
  const errors = await by(Promise.all(others))
  assert.ok(errors !== 'pending', 'they settle as the newest does, at once')
  for (const error of errors) assert.deepEqual([error.kind, error.code], ['permanent', 300311])
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'X', 3],
    ['text', 'md_a', 'XYZ', 4],
  ])
})

test('a frame whose first call went out is sent whole: a newer write waits for its last call, and is compared with the card it wrote', async () => {
  const w = world()
  const handle = await streamed(w)
  w.desk.next('hold')
  const first = handle.write(turn({ a: 'A1', b: 'B1' }))
  await settle()
  const newer = handle.write(turn({ a: 'A2', b: 'B1' }))
  w.desk.release()
  await Promise.all([first, newer])
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'A1', 1],
    ['text', 'md_b', 'B1', 2],
    ['text', 'md_a', 'A2', 3],
  ])
})

test("a card entity's bucket sends at most 10 a second: a frame of ten calls is written at once; one more call, in the next frame, waits for the second to pass; another card's go meanwhile", async () => {
  const w = world()
  const card = (texts: readonly string[]): Card => ({
    schema: '2.0',
    body: { elements: texts.map((content, i) => ({ tag: 'markdown', element_id: `md_${String(i)}`, content })) },
  })
  const old = Array.from({ length: 11 }, () => 'old')
  const ten = [...Array.from({ length: 10 }, () => 'new'), 'old']
  const handle = await streamed(w, card(old))
  const other = await streamed(w)
  assert.equal(await by(handle.write(card(ten))), undefined, 'ten calls within the second, done at once')
  const eleventh = handle.write(card(ten.map(() => 'new')))
  await settle()
  await other.write(turn({ a: 'other' }))
  await walk(w.clock, RATE_SPAN_MS - 1)
  assert.equal(await by(eleventh), 'pending')
  await walk(w.clock, 1)
  await eleventh
  const card1 = w.desk.taken.filter(({ request }) => request.path.startsWith(`${CARDS_PATH}/card_1/`))
  assert.deepEqual(
    card1.map(({ at }) => at - w.start),
    [...Array.from({ length: 10 }, () => 0), 1000],
  )
  assert.equal(CARD_RATE, 10)
  assert.deepEqual(
    w.desk.taken.filter(({ request }) => !request.path.includes('card_1')).map(({ request }) => request.path),
    [`${CARDS_PATH}/card_3/elements/md_a/content`],
    "the other card's write is not held up",
  )
})

test('a frame becomes calls against the card Feishu shows: the content of text elements alone, a call each with the whole text, in the order of the card; anything else, one call of the whole card in streaming mode; nothing at all for the same card', async () => {
  const w = world()
  const handle = await streamed(w)
  await handle.write(turn({ a: 'A1', c: 'C1' }))
  const withRule = edited(turn({ a: 'A1', c: 'C1' }), (elements) => [...elements, { tag: 'hr' }])
  await handle.write(withRule)
  await handle.write(withRule)
  await handle.write({ ...withRule, config: { update_multi: true, streaming_mode: false } })
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'A1', 1],
    ['text', 'pt_c', 'C1', 2],
    ['card', streamingCard(withRule), 3],
  ])
  assert.deepEqual(
    w.desk.taken.map(({ request }) => [request.method, request.path]),
    [
      ['PUT', `${CARDS_PATH}/card_1/elements/md_a/content`],
      ['PUT', `${CARDS_PATH}/card_1/elements/pt_c/content`],
      ['PUT', `${CARDS_PATH}/card_1`],
    ],
    'the same card twice, and once with streaming_mode false, which the stream keeps true: no request',
  )
})

test('changes: a text element is a markdown or a plain_text with an element_id that can be a name in a path, whose content goes alone at 1 to 100,000 characters; any other difference is the whole card', () => {
  const base = turn()
  const whole = (card: Card): Call[] => [{ kind: 'card', card }]
  const cases: [string, Card, Call[] | 'whole'][] = [
    ['the same card', turn(), []],
    [
      'the same, its keys in another order',
      { config: { update_multi: true }, body: base['body'] ?? null, schema: '2.0' },
      [],
    ],
    ['one markdown', turn({ a: 'A+' }), [{ kind: 'text', element: 'md_a', content: 'A+' }]],
    ['a content of one character', turn({ a: 'Z' }), [{ kind: 'text', element: 'md_a', content: 'Z' }]],
    ['a plain_text in a div', turn({ c: 'C+' }), [{ kind: 'text', element: 'pt_c', content: 'C+' }]],
    [
      'two, in the order of the card',
      turn({ b: 'B+', a: 'A+' }),
      [
        { kind: 'text', element: 'md_a', content: 'A+' },
        { kind: 'text', element: 'md_b', content: 'B+' },
      ],
    ],
    [
      'a content of 100,000 characters',
      turn({ a: 'x'.repeat(TEXT_MAX) }),
      [{ kind: 'text', element: 'md_a', content: 'x'.repeat(TEXT_MAX) }],
    ],
    ['an element added', edited(base, (elements) => [...elements, { tag: 'hr' }]), 'whole'],
    ['an element removed', edited(base, (elements) => elements.slice(0, -1)), 'whole'],
    ['a property of a text element changed', edited(base, set(2, 'text_size', 'heading')), 'whole'],
    ['a property of a text element added', edited(base, set(1, 'text_align', 'center')), 'whole'],
    ['a property of a text element removed', edited(base, drop('text_size')), 'whole'],
    [
      'a property that turned from text to an object',
      edited(base, set(2, 'text_size', { default: 'normal' })),
      'whole',
    ],
    ['a value that turned from an object to a number', edited(base, set(3, 'text', 5)), 'whole'],
    ['a list that turned into an object', { ...base, body: { elements: {} } }, 'whole'],
    ['a button changed', edited(base, set(4, 'behaviors', [{ type: 'callback', value: { action: 'go' } }])), 'whole'],
    ['a markdown without an element_id', edited(base, set(0, 'content', '飞书输入：hi')), 'whole'],
    ['a markdown turned into a plain_text', edited(base, set(1, 'tag', 'plain_text')), 'whole'],
    ['an element_id that is no name of a path', edited(base, set(1, 'element_id', 'md/a')), 'whole'],
    ['a content emptied', turn({ a: '' }), 'whole'],
    ['a content of 100,001 characters', turn({ a: 'x'.repeat(TEXT_MAX + 1) }), 'whole'],
    ['a content that is no text', edited(base, set(1, 'content', ['A'])), 'whole'],
    ['the config changed', { ...base, config: { update_multi: true, width_mode: 'fill' } }, 'whole'],
    ['a header added', { ...base, header: { title: { tag: 'plain_text', content: 't' } } }, 'whole'],
  ]
  for (const [name, card, expected] of cases)
    assert.deepEqual(changes(base, card), expected === 'whole' ? whole(card) : expected, name)
  const shown: Card = { body: { content: 'A', tag: 'markdown', element_id: 'md_a', extra: 1 } }
  const renamed: Card = { body: { text: 'A', tag: 'markdown', element_id: 'md_a', extra: 1 } }
  assert.deepEqual(changes(renamed, shown), whole(shown), 'a content where the shown card had another key')
  const lark = (content: string): Card => edited(base, set(3, 'text', { tag: 'lark_md', element_id: 'pt_c', content }))
  assert.deepEqual(changes(lark('C'), lark('C+')), whole(lark('C+')), 'a lark_md, which the endpoint does not take')
  assert.deepEqual(
    changes({ x: {} }, { x: 5 }),
    [{ kind: 'card', card: { x: 5 } }],
    'an empty object turned into a number',
  )
  assert.deepEqual(
    changes({ x: ['a'] }, { x: 'a' }),
    [{ kind: 'card', card: { x: 'a' } }],
    'a list turned into text as long',
  )
})

test('streamingCard turns streaming_mode on in the config, keeping the rest of it, and makes a config where there is none', () => {
  assert.deepEqual(streamingCard({ schema: '2.0', config: { update_multi: true, streaming_mode: false } }), {
    schema: '2.0',
    config: { update_multi: true, streaming_mode: true },
  })
  assert.deepEqual(streamingCard({ schema: '2.0' }), { schema: '2.0', config: { streaming_mode: true } })
  assert.deepEqual(streamingCard({ config: 'odd' }), { config: { streaming_mode: true } })
})

test('the card Feishu shows is what it took, call by call: of a frame of two texts whose second call fails, the next frame of that card writes the second alone; of three whose second Feishu refuses, the third is never sent and the write rejects with the refusal; a frame back to the card before then writes again the one text Feishu took', async () => {
  const w = world()
  const handle = await streamed(w)
  w.desk.next(json({ code: 0, data: {} }), json({}, 500), json({}, 500), json({}, 500), json({}, 500))
  const failed = failure(handle.write(turn({ a: 'A1', b: 'B1' })))
  for (const ms of RETRY_MS) await walk(w.clock, ms)
  assert.deepEqual([(await failed).kind, (await failed).message], ['transient', '飞书回了 HTTP 500，重试 3 次后仍失败'])
  await handle.write(turn({ a: 'A1', b: 'B1' }))
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'A1', 1],
    ['text', 'md_b', 'B1', 2],
    ['text', 'md_b', 'B1', 3],
    ['text', 'md_b', 'B1', 4],
    ['text', 'md_b', 'B1', 5],
    ['text', 'md_b', 'B1', 6],
  ])
  w.desk.taken.length = 0
  w.desk.next(json({ code: 0, data: {} }), refused(10002, 'invalid request parameter'))
  const error = await failure(handle.write(turn({ a: 'A2', b: 'B2', c: 'C2' })))
  assert.deepEqual(
    [error.kind, error.code, error.message],
    ['permanent', 10002, '飞书拒绝了请求：错误码 10002（invalid request parameter）'],
  )
  await walk(w.clock, 60_000)
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'A2', 7],
    ['text', 'md_b', 'B2', 8],
  ])
  w.desk.taken.length = 0
  await handle.write(turn({ a: 'A1', b: 'B1' }))
  assert.deepEqual(writes(w.desk), [['text', 'md_a', 'A1', 9]], 'md_a shows A2, md_b still B1 and pt_c still C')
})

test('a call with no answer to trust, a timeout or HTTP 5xx, may have been taken: what it wrote is unknown, so the next frame writes it again, even back to the card before; a retry that is answered puts what it wrote back on the card Feishu shows; a turn off left so writes no content', async () => {
  const w = world()
  const handle = await streamed(w)
  w.desk.next(json({}, 500), json({}, 500), json({}, 500), json({}, 500))
  const failed = failure(handle.write(turn({ a: 'A1' })))
  for (const ms of RETRY_MS) await walk(w.clock, ms)
  assert.equal((await failed).kind, 'transient')
  w.desk.taken.length = 0
  await handle.write(turn())
  await handle.write(turn())
  assert.deepEqual(writes(w.desk), [['text', 'md_a', 'A', 5]], 'md_a may show A1: A goes again, once')
  w.desk.taken.length = 0
  const changed = edited(turn(), set(1, 'text_size', 'heading'))
  w.desk.next(new FeishuError('transient', '飞书 10 秒没有回答'), json({}, 502), json({}, 503), json({}, 500))
  const whole = failure(handle.write(changed))
  for (const ms of RETRY_MS) await walk(w.clock, ms)
  assert.equal((await whole).kind, 'transient')
  await handle.write(turn())
  assert.deepEqual(writes(w.desk).slice(4), [['card', streamingCard(turn()), 10]], 'the card may show `changed`')
  w.desk.taken.length = 0
  w.desk.next(json({}, 500))
  const retried = handle.write(turn({ b: 'B1' }))
  await walk(w.clock, RETRY_MS[0] ?? 0)
  await retried
  await handle.write(turn({ b: 'B1' }))
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_b', 'B1', 11],
    ['text', 'md_b', 'B1', 12],
  ])
  w.desk.taken.length = 0
  w.desk.next(json({}, 500), json({}, 500), json({}, 500), json({}, 500))
  const close = failure(handle.close())
  for (const ms of RETRY_MS) await walk(w.clock, ms)
  assert.equal((await close).kind, 'transient')
  await handle.write(turn({ b: 'B1' }))
  assert.deepEqual(
    writes(w.desk),
    [13, 14, 15, 16].map((sequence) => ['mode', OFF, sequence]),
    'a mode writes no content',
  )
})

test('a close whose whole card Feishu took and whose turn off it refused: that card is the one Feishu shows, so a write of it sends nothing, and the card streams on', async () => {
  const w = world()
  const handle = await streamed(w)
  const changed = edited(turn(), set(1, 'text_size', 'heading'))
  w.desk.next(json({ code: 0, data: {} }), refused(10002, 'invalid request parameter'))
  const error = await failure(handle.close(changed))
  assert.deepEqual([error.kind, error.code], ['permanent', 10002])
  assert.deepEqual(writes(w.desk), [
    ['card', streamingCard(changed), 1],
    ['mode', OFF, 2],
  ])
  w.desk.taken.length = 0
  await handle.write(changed)
  assert.deepEqual(writes(w.desk), [])
  assert.equal(w.streaming.has(handle.messageId), true)
})

test('close(card) writes the card, then turns streaming off; close() only turns it off, after the writes that came before it, replacing none', async () => {
  const w = world()
  const handle = await streamed(w)
  await handle.close(turn({ a: 'done' }))
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'done', 1],
    ['mode', OFF, 2],
  ])
  const settings = w.desk.taken[1]
  assert.deepEqual([settings?.request.method, settings?.request.path], ['PATCH', `${CARDS_PATH}/card_1/settings`])
  const other = await streamed(w)
  await other.close()
  assert.deepEqual(writes(w.desk), [['mode', OFF, 1]])
  const third = await streamed(w)
  w.desk.next('hold')
  const out = third.write(turn({ a: 'A1' }))
  await settle()
  const waiting = third.write(turn({ a: 'A12' }))
  const closed = third.close()
  w.desk.release()
  await Promise.all([out, waiting, closed])
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'A1', 1],
    ['text', 'md_a', 'A12', 2],
    ['mode', OFF, 3],
  ])
})

test('a write that finds the streaming closed, by Feishu once its time ran out (200850) or otherwise (300309), turns it on again and writes once more, each with the next sequence: the caller sees only the write done', async () => {
  for (const code of STREAMING_CLOSED) {
    const w = world()
    const handle = await streamed(w)
    w.desk.next(refused(code, 'card streaming closed'))
    await handle.write(turn({ a: 'A1' }))
    assert.deepEqual(
      writes(w.desk),
      [
        ['text', 'md_a', 'A1', 1],
        ['mode', ON, 2],
        ['text', 'md_a', 'A1', 3],
      ],
      String(code),
    )
  }
  assert.deepEqual(STREAMING_CLOSED, [200850, 300309])
  const w = world()
  const handle = await streamed(w)
  w.desk.next(refused(300309), json({ code: 0, data: {} }), refused(300309))
  const error = await failure(handle.write(turn({ a: 'A1' })))
  assert.deepEqual([error.kind, error.code], ['permanent', 300309], 'closed again once turned on: no second turn')
  await walk(w.clock, 60_000)
  assert.equal(writes(w.desk).length, 3)
})

test('a stream whose message Feishu refuses rejects with that refusal, and goes no further: the card entity it made is left unsent', async () => {
  const w = world()
  w.desk.next(json({ code: 0, data: { card_id: 'card_x' } }), refused(230002, 'The bot can not be outside the group.'))
  const error = await failure(w.actions.stream({ chat: 'oc_x' }, turn()))
  assert.deepEqual([error.kind, error.code], ['permanent', 230002])
  await walk(w.clock, STREAMING_MS)
  assert.deepEqual(w.desk.taken.map(routeOf), [`POST ${CARDS_PATH}`, `POST ${MESSAGES_PATH}?receive_id_type=chat_id`])
})

test('a card over the size limit (200860) rejects too-large: a write, the card Feishu shows staying the one before; and stream itself, sending no message', async () => {
  const w = world()
  const handle = await streamed(w)
  w.desk.next(refused(200860, 'Card content exceeds limit.'))
  const error = await failure(handle.write(turn({ a: 'x'.repeat(40_000) })))
  assert.deepEqual([error.kind, error.code], ['too-large', 200860])
  await handle.write(turn({ b: 'B1' }))
  assert.deepEqual(writes(w.desk).at(-1), ['text', 'md_b', 'B1', 2])
  w.desk.next(refused(200860, 'Card content exceeds limit.'))
  const made = await failure(w.actions.stream({ user: 'ou_a' }, turn({ a: 'x'.repeat(40_000) })))
  assert.deepEqual([made.kind, made.code], ['too-large', 200860])
  assert.equal(
    w.desk.taken.filter(({ request }) => request.path.startsWith(MESSAGES_PATH)).length,
    0,
    'no message for a card entity never made',
  )
})

test('the record of the cards that stream, by message: a card streams once stream resolves, and no more once its close turns streaming off; unclosed, until 10 minutes after streaming last went on, which a turn on again or a whole card written starts anew and a text written does not', async () => {
  const w = world()
  const handle = await w.actions.stream({ user: 'ou_a' }, turn())
  const { messageId } = handle
  assert.deepEqual([w.streaming.has(messageId), w.streaming.has('om_other')], [true, false])
  w.desk.next('hold')
  const closing = handle.close()
  await settle()
  assert.equal(w.streaming.has(messageId), true, 'until Feishu takes the close')
  w.desk.release()
  await closing
  assert.equal(w.streaming.has(messageId), false)
  const left = await w.actions.stream({ user: 'ou_a' }, turn())
  await walk(w.clock, STREAMING_MS / 2)
  const later = await w.actions.stream({ user: 'ou_b' }, turn())
  await walk(w.clock, STREAMING_MS / 2 - 1)
  assert.deepEqual([w.streaming.has(left.messageId), w.streaming.has(later.messageId)], [true, true])
  await walk(w.clock, 1)
  assert.deepEqual([w.streaming.has(left.messageId), w.streaming.has(later.messageId)], [false, true])
  await later.write(turn({ a: 'a text alone' }))
  w.desk.next(refused(200850, 'card streaming timeout'))
  await left.write(turn({ a: 'again' }))
  await walk(w.clock, STREAMING_MS - 1)
  assert.deepEqual([w.streaming.has(left.messageId), w.streaming.has(later.messageId)], [true, false])
  await walk(w.clock, 1)
  assert.equal(w.streaming.has(left.messageId), false, '10 minutes from the turn on again')
  await left.write(edited(turn({ a: 'again' }), (elements) => [...elements, { tag: 'hr' }]))
  await walk(w.clock, STREAMING_MS - 1)
  assert.equal(w.streaming.has(left.messageId), true, 'a whole card, in streaming mode, counts as turning it on')
  assert.equal(STREAMING_MS, 600_000)
})

test("a close Feishu refuses rejects, and the card stays on the record; the record's entry of a card goes, and only its own, as it closes", async () => {
  const w = world()
  const one = await w.actions.stream({ user: 'ou_a' }, turn())
  const two = await w.actions.stream({ user: 'ou_a' }, turn())
  w.desk.next(refused(200750, 'The card entity has expired'))
  const error = await failure(one.close())
  assert.deepEqual([error.kind, error.code], ['permanent', 200750])
  assert.deepEqual([w.streaming.has(one.messageId), w.streaming.has(two.messageId)], [true, true])
  await one.close()
  assert.deepEqual([w.streaming.has(one.messageId), w.streaming.has(two.messageId)], [false, true])
})

test("a call Feishu refuses while a card callback's interaction holds the card (200810) goes again as a temporary failure does, each time with the next sequence: the caller sees the write done; refused through the retries, the close rejects transient, and the card stays on the record", async () => {
  const w = world()
  const handle = await streamed(w)
  const interaction = refused(200810, 'The card is in an ongoing interaction and cannot be updated')
  w.desk.next(interaction)
  const write = handle.write(turn({ a: 'A1' }))
  await walk(w.clock, (RETRY_MS[0] ?? 0) - 1)
  assert.equal(await by(write), 'pending')
  await walk(w.clock, 1)
  await write
  w.desk.next(...RETRY_MS.map(() => interaction), interaction)
  const close = failure(handle.close())
  for (const ms of RETRY_MS) await walk(w.clock, ms)
  const error = await close
  assert.deepEqual([error.kind, error.code], ['transient', undefined])
  assert.match(error.message, /错误码 200810.*重试 3 次后仍失败/)
  assert.deepEqual(writes(w.desk), [
    ['text', 'md_a', 'A1', 1],
    ['text', 'md_a', 'A1', 2],
    ...[3, 4, 5, 6].map((sequence) => ['mode', OFF, sequence]),
  ])
  assert.deepEqual(times(w.desk, w.start), [0, 1000, 1000, 2000, 4000, 8000])
  assert.equal(w.streaming.has(handle.messageId), true)
})

test("stopped, a stream's frames give up: one waiting rejects stopped; one whose call is out ends with that call, its next never sent, and rejects stopped; a write or a close after rejects stopped, and nothing more is sent", async () => {
  const w = world()
  const handle = await streamed(w)
  w.desk.next('hold')
  const out = handle.write(turn({ a: 'A1', b: 'B1' }))
  await settle()
  const waiting = handle.write(turn({ a: 'A12', b: 'B12' }))
  w.queue.stop()
  w.desk.release()
  const given = [out, waiting, handle.write(turn({ a: 'X' })), handle.close(), handle.close(turn())]
  for (const error of await Promise.all(given.map(failure)))
    assert.deepEqual([error.kind, error.message], ['stopped', '插件停下了，这个请求不再发'])
  await walk(w.clock, 60_000)
  assert.deepEqual(writes(w.desk), [['text', 'md_a', 'A1', 1]])
})

/** A request the desk took, by its method and path, for a check that only the expected ones went. */
function routeOf({ request }: { request: ApiRequest }): string {
  return `${request.method} ${request.path}`
}

test('a frame of a card the same as the one Feishu shows sends nothing and resolves; a close of it, only the turn off', async () => {
  const w = world()
  const handle = await streamed(w, turn({ a: 'same' }))
  await handle.write(turn({ a: 'same' }))
  assert.deepEqual(w.desk.taken.map(routeOf), [])
  await handle.close(turn({ a: 'same' }))
  assert.deepEqual(w.desk.taken.map(routeOf), [`PATCH ${CARDS_PATH}/card_1/settings`])
})
