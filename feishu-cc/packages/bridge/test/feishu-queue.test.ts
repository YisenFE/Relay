// The send queue and the `feishu` service's three actions that go through it (brief seam 1; spec §8.2, §8.8): Actions
// and SendQueue made directly on a fake open API port that answers as Feishu's messages API does (`Desk`,
// test/feishu-desk.ts) and the fake clock. What send, reply and patch send and resolve with; buckets, their rate
// and their one request out; rate limits; merge keys; priorities; uuids; failures; the stop; the direct calls beside
// a stopped bucket; and the frames of several requests the stream handle (ticket 28) is to queue. Nothing waits on the
// real clock.

import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { Actions } from '../src/plugins/feishu/actions.ts'
import {
  Api,
  type ApiRequest,
  type ApiResponse,
  type Judged,
  judgeJson,
  RATE_WAIT_MS,
  TOKEN_INVALID,
  TOKEN_PATH,
} from '../src/plugins/feishu/api.ts'
import { Attachments } from '../src/plugins/feishu/attachments.ts'
import { type Card, FeishuError, type Priority } from '../src/plugins/feishu/contract.ts'
import { MESSAGES_PATH, UUID_MAX } from '../src/plugins/feishu/messages.ts'
import { type Frame, MORE, RATE_SPAN_MS, RETRY_MS, SendQueue, Single, SUPERSEDED } from '../src/plugins/feishu/queue.ts'
import { Streaming } from '../src/plugins/feishu/stream.ts'
import { by, Desk, failure, settle, times, UPDATED, walk } from './feishu-desk.ts'
import { json } from './fixtures/open-api.ts'
import { APP_ID, FakeClock, scratch } from './helpers.ts'

const SECRET = 'fake-secret-5b9d03e1'

/** Actions and their queue on a desk and the fake clock; the attachment cache under `cacheDir`, never made unless used. */
function world(cacheDir = '/nonexistent/feishu') {
  const clock = new FakeClock()
  const desk = new Desk(clock)
  const queue = new SendQueue(new Api(desk.fake.port, APP_ID, SECRET, clock, () => undefined), clock)
  const attachments = new Attachments(cacheDir, clock, { write: () => undefined })
  const replied: { readonly messageId: string; readonly threadId: string }[] = []
  const actions = new Actions({
    queue,
    attachments,
    streaming: new Streaming(clock),
    replied: (message) => {
      replied.push(message)
    },
  })
  return { clock, desk, queue, actions, replied, start: clock.now() }
}

/** A card whose `n` tells it apart. */
function card(n: number): Card {
  return { schema: '2.0', config: { update_multi: true }, n }
}

test("send posts a message to a user by open_id or to a chat by chat_id, as text, a card as it is, or a file by its key, with the token as a bearer; it resolves with Feishu's message ID and chat ID", async () => {
  const { desk, actions } = world()
  const sent = card(1)
  assert.deepEqual(await actions.send({ user: 'ou_a' }, { text: 'hello' }, { uuid: 'u-1' }), {
    messageId: 'om_1',
    chatId: 'oc_a',
  })
  assert.deepEqual(await actions.send({ chat: 'oc_g' }, { card: sent }, { uuid: 'u-2' }), {
    messageId: 'om_2',
    chatId: 'oc_g',
  })
  assert.deepEqual(await actions.send({ user: 'ou_a' }, { file: 'file_v3_1' }, { uuid: 'u-3' }), {
    messageId: 'om_3',
    chatId: 'oc_a',
  })
  assert.deepEqual(
    desk.taken.map(({ request, body }) => [request.method, request.path, request.headers['content-type'], body]),
    [
      [
        'POST',
        `${MESSAGES_PATH}?receive_id_type=open_id`,
        'application/json; charset=utf-8',
        { receive_id: 'ou_a', msg_type: 'text', content: '{"text":"hello"}', uuid: 'u-1' },
      ],
      [
        'POST',
        `${MESSAGES_PATH}?receive_id_type=chat_id`,
        'application/json; charset=utf-8',
        { receive_id: 'oc_g', msg_type: 'interactive', content: JSON.stringify(sent), uuid: 'u-2' },
      ],
      [
        'POST',
        `${MESSAGES_PATH}?receive_id_type=open_id`,
        'application/json; charset=utf-8',
        { receive_id: 'ou_a', msg_type: 'file', content: '{"file_key":"file_v3_1"}', uuid: 'u-3' },
      ],
    ],
  )
  assert.deepEqual(
    desk.taken.map(({ request }) => request.headers['authorization']),
    ['Bearer t-1', 'Bearer t-1', 'Bearer t-1'],
  )
})

test("reply posts to the message's reply endpoint: with inThread, reply_in_thread true, resolving with the topic's ID, and told as put there; without, reply_in_thread false, no topic, and nothing told", async () => {
  const { desk, actions, replied } = world()
  assert.deepEqual(await actions.reply('om_root', 'oc_a', { text: 'first' }, { inThread: true, uuid: 'u-1' }), {
    messageId: 'om_1',
    chatId: 'oc_r',
    threadId: 'omt_1',
  })
  assert.deepEqual(await actions.reply('om_root', 'oc_a', { file: 'file_v3_1' }, { uuid: 'u-2' }), {
    messageId: 'om_2',
    chatId: 'oc_r',
    threadId: null,
  })
  assert.deepEqual(
    desk.taken.map(({ request, body }) => [request.method, request.path, body]),
    [
      [
        'POST',
        `${MESSAGES_PATH}/om_root/reply`,
        { msg_type: 'text', content: '{"text":"first"}', reply_in_thread: true, uuid: 'u-1' },
      ],
      [
        'POST',
        `${MESSAGES_PATH}/om_root/reply`,
        { msg_type: 'file', content: '{"file_key":"file_v3_1"}', reply_in_thread: false, uuid: 'u-2' },
      ],
    ],
  )
  assert.deepEqual(replied, [{ messageId: 'om_1', threadId: 'omt_1' }])
})

test('patch puts a card in place with a PATCH of the message, its content the card as JSON and no uuid; it resolves sent', async () => {
  const { desk, actions } = world()
  assert.equal(await actions.patch('om_1', card(7)), 'sent')
  assert.deepEqual(
    desk.taken.map(({ request, body }) => [request.method, request.path, request.headers['content-type'], body]),
    [['PATCH', `${MESSAGES_PATH}/om_1`, 'application/json; charset=utf-8', { content: JSON.stringify(card(7)) }]],
  )
})

test('a bucket sends at most 5 a second: of ten messages to one user, the sixth to the tenth go a second after the first five, in order, while another user gets his at once', async () => {
  const { clock, desk, actions, start } = world()
  const sends = Array.from({ length: 10 }, (_, i) => actions.send({ user: 'ou_a' }, { text: String(i) }))
  await settle()
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0])
  assert.deepEqual(await actions.send({ user: 'ou_b' }, { text: 'b' }), { messageId: 'om_6', chatId: 'oc_b' })
  await walk(clock, RATE_SPAN_MS - 1)
  assert.equal(desk.taken.length, 6, 'not a millisecond before the second is up')
  await walk(clock, 1)
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0, 0, 1000, 1000, 1000, 1000, 1000])
  assert.deepEqual(desk.said(), ['0', '1', '2', '3', '4', 'b', '5', '6', '7', '8', '9'])
  assert.equal((await Promise.all(sends)).length, 10)
  const two = world()
  await Promise.all(
    Array.from({ length: 10 }, (_, i) => two.actions.send({ user: i % 2 === 0 ? 'ou_a' : 'ou_b' }, { text: 'x' })),
  )
  assert.deepEqual(times(two.desk, two.start), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 'two users: five each, at once')
  assert.equal(RATE_SPAN_MS, 1000)
})

test('a request answered 99991663 goes again with a new token as its bucket allows, the send counted against the rate: the first of five to one user goes again at once as the second send, and the fifth a second later', async () => {
  const { clock, desk, actions, start } = world()
  desk.next(json({ code: TOKEN_INVALID, msg: 'Invalid access token' }, 400))
  const sends = Array.from({ length: 5 }, (_, i) => actions.send({ user: 'ou_a' }, { text: String(i) }))
  await settle()
  await settle()
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0])
  assert.deepEqual(desk.said(), ['0', '0', '1', '2', '3'])
  await walk(clock, RATE_SPAN_MS - 1)
  assert.equal(desk.taken.length, 5, 'six in a second would be one too many')
  await walk(clock, 1)
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0, 1000])
  assert.equal((await Promise.all(sends)).length, 5)
  assert.equal(desk.fake.tokens(), 2)
})

test("reply goes in the bucket of the chat it names, with what is sent to that chat by chat_id: of six, the sixth waits for the second; another chat's go at once", async () => {
  const { clock, desk, actions, start } = world()
  const queued = [
    ...Array.from({ length: 3 }, (_, i) => actions.reply('om_root', 'oc_a', { text: `r${String(i)}` })),
    ...Array.from({ length: 3 }, (_, i) => actions.send({ chat: 'oc_a' }, { text: `s${String(i)}` })),
  ]
  await settle()
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0])
  await actions.reply('om_root', 'oc_b', { text: 'other' })
  await walk(clock, RATE_SPAN_MS)
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0, 0, 1000])
  assert.deepEqual(desk.said(), ['r0', 'r1', 'r2', 's0', 's1', 'other', 's2'])
  await Promise.all(queued)
})

test("patch goes in its message's bucket: five patches of a message, each sent before the next, go at once and the sixth a second later; another message's go at once", async () => {
  const { clock, desk, actions, start } = world()
  for (let n = 0; n < 5; n += 1) assert.equal(await actions.patch('om_1', card(n)), 'sent')
  const sixth = actions.patch('om_1', card(5))
  await settle()
  assert.equal(await actions.patch('om_2', card(9)), 'sent')
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0, 0])
  await walk(clock, RATE_SPAN_MS - 1)
  assert.equal(await by(sixth), 'pending')
  await walk(clock, 1)
  assert.equal(await sixth, 'sent')
  assert.deepEqual(desk.said(), [0, 1, 2, 3, 4, 9, 5])
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0, 0, 1000])
})

test("once a message to a user comes back with its chat's ID, that chat's requests are the user's: they go in the user's bucket once the chat's own bucket has nothing left to keep in order", async () => {
  const { clock, desk, actions, start } = world()
  await Promise.all(Array.from({ length: 5 }, () => actions.reply('om_root', 'oc_a', { text: 'r' })))
  await actions.send({ user: 'ou_a' }, { text: 'to the user' })
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0, 0], 'before it came back, two buckets')
  await walk(clock, 500)
  const late = actions.reply('om_root', 'oc_a', { text: 'late' })
  await settle()
  assert.equal(desk.taken.length, 6, "the chat's bucket still counts its five: the reply waits for it")
  await walk(clock, 500)
  await late
  assert.deepEqual(times(desk, start).slice(6), [1000])
  await walk(clock, 500)
  await Promise.all(Array.from({ length: 5 }, () => actions.send({ user: 'ou_a' }, { text: 'busy' })))
  await walk(clock, 500)
  const shared = actions.reply('om_root', 'oc_a', { text: 'shared' })
  await settle()
  assert.equal(
    await by(shared),
    'pending',
    "a second after the chat's last send, the reply is the user's, whose five are this second's",
  )
  await walk(clock, 500)
  await shared
  assert.deepEqual(times(desk, start).slice(7), [1500, 1500, 1500, 1500, 1500, 2500])
})

test('a rate limit stops its bucket alone, for the seconds of x-ogw-ratelimit-reset or 1 s without: HTTP 429, and 99991400 or 230020 whatever the status; another bucket goes on, and the caller sees only the answer', async () => {
  const limits: [ApiResponse, number][] = [
    [json({ code: 99991400, msg: 'request trigger frequency limit' }, 429, { 'x-ogw-ratelimit-reset': '2' }), 2000],
    [json({ msg: 'too many' }, 429), 1000],
    [json({ code: 99991400, msg: 'request trigger frequency limit' }), 1000],
    [
      json({ code: 230020, msg: 'This operation triggers the frequency limit.' }, 400, {
        'x-ogw-ratelimit-reset': '3',
      }),
      3000,
    ],
  ]
  for (const [limit, ms] of limits) {
    const { clock, desk, actions, start } = world()
    desk.next(limit)
    const first = actions.send({ user: 'ou_a' }, { text: 'a1' })
    const second = actions.send({ user: 'ou_a' }, { text: 'a2' })
    await settle()
    await actions.send({ user: 'ou_b' }, { text: 'b' })
    await walk(clock, ms - 1)
    assert.deepEqual(desk.said(), ['a1', 'b'], `${String(ms)} ms: stopped until then`)
    await walk(clock, 1)
    assert.deepEqual(desk.said(), ['a1', 'b', 'a1', 'a2'])
    assert.deepEqual(times(desk, start), [0, 0, ms, ms])
    assert.deepEqual(
      [await first, await second],
      [
        { messageId: 'om_3', chatId: 'oc_a' },
        { messageId: 'om_4', chatId: 'oc_a' },
      ],
    )
  }
})

test('while a rate limit stops a bucket, nothing of it goes, a P0 that comes meanwhile neither; once the wait is over, the P0 goes first, then the one that hit the limit', async () => {
  const { clock, desk, actions, start } = world()
  desk.next(json({ code: 99991400 }, 429, { 'x-ogw-ratelimit-reset': '2' }))
  const limited = actions.send({ user: 'ou_a' }, { text: 'p1' })
  await settle()
  const urgent = actions.send({ user: 'ou_a' }, { text: 'p0' }, { priority: 'P0' })
  await walk(clock, 1999)
  assert.deepEqual(desk.said(), ['p1'])
  await walk(clock, 1)
  await Promise.all([limited, urgent])
  assert.deepEqual(
    [desk.said(), times(desk, start)],
    [
      ['p1', 'p0', 'p1'],
      [0, 2000, 2000],
    ],
  )
})

test("a rate limit on fetching the token for a queued request stops that request's bucket as one on the request would: it goes once the wait is over", async () => {
  const { clock, desk, actions, start } = world()
  const answer = desk.fake.answer
  desk.fake.answer = (request) =>
    request.path === TOKEN_PATH && desk.fake.tokens() === 1
      ? json({ code: 99991400, msg: 'request trigger frequency limit' })
      : answer(request)
  const limited = actions.send({ user: 'ou_a' }, { text: 'a' })
  await walk(clock, RATE_WAIT_MS - 1)
  assert.deepEqual([desk.fake.tokens(), desk.taken.length], [1, 0])
  await walk(clock, 1)
  assert.deepEqual(await limited, { messageId: 'om_1', chatId: 'oc_a' })
  assert.deepEqual([desk.fake.tokens(), times(desk, start)], [2, [RATE_WAIT_MS]])
})

test('patches of a message merge by its merge key: of three that wait, only the last is sent and the first two resolve superseded; frames of other keys, out or waiting, go as they came', async () => {
  const { clock, desk, actions } = world()
  desk.next('hold')
  const out = actions.patch('om_1', card(0), { coalesce: 'header' })
  await settle()
  const waiting = actions.patch('om_1', card(9), { coalesce: 'footer' })
  const merged = [1, 2, 3].map((n) => actions.patch('om_1', card(n)))
  assert.deepEqual(
    [await merged[0], await merged[1], await by(merged[2] ?? out)],
    ['superseded', 'superseded', 'pending'],
  )
  desk.release()
  await walk(clock, 0)
  assert.deepEqual([await out, await waiting, await merged[2]], ['sent', 'sent', 'sent'])
  assert.deepEqual(desk.said(), [0, 9, 3])
})

test('a frame that a rate limit holds back, 230020, is replaced by a newer frame of its key: it resolves superseded at once, and only the newer is sent once the bucket may send', async () => {
  const { clock, desk, actions, start } = world()
  desk.next(json({ code: 230020, msg: 'This operation triggers the frequency limit.' }, 400))
  const first = actions.patch('om_1', card(1))
  await settle()
  const second = actions.patch('om_1', card(2))
  assert.equal(await first, 'superseded')
  await walk(clock, 999)
  assert.equal(await by(second), 'pending')
  await walk(clock, 1)
  assert.equal(await second, 'sent')
  assert.deepEqual(
    [desk.said(), times(desk, start)],
    [
      [1, 2],
      [0, 1000],
    ],
  )
})

test('a bucket has one request out at a time: while the first is unanswered the second is not sent, however long, and another bucket goes on; the second goes once the first comes back', async () => {
  const { clock, desk, actions, start } = world()
  desk.next('hold')
  const first = actions.send({ user: 'ou_a' }, { text: 'a1' })
  await walk(clock, 9000)
  const second = actions.send({ user: 'ou_a' }, { text: 'a2' })
  await settle()
  assert.deepEqual(desk.said(), ['a1'])
  await actions.send({ user: 'ou_b' }, { text: 'b' })
  assert.equal(await by(second), 'pending')
  desk.release()
  assert.deepEqual(
    [await first, await second],
    [
      { messageId: 'om_1', chatId: 'oc_a' },
      { messageId: 'om_3', chatId: 'oc_a' },
    ],
  )
  assert.deepEqual(
    [desk.said(), times(desk, start)],
    [
      ['a1', 'b', 'a2'],
      [0, 9000, 9000],
    ],
  )
})

test('a request waiting for its retry keeps its place: a later P1 or P2 of its bucket waits behind it, a later P0 goes first', async () => {
  const { clock, desk, actions, start } = world()
  desk.next(json({}, 500))
  const waiting = actions.send({ user: 'ou_a' }, { text: 'a' })
  await settle()
  const later = [
    actions.send({ user: 'ou_a' }, { text: 'b' }),
    actions.send({ user: 'ou_a' }, { text: 'c' }, { priority: 'P2' }),
  ]
  await settle()
  assert.deepEqual(desk.said(), ['a'])
  await actions.send({ user: 'ou_a' }, { text: 'z' }, { priority: 'P0' })
  await walk(clock, RETRY_MS[0] ?? 0)
  await Promise.all([waiting, ...later])
  assert.deepEqual(
    [desk.said(), times(desk, start)],
    [
      ['a', 'z', 'a', 'b', 'c'],
      [0, 0, 1000, 1000, 1000],
    ],
  )
})

test('a newer frame of its key replaces a frame waiting for its retry: the old resolves superseded at once, only the newer is sent, and the old is not tried again', async () => {
  const { clock, desk, actions, start } = world()
  desk.next(json({}, 503))
  const old = actions.patch('om_1', card(1))
  await settle()
  const newer = actions.patch('om_1', card(2))
  assert.deepEqual([await old, await newer], ['superseded', 'sent'])
  await walk(clock, 60_000)
  assert.deepEqual(
    [desk.said(), times(desk, start)],
    [
      [1, 2],
      [0, 0],
    ],
  )
})

test('a frame of a merge key that comes back to be retried, or to wait out a rate limit, is replaced only by a newer frame of its own key: alone, or beside a frame of another key, it goes again in its place and is sent', async () => {
  const { clock, desk, actions, start } = world()
  desk.next('hold', 'hold')
  const retried = actions.patch('om_1', card(1))
  const limited = actions.patch('om_2', card(2))
  await settle()
  const beside = actions.patch('om_2', card(3), { coalesce: 'other' })
  desk.release(json({}, 500))
  desk.release(json({ code: 230020, msg: 'This operation triggers the frequency limit.' }, 400))
  await walk(clock, 1000)
  assert.deepEqual([await retried, await limited, await beside], ['sent', 'sent', 'sent'])
  assert.deepEqual(
    [desk.said(), times(desk, start)],
    [
      [1, 2, 1, 2, 3],
      [0, 0, 1000, 1000, 1000],
    ],
  )
})

test('a frame whose request is out is not called back: a newer frame of its key waits for its answer and goes after it, so the newer is the card that stays; one that comes back to be retried, or to go again with a new token, is replaced by the newer at once', async () => {
  const { clock, desk, actions } = world()
  desk.next('hold')
  const old = actions.patch('om_1', card(1))
  const newer = actions.patch('om_1', card(2))
  await settle()
  assert.deepEqual(desk.said(), [1])
  desk.release()
  assert.deepEqual([await old, await newer], ['sent', 'sent'])
  assert.deepEqual(desk.said(), [1, 2])
  const again = world()
  again.desk.next('hold')
  const retried = again.actions.patch('om_1', card(1))
  const latest = again.actions.patch('om_1', card(2))
  await settle()
  again.desk.release(json({}, 502))
  assert.deepEqual([await retried, await latest], ['superseded', 'sent'])
  await walk(again.clock, 60_000)
  assert.deepEqual(
    [again.desk.said(), times(again.desk, again.start)],
    [
      [1, 2],
      [0, 0],
    ],
  )
  assert.equal(clock.pending(), 0)
  const renewed = world()
  renewed.desk.next('hold')
  const stale = renewed.actions.patch('om_1', card(1))
  const fresh = renewed.actions.patch('om_1', card(2))
  await settle()
  renewed.desk.release(json({ code: TOKEN_INVALID, msg: 'Invalid access token' }, 400))
  assert.deepEqual([await stale, await fresh], ['superseded', 'sent'], 'so is one whose token was invalid')
  assert.deepEqual(renewed.desk.said(), [1, 2])
})

test('in a bucket, P0 goes before P1 and P1 before P2, each priority in the order its requests came; a request with no priority is P1', async () => {
  const { clock, desk, actions } = world()
  desk.next('hold')
  const out = actions.send({ user: 'ou_a' }, { text: 'out' })
  const queued: [string, Priority | undefined][] = [
    ['a', 'P2'],
    ['b', 'P1'],
    ['c', 'P0'],
    ['d', undefined],
    ['e', 'P0'],
    ['f', 'P2'],
  ]
  const sends = queued.map(([text, priority]) =>
    actions.send({ user: 'ou_a' }, { text }, priority === undefined ? {} : { priority }),
  )
  await settle()
  desk.release()
  await walk(clock, RATE_SPAN_MS)
  await Promise.all([out, ...sends])
  assert.deepEqual(desk.said(), ['out', 'c', 'e', 'b', 'd', 'a', 'f'])
})

test("send and reply carry a uuid: the caller's as it is, else a random one, another each call, the same through a retry; one over 50 characters is a TypeError before any request; patch carries none, and a message ID that is not one name of a path is a TypeError", async () => {
  const { clock, desk, actions } = world()
  const fifty = 'u'.repeat(UUID_MAX)
  await actions.send({ user: 'ou_a' }, { text: 'given' }, { uuid: fifty })
  await actions.send({ user: 'ou_a' }, { text: 'random' })
  await actions.reply('om_root', 'oc_a', { text: 'random' })
  desk.next(json({}, 500))
  const retried = actions.reply('om_root', 'oc_a', { text: 'retried' }, { inThread: true })
  await walk(clock, RETRY_MS[0] ?? 0)
  await retried
  const uuids = desk.taken.map(({ body }) => body['uuid'])
  assert.equal(uuids[0], fifty)
  for (const uuid of uuids.slice(1))
    assert.match(String(uuid), /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  assert.equal(new Set(uuids.slice(1, 4)).size, 3, 'a random one each call')
  assert.equal(uuids[3], uuids[4], 'the same through the retry')
  const longer = `${fifty}x`
  await assert.rejects(actions.send({ user: 'ou_a' }, { text: 'x' }, { uuid: longer }), {
    name: 'TypeError',
    message: `send: a uuid longer than 50 characters: ${longer}`,
  })
  await assert.rejects(actions.reply('om_root', 'oc_a', { text: 'x' }, { uuid: longer }), {
    name: 'TypeError',
    message: `reply: a uuid longer than 50 characters: ${longer}`,
  })
  await assert.rejects(actions.reply('om_1/../x', 'oc_a', { text: 'x' }), {
    name: 'TypeError',
    message: 'reply: not a Feishu message ID: om_1/../x',
  })
  await assert.rejects(actions.patch('om_1?x', card(1)), {
    name: 'TypeError',
    message: 'patch: not a Feishu message ID: om_1?x',
  })
  assert.equal(desk.taken.length, 5, 'nothing sent for any of them')
  await actions.patch('om_1', card(1))
  assert.deepEqual(Object.keys(desk.taken[5]?.body ?? {}), ['content'])
  assert.equal(UUID_MAX, 50)
})

test('a queued request that fails for now is retried 1, 2 and 4 s apart, and the fourth failure rejects, transient, saying why; one that clears on a retry is just the answer', async () => {
  const { clock, desk, actions, start } = world()
  desk.next(json({}, 500), new FeishuError('transient', '飞书 10 秒没有回答'), json({}, 503), json({ code: 1 }, 502))
  const failed = failure(actions.send({ user: 'ou_a' }, { text: 'a' }))
  for (const ms of RETRY_MS) {
    await walk(clock, ms - 1)
    const before = desk.taken.length
    await walk(clock, 1)
    assert.equal(desk.taken.length, before + 1, `retried ${String(ms)} ms on`)
  }
  const error = await failed
  assert.deepEqual(
    [error.kind, error.code, error.message],
    ['transient', undefined, '飞书回了 HTTP 502，重试 3 次后仍失败'],
  )
  await walk(clock, 60_000)
  assert.deepEqual(times(desk, start), [0, 1000, 3000, 7000])
  assert.deepEqual(RETRY_MS, [1000, 2000, 4000])
  const cleared = world()
  cleared.desk.next(new FeishuError('transient', '连不上飞书：connect ECONNREFUSED 127.0.0.1:443'))
  const sent = cleared.actions.send({ user: 'ou_a' }, { text: 'a' })
  await walk(cleared.clock, 1000)
  assert.deepEqual(await sent, { messageId: 'om_2', chatId: 'oc_a' })
})

test('Feishu refusing a queued request rejects it at once, never retried: permanent with its code; streaming for a card that is streaming (200810); permanent for an answer without the message ID, and for a token still invalid once fetched again', async () => {
  const cases: [string, (actions: Actions) => Promise<unknown>, ApiResponse[], string, number | undefined, string][] = [
    [
      'send',
      (actions) => actions.send({ chat: 'oc_g' }, { text: 'x' }),
      [json({ code: 230002, msg: 'The bot can not be outside the group.' }, 400)],
      'permanent',
      230002,
      '飞书拒绝了请求：错误码 230002（The bot can not be outside the group.）',
    ],
    [
      'patch',
      (actions) => actions.patch('om_1', card(1)),
      [json({ code: 200810, msg: 'card is streaming' }, 400)],
      'streaming',
      200810,
      '飞书拒绝了请求：错误码 200810（card is streaming）',
    ],
    [
      'send',
      (actions) => actions.send({ user: 'ou_a' }, { text: 'x' }),
      [json({ code: 0, data: { chat_id: 'oc_a' } })],
      'permanent',
      undefined,
      '飞书的回答里没有 message_id',
    ],
    [
      'reply',
      (actions) => actions.reply('om_root', 'oc_a', { text: 'x' }),
      [json({ code: 0 })],
      'permanent',
      undefined,
      '飞书的回答里没有 message_id',
    ],
    [
      'reply',
      (actions) => actions.reply('om_root', 'oc_a', { text: 'x' }),
      [json({ code: TOKEN_INVALID, msg: 'Invalid access token' }, 400), json({ code: TOKEN_INVALID }, 400)],
      'permanent',
      TOKEN_INVALID,
      '访问令牌无效：重取之后飞书仍回错误码 99991663',
    ],
  ]
  for (const [action, act, answers, kind, code, message] of cases) {
    const { clock, desk, actions } = world()
    desk.next(...answers)
    const error = await failure(act(actions))
    assert.deepEqual([error.kind, error.code, error.message], [kind, code, message], action)
    await walk(clock, 60_000)
    assert.equal(desk.taken.length, answers.length, `${action}: not tried again`)
  }
})

test("stopped, the queue gives up what it has not sent: what waits its turn, its retry or its bucket's rate limit rejects stopped; the request out settles as it comes back, never tried again; what comes after is refused; nothing is sent again", async () => {
  const { clock, desk, queue, actions } = world()
  desk.next('hold', json({}, 500), json({ code: 99991400 }, 429, { 'x-ogw-ratelimit-reset': '5' }), 'hold')
  const out = actions.send({ user: 'ou_a' }, { text: 'out' })
  const behind = actions.send({ user: 'ou_a' }, { text: 'behind' })
  const retrying = actions.send({ user: 'ou_b' }, { text: 'retrying' })
  const limited = actions.patch('om_1', card(1))
  const failing = actions.reply('om_root', 'oc_c', { text: 'failing' })
  await settle()
  assert.equal(clock.pending(), 2, 'a retry and a rate limit wait')
  queue.stop()
  for (const given of [behind, retrying, limited]) {
    const error = await failure(given)
    assert.deepEqual([error.kind, error.code, error.message], ['stopped', undefined, '插件停下了，这个请求不再发'])
  }
  assert.equal(clock.pending(), 0, 'their timers are gone')
  assert.equal((await failure(actions.send({ user: 'ou_d' }, { text: 'after' }))).kind, 'stopped')
  desk.release()
  assert.deepEqual(await out, { messageId: 'om_1', chatId: 'oc_a' }, 'the request out came back answered')
  desk.release(json({}, 500))
  assert.equal((await failure(failing)).kind, 'stopped', 'out when it stopped, and come back to be retried')
  await walk(clock, 60_000)
  assert.deepEqual(desk.said(), ['out', 'retrying', 1, 'failing'])
})

test('while a bucket waits out a rate limit, history and download, which are not queued, go at once', async (t) => {
  const dir = scratch(t, '')
  const { desk, actions } = world(join(dir, 'cache', 'feishu'))
  desk.next(json({ code: 99991400 }, 429, { 'x-ogw-ratelimit-reset': '5' }))
  const limited = actions.send({ user: 'ou_a' }, { text: 'a' })
  await settle()
  assert.deepEqual(await actions.history({ thread: 'omt_1' }), { messages: [], cursor: null })
  desk.next({ status: 200, headers: { 'content-type': 'image/png' }, body: new Uint8Array([1]) })
  assert.equal(
    await actions.download('om_1', 'img_v3_1', 'image'),
    join(dir, 'cache', 'feishu', 'attachments', 'om_1', 'img_v3_1.png'),
  )
  assert.equal(await by(limited), 'pending')
  assert.deepEqual(
    desk.taken.map(({ request }) => request.method),
    ['POST', 'GET', 'GET'],
  )
})

/** A frame of `count` requests, each answered MORE until the last, its value then `done`; holding its bucket. */
class Calls implements Frame<string> {
  readonly holds = true
  private readonly count: number
  private readonly name: string
  private sent: number

  constructor(name: string, count: number) {
    this.name = name
    this.count = count
    this.sent = 0
  }

  async attempt(api: Api): Promise<Judged<string | typeof MORE>> {
    const n = this.sent + 1
    const verdict = await api.attempt(cardRequest(`${this.name}${String(n)}`), judgeJson)
    if (verdict.kind !== 'answer') return verdict
    this.sent = n
    return { kind: 'answer', value: n < this.count ? MORE : `${this.name} done` }
  }
}

/** A request of a card whose `n` is `name`, as the desk reads a patch. */
function cardRequest(name: string): ApiRequest {
  return {
    method: 'PATCH',
    path: `/cards/${name}`,
    headers: {},
    body: JSON.stringify({ content: JSON.stringify({ n: name }) }),
  }
}

/** A frame of one request of a card, as the stream handle's would be, its card's `n` the given name. */
function single(name: string): Single<string> {
  return new Single(cardRequest(name), (response) => {
    const judged = judgeJson(response)
    return judged.kind === 'answer' ? { kind: 'answer', value: `${name} done` } : judged
  })
}

test('a frame of several requests that holds its bucket sends them one after another, each with retries of its own, and nothing else of the bucket goes in between: not a P0, not a newer frame of its key, which waits for it instead of replacing it', async () => {
  const { clock, desk, queue, start } = world()
  const card = { bucket: 'card:x', rate: 10 }
  desk.next(json({}, 500), UPDATED, json({}, 500), json({}, 500), json({}, 500))
  const frame = queue.send(new Calls('f', 2), { ...card, priority: 'P2', coalesce: 'x' })
  await walk(clock, 1000)
  const urgent = queue.send(single('p0'), { ...card, priority: 'P0' })
  const newer = queue.send(single('newer'), { ...card, priority: 'P2', coalesce: 'x' })
  await settle()
  assert.deepEqual(desk.said(), ['f1', 'f1', 'f2'])
  for (const ms of RETRY_MS) await walk(clock, ms)
  assert.deepEqual([await frame, await urgent, await newer], ['f done', 'p0 done', 'newer done'])
  assert.deepEqual(desk.said(), ['f1', 'f1', 'f2', 'f2', 'f2', 'f2', 'p0', 'newer'])
  assert.deepEqual(times(desk, start), [0, 1000, 1000, 2000, 4000, 8000, 8000, 8000])
})

test("a bucket of another rate, 10 a second as a card entity's is to be: a frame of eleven requests sends ten at once and the eleventh a second later", async () => {
  const { clock, desk, queue, start } = world()
  const frame = queue.send(new Calls('c', 11), { bucket: 'card:y', rate: 10, priority: 'P2' })
  await walk(clock, RATE_SPAN_MS - 1)
  assert.equal(desk.taken.length, 10)
  await walk(clock, 1)
  assert.equal(await frame, 'c done')
  assert.deepEqual(times(desk, start), [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1000])
})

test('a frame the queue sends resolves SUPERSEDED when a newer frame of its merge key replaces it, so that its caller can follow the newer one', async () => {
  const { desk, queue } = world()
  desk.next('hold')
  const out = queue.send(single('out'), { bucket: 'card:z', rate: 10, priority: 'P2', coalesce: 'other' })
  const old = queue.send(single('old'), { bucket: 'card:z', rate: 10, priority: 'P2', coalesce: 'z' })
  const newer = queue.send(single('newer'), { bucket: 'card:z', rate: 10, priority: 'P2', coalesce: 'z' })
  assert.equal(await old, SUPERSEDED)
  await settle()
  desk.release()
  assert.deepEqual([await out, await newer], ['out done', 'newer done'])
})
