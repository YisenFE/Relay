// The real shell of the `feishu` plugin's long connection port (brief seam 2; spec §8.9 "测试"): sdkConnections, with
// the Feishu SDK at its pinned version, connected to the local fake Feishu (fake-feishu-ws.ts), never to Feishu. Each
// test opens its own fake and its own connections; when it ends, the connections are closed, what the SDK logged is
// checked to hold neither the App Secret nor the connection's ticket, the fake stops, and nothing may be left running
// (fakeFeishu). The fake reconnects the SDK at once (CLIENT_CONFIG), so no test waits for a reconnect's timer.

import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { inspect } from 'node:util'
import type { PluginLog } from '../src/host/contract.ts'
import { FEISHU_LIMITS, type SdkLimits, sdkConnections } from '../src/plugins/feishu/long-connection.ts'
import type {
  CardResponse,
  Connection,
  ConnectionFailure,
  ConnectionListener,
  EventHandler,
  FeishuEvent,
} from '../src/plugins/feishu/plugin.ts'
import { CLIENT_CONFIG, type FakeFeishu, fakeFeishu, TICKET } from './fake-feishu-ws.ts'
import sample from './fixtures/feishu-messages/01-text-main-chat.json' with { type: 'json' }
import { APP_ID, atEnd, sleep, until } from './helpers.ts'

/** The App Secret the tests connect with: what the SDK must never log. */
const SECRET = 'fake-app-secret-9d41c7'

/** A message from the user, as Feishu sent it (ticket 29's sample 01): an event the plugin handles. */
const MESSAGE = sample.payload

/** What the user wrote in MESSAGE, which the log must not hold (spec §18). */
const WORDS = (JSON.parse(MESSAGE.event.message.content) as { text: string }).text

/** A click on a card button, as Feishu sends one over the long connection (research §5). */
const CLICK = {
  schema: '2.0',
  header: {
    event_id: 'fake_event_click',
    token: 'fake-verification-token',
    create_time: '1797439727111',
    event_type: 'card.action.trigger',
    tenant_key: 'fake_tenant_key',
    app_id: APP_ID,
  },
  event: {
    operator: { open_id: 'ou_fake_user' },
    token: 'fake-card-update-token',
    action: { tag: 'button', value: { action: 'pick', choice: 2 } },
    host: 'im_message',
    context: { open_message_id: 'om_fake_card', open_chat_id: 'oc_fake_p2p_chat' },
  },
}

/** An answer to a click: a toast, and a card in place of the one clicked (spec §8.7). */
const RESPONSE: CardResponse = {
  toast: { type: 'success', content: '已选第二项' },
  card: { type: 'raw', data: { schema: '2.0', body: { elements: [{ tag: 'markdown', content: '选了第二项' }] } } },
}

/** A listener that writes down, in order, what the connection told it; events and clicks go to the handlers given. */
function listening(
  handlers: {
    events?: Readonly<Record<string, EventHandler>>
    cardAction?: ConnectionListener['cardAction']
  } = {},
) {
  const heard: string[] = []
  const failures: ConnectionFailure[] = []
  const listener: ConnectionListener = {
    ready: () => {
      heard.push('ready')
    },
    dropped: () => {
      heard.push('dropped')
    },
    reconnected: () => {
      heard.push('reconnected')
    },
    failed: (failure) => {
      heard.push('failed')
      failures.push(failure)
    },
    events: handlers.events ?? {},
    cardAction: handlers.cardAction ?? (() => Promise.resolve(undefined)),
  }
  return { heard, failures, listener }
}

/** Handles messages by writing each down in `got`. */
function messagesInto(got: FeishuEvent[]): Readonly<Record<string, EventHandler>> {
  return {
    'im.message.receive_v1': (event) => {
      got.push(event)
      return Promise.resolve()
    },
  }
}

/**
 * A connection of the real shell to `feishu`, with APP_ID and SECRET, closed when the test ends; what the SDK logs goes
 * into `logged`, as the plugin's log takes its lines. Then the SDK must have logged into the log given, both its
 * dispatcher and its client (which says so when closed), and what it logged must hold neither the secret, nor the
 * connection's ticket, nor what the user wrote in a message it handed over.
 */
function connect(
  t: TestContext,
  feishu: FakeFeishu,
  listener: ConnectionListener,
  limits: SdkLimits = FEISHU_LIMITS,
  logged: unknown[] = [],
): Connection {
  const log: PluginLog = {
    write: (...line) => {
      logged.push(line)
    },
  }
  const connection = sdkConnections(feishu.domain, log, limits)({ appId: APP_ID, appSecret: SECRET }, listener)
  atEnd(t, () => {
    connection.close()
    const text = inspect(logged, { depth: null, maxArrayLength: null, maxStringLength: null })
    assert.match(text, /event-dispatch is ready/, 'the dispatcher logs through the logger given')
    assert.match(text, /ws client closed manually \(force\)/, 'the client logs through the logger given')
    assert.ok(!text.includes(SECRET), 'the SDK logged the App Secret')
    assert.ok(!text.includes(TICKET), "the SDK logged the connection's ticket")
    assert.ok(!text.includes(WORDS), 'the SDK logged what the user wrote')
  })
  return connection
}

/** An event as the SDK hands it to a handler, its own enumerable string keys only (it also keys the type by a symbol). */
function plain(event: FeishuEvent | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(event ?? {}))
}

/** What the SDK hands a handler for `payload`: its header and event merged, the event's fields winning. */
function merged(payload: { schema: string; header: object; event: object }): Record<string, unknown> {
  return { schema: payload.schema, ...payload.header, ...payload.event }
}

test('a connection reaches the network only once started: it asks the endpoint for an address with its App ID and App Secret, and is ready once its socket is open', async (t) => {
  const feishu = await fakeFeishu(t)
  const { heard, listener } = listening()
  const connection = connect(t, feishu, listener)
  await sleep(50)
  assert.equal(feishu.ws.requests.length, 0, 'nothing asked before start()')
  connection.start()
  await until(() => heard.length > 0)
  assert.deepEqual(heard, ['ready'])
  assert.deepEqual(feishu.ws.requests, [{ AppID: APP_ID, AppSecret: SECRET }])
  assert.equal(feishu.ws.open, 1)
})

test('an event goes to the handler of its type, merged as the SDK hands it over, and is answered once the handler settles: 200 when it fulfils, 500 when it rejects; a type with no handler is answered 200 and goes nowhere', async (t) => {
  const feishu = await fakeFeishu(t)
  const got: FeishuEvent[] = []
  const entered = Promise.withResolvers<undefined>()
  const settle = Promise.withResolvers<undefined>()
  let refuse = false
  const { heard, listener } = listening({
    events: {
      'im.message.receive_v1': async (event) => {
        got.push(event)
        entered.resolve(undefined)
        await settle.promise
        if (refuse) throw new Error('the core refused the call')
      },
    },
  })
  connect(t, feishu, listener).start()
  await until(() => heard.includes('ready'))

  const first = feishu.ws.push(MESSAGE)
  await entered.promise
  await sleep(100)
  assert.equal(first.answered(), false, 'no answer while the handler runs')
  settle.resolve(undefined)
  assert.deepEqual(await first.answer, { code: 200 })
  assert.deepEqual(plain(got[0]), merged(MESSAGE))

  refuse = true
  assert.deepEqual(await feishu.ws.push(MESSAGE).answer, { code: 500 })

  const recall = { ...MESSAGE, header: { ...MESSAGE.header, event_type: 'im.message.recalled_v1' } }
  assert.equal((await feishu.ws.push(recall).answer).code, 200)
  assert.equal(got.length, 2, 'the recall went to no handler')
})

test('a card callback goes to cardAction, merged as the SDK hands it over, and what that fulfils with is the answer: nothing for undefined, and 500 when it rejects', async (t) => {
  const feishu = await fakeFeishu(t)
  const got: FeishuEvent[] = []
  const outcomes: (CardResponse | undefined | Error)[] = [RESPONSE, undefined, new Error('the core refused the call')]
  const { heard, listener } = listening({
    cardAction: (action) => {
      got.push(action)
      const outcome = outcomes.shift()
      return outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome)
    },
  })
  connect(t, feishu, listener).start()
  await until(() => heard.includes('ready'))

  assert.deepEqual(await feishu.ws.push(CLICK).answer, { code: 200, data: RESPONSE })
  assert.deepEqual(plain(got[0]), merged(CLICK))
  assert.equal(plain(got[0])['token'], 'fake-card-update-token', "the token is the event's, the card's update token")
  assert.deepEqual(await feishu.ws.push(CLICK).answer, { code: 200 })
  assert.deepEqual(await feishu.ws.push(CLICK).answer, { code: 500 })
})

test('a connection that drops says so, and then that it is up again, the SDK having connected anew by itself; events come over the new connection', async (t) => {
  const feishu = await fakeFeishu(t)
  const got: FeishuEvent[] = []
  const { heard, listener } = listening({ events: messagesInto(got) })
  connect(t, feishu, listener).start()
  await until(() => heard.includes('ready'))

  feishu.ws.drop()
  await until(() => heard.includes('reconnected'))
  assert.deepEqual(heard, ['ready', 'dropped', 'reconnected'])
  assert.deepEqual(
    feishu.ws.links.map((link) => link.closed),
    [1006, undefined],
  )
  assert.equal(feishu.ws.requests.length, 2, 'the SDK asked the endpoint for an address again')
  assert.deepEqual(await feishu.ws.push(MESSAGE).answer, { code: 200 })
  assert.equal(got.length, 1)
})

test('the limits on Feishu: 30 s for a frame after each ping, under the 90 s between pings Feishu gives (ticket 34), and 15 s for the handshake', () => {
  assert.deepEqual(FEISHU_LIMITS, { pingTimeoutSec: 30, handshakeTimeoutMs: 15_000 })
  assert.ok(FEISHU_LIMITS.pingTimeoutSec < 90, 'the watchdog only works below the PingInterval')
})

test('a connection whose peer stops answering its pings is ended pingTimeout after a ping, and connected anew: dropped, then reconnected', async (t) => {
  const feishu = await fakeFeishu(t)
  feishu.ws.config = { ...CLIENT_CONFIG, PingInterval: 0.3 }
  const { heard, listener } = listening()
  connect(t, feishu, listener, { ...FEISHU_LIMITS, pingTimeoutSec: 0.2 }).start()
  await until(() => heard.includes('ready'))
  await sleep(700)
  assert.deepEqual(heard, ['ready'], 'pongs that come keep the connection')

  feishu.ws.silent = true
  await until(() => heard.includes('dropped'))
  assert.equal(feishu.ws.links[0]?.closed, 1006, 'the SDK ended the silent connection')
  feishu.ws.silent = false
  await until(() => heard.includes('reconnected'))
  assert.deepEqual(heard, ['ready', 'dropped', 'reconnected'])
})

test('a handshake that hangs is given up handshakeTimeoutMs on and tried again, before the first ready as after', async (t) => {
  const feishu = await fakeFeishu(t)
  feishu.ws.stall = true
  const { heard, listener } = listening()
  connect(t, feishu, listener, { ...FEISHU_LIMITS, handshakeTimeoutMs: 100 }).start()
  await until(() => feishu.ws.stalled.length >= 2)
  assert.equal(heard.length, 0, 'nothing is said of an attempt given up before the first ready')
  feishu.ws.stall = false
  await until(() => heard.includes('ready'))
  assert.equal(feishu.ws.links.length, 1)

  const before = feishu.ws.stalled.length
  feishu.ws.stall = true
  feishu.ws.drop()
  await until(() => feishu.ws.stalled.length > before)
  feishu.ws.stall = false
  await until(() => heard.includes('reconnected'))
  assert.deepEqual(
    heard,
    ['ready', 'dropped', 'reconnected'],
    'the hung handshake was given up: its socket is never answered',
  )
  assert.equal(feishu.ws.links.length, 2)
})

test('an endpoint that refuses with an error code fails the connection for good: failed, with the code and the SDK words, and no attempt after', async (t) => {
  const feishu = await fakeFeishu(t)
  feishu.ws.answer = { kind: 'code', code: 514, msg: 'auth failed' }
  const { heard, failures, listener } = listening()
  connect(t, feishu, listener).start()
  await until(() => heard.length > 0)
  assert.deepEqual(heard, ['failed'])
  assert.deepEqual(failures, [{ message: 'pullConnectConfig failed: code=514, msg=auth failed', code: 514 }])
  await sleep(200)
  assert.equal(feishu.ws.requests.length, 1, 'the SDK did not try again')
  assert.equal(feishu.ws.links.length, 0)
})

test("each connection logs through a logger that masks the App Secret it connects with: the SDK's line of an endpoint whose words carry it has it masked", async (t) => {
  const feishu = await fakeFeishu(t)
  feishu.ws.answer = { kind: 'code', code: 514, msg: `no app with the secret ${SECRET}` }
  const { heard, listener } = listening()
  const logged: unknown[] = []
  connect(t, feishu, listener, FEISHU_LIMITS, logged).start()
  await until(() => heard.length > 0)
  assert.deepEqual(logged.at(-1), [
    'error',
    'sdk.log',
    { detail: { text: '[ws] code: 514, no app with the secret ***' } },
  ])
  assert.ok(!inspect(logged, { depth: null }).includes(SECRET))
})

test('reconnects that run out fail the connection for good: dropped, then failed with the SDK words and no code', async (t) => {
  const feishu = await fakeFeishu(t)
  feishu.ws.config = { ...CLIENT_CONFIG, ReconnectCount: 1 }
  const { heard, failures, listener } = listening()
  connect(t, feishu, listener).start()
  await until(() => heard.includes('ready'))

  feishu.ws.answer = { kind: 'status', status: 500 }
  feishu.ws.drop()
  await until(() => heard.includes('failed'))
  assert.deepEqual(heard, ['ready', 'dropped', 'failed'])
  assert.deepEqual(failures, [{ message: 'WebSocket reconnect exhausted after 1 attempts' }])
  assert.equal(feishu.ws.requests.length, 2, 'one attempt after the drop')
})

test('close() ends the connection at once, with no closing handshake (1006), and nothing reconnects', async (t) => {
  const feishu = await fakeFeishu(t)
  const { heard, listener } = listening()
  const connection = connect(t, feishu, listener)
  connection.start()
  await until(() => heard.includes('ready'))

  connection.close()
  await until(() => feishu.ws.open === 0)
  assert.equal(feishu.ws.links[0]?.closed, 1006)
  await sleep(200)
  assert.equal(feishu.ws.requests.length, 1, 'no attempt to connect again')
  assert.equal(feishu.ws.links.length, 1)
  assert.deepEqual(heard, ['ready'])
})

test('close() while the first attempt is under way: the socket that attempt opens is thrown away once it does, and ready never comes', async (t) => {
  const feishu = await fakeFeishu(t)
  feishu.ws.answer = { kind: 'held' }
  const { heard, listener } = listening()
  const connection = connect(t, feishu, listener)
  connection.start()
  await until(() => feishu.ws.requests.length === 1)

  connection.close()
  feishu.ws.release()
  await until(() => feishu.ws.links.length === 1 && feishu.ws.open === 0)
  assert.equal(feishu.ws.links[0]?.closed, 1006)
  await sleep(100)
  assert.deepEqual(heard, [])
  assert.equal(feishu.ws.requests.length, 1)
})

test('a connection starts once: start() again, or after close(), does nothing, so no second connection is left behind', async (t) => {
  const feishu = await fakeFeishu(t)
  const { heard, listener } = listening()
  const connection = connect(t, feishu, listener)
  connection.start()
  connection.start()
  await until(() => heard.includes('ready'))
  await sleep(100)
  assert.deepEqual([feishu.ws.requests.length, feishu.ws.links.length], [1, 1], 'one attempt, one connection')

  connection.close()
  connection.start()
  await sleep(100)
  assert.deepEqual([feishu.ws.requests.length, feishu.ws.links.length, feishu.ws.open], [1, 1, 0])
  assert.deepEqual(heard, ['ready'])
})

test('each connection is an SDK instance of its own: two are up at once, and closing the older leaves the newer up, events coming to it alone', async (t) => {
  const feishu = await fakeFeishu(t)
  const toOlder: FeishuEvent[] = []
  const toNewer: FeishuEvent[] = []
  const older = listening({ events: messagesInto(toOlder) })
  const newer = listening({ events: messagesInto(toNewer) })
  const first = connect(t, feishu, older.listener)
  first.start()
  await until(() => older.heard.includes('ready'))
  connect(t, feishu, newer.listener).start()
  await until(() => newer.heard.includes('ready'))
  assert.equal(feishu.ws.open, 2)

  first.close()
  await until(() => feishu.ws.open === 1)
  assert.deepEqual(await feishu.ws.push(MESSAGE).answer, { code: 200 })
  assert.deepEqual([toOlder.length, toNewer.length], [0, 1])
  assert.deepEqual([older.heard, newer.heard], [['ready'], ['ready']])
})
