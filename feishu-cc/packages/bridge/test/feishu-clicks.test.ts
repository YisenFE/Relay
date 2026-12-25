// The `feishu` plugin's clicks (M5 ticket 31; spec §8.7): a card callback and a menu event as the long connection hands
// them over, to the core's entry and back. At the host seam (brief seam 1), in the world of feishu-world.ts: the
// `feishu` fixture on the fake long connection port of test/fixtures/connections.ts, the core real, and the buttons
// fixture of test/fixtures/feishu-click-plugins/ tapping card.action and menu.click; a test hands a click over through
// a fake connection and sees what the plugin answers. Then the real plugin, its shells against the local fake Feishu
// (brief seam 2), answering a card callback frame.

import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { fileURLToPath } from 'node:url'
import { KernelError } from '@excitedjs/dreamux-kernel'
import { CLICK_REPEAT_MS } from '../src/core/inbound.ts'
import type { CardAnswer, ToastKind } from '../src/host/contract.ts'
import { type ApiRequest, type ApiResponse, TOKEN_PATH } from '../src/plugins/feishu/api.ts'
import { CARDS_PATH } from '../src/plugins/feishu/cardkit.ts'
import {
  actionOf,
  ANSWER_WITHIN_MS,
  clickCard,
  MENU_EVENT,
  MENU_SEEN_MS,
  REFUSED,
  SEEN,
} from '../src/plugins/feishu/clicks.ts'
import { MESSAGES_PATH } from '../src/plugins/feishu/messages.ts'
import type { CardResponse, FeishuCtx, FeishuEvent, IntakeParts } from '../src/plugins/feishu/plugin.ts'
import { STREAMING_MS } from '../src/plugins/feishu/stream.ts'
import { fakeFeishu } from './fake-feishu-ws.ts'
import { settle } from './feishu-link.ts'
import { OTHER_APP, OTHER_SECRET, ROOT, SECRET, type Settings, world } from './feishu-world.ts'
import { BUTTON, buttons, MENU_KEY } from './fixtures/buttons.ts'
import { connections, type FakeConnection } from './fixtures/connections.ts'
import { bound } from './fixtures/feishu-user.ts'
import { probe } from './fixtures/intake.ts'
import { keychain } from './fixtures/keychain.ts'
import { granted, json, openApi } from './fixtures/open-api.ts'
import { realFeishu } from './fixtures/real-feishu.ts'
import { APP_ID, FakeClock, logLines, until } from './helpers.ts'

/** The root of the buttons fixture, which taps card.action and menu.click. */
const CLICK_ROOT = fileURLToPath(new URL('fixtures/feishu-click-plugins/', import.meta.url))
/** The root of the `feishu` plugin on its real shells. */
const REAL_ROOT = fileURLToPath(new URL('fixtures/feishu-real-plugins/', import.meta.url))

/** Who clicks: on the allowlist. */
const OPERATOR = 'ou_operator'
/** Who clicks too, not on the allowlist. */
const STRANGER = 'ou_stranger'
/** The message ID of the card clicked. */
const CARD = 'om_card'
/** A card in JSON 2.0, as a handler puts it in place of the one clicked. */
const NEW_CARD = { schema: '2.0', body: { elements: [{ tag: 'markdown', content: '选好了' }] } }

/** The settings of every test: the operator on the allowlist. */
const SETTINGS: Settings = { allowlist: [OPERATOR] }

/** What Feishu shows for the entry's own outcomes (spec §8.7). */
const DENIED: CardResponse = { toast: { type: 'error', content: '无权操作' } }
const EXPIRED: CardResponse = { toast: { type: 'warning', content: '这个按钮已失效' } }
const BROKE: CardResponse = { toast: { type: 'error', content: '出错了，详情记在日志里' } }
const WORKING: CardResponse = { toast: { type: 'info', content: '处理中…' } }

/** What a handler gives back that changes the card clicked, and the answers with and without that card. */
const CHOSEN: CardAnswer = { toast: { kind: 'success', text: '选好了' }, card: NEW_CARD }
const CHOSEN_CARD: CardResponse = {
  toast: { type: 'success', content: '选好了' },
  card: { type: 'raw', data: NEW_CARD },
}
const CHOSEN_TOAST: CardResponse = { toast: { type: 'success', content: '选好了' } }
/** A card a stream writes: its text element can be written alone, and NEW_CARD only whole. */
const WRITTEN = { schema: '2.0', body: { elements: [{ tag: 'markdown', element_id: 'md', content: '写着' }] } }

/**
 * A bridge on the `feishu` fixture and the buttons fixture, `settings` in its configuration (SETTINGS by default), the
 * secret of APP_ID in the keychain; started, its long connection up.
 */
async function clicking(t: TestContext, settings: Settings = SETTINGS) {
  const w = world(t, settings, [ROOT, CLICK_ROOT])
  keychain.put(APP_ID, SECRET)
  keychain.put(OTHER_APP, OTHER_SECRET)
  await w.start()
  const connection = connections.last()
  connection.ready()
  return { ...w, connection }
}

/**
 * A click on a button of value `value`, by `operator`, on the card CARD, as the SDK hands a card callback over: its
 * header and event merged into one object, the event's fields winning (research feishu-node-sdk §5).
 */
function callback(value: unknown, operator = OPERATOR): FeishuEvent {
  return {
    schema: '2.0',
    event_id: 'ev_card',
    token: 'card-update-token',
    create_time: '1797439727111',
    event_type: 'card.action.trigger',
    tenant_key: 'tenant',
    app_id: APP_ID,
    operator: { open_id: operator, union_id: 'on_operator', user_id: 'u_operator' },
    action: { tag: 'button', value },
    host: 'im_message',
    context: { open_message_id: CARD, open_chat_id: 'oc_p2p' },
  }
}

/**
 * A click on the menu item MENU_KEY, of event ID `id`, by `operator`, as the SDK hands the event over: merged as a card
 * callback is (the SDK's declaration of application.bot.menu_v6's handler, 1.78.0).
 */
function menuEvent(id: string, operator = OPERATOR): FeishuEvent {
  return {
    schema: '2.0',
    event_id: id,
    token: 'verification-token',
    create_time: '1797439727111',
    event_type: MENU_EVENT,
    tenant_key: 'tenant',
    app_id: APP_ID,
    operator: { operator_name: '用户', operator_id: { open_id: operator, union_id: 'on_x', user_id: 'u_x' } },
    event_key: MENU_KEY,
    timestamp: 1797439727,
  }
}

/** Clicks `value` by `operator` over `connection`, and resolves with the answer. */
function click(connection: FakeConnection, value: unknown, operator = OPERATOR): Promise<CardResponse | undefined> {
  return connection.listener.cardAction(callback(value, operator))
}

/** Hands a menu event of ID `id` by `operator` over `connection`, and resolves with 'answered', or the error. */
function menu(connection: FakeConnection, id: string, operator = OPERATOR): Promise<unknown> {
  return connection.deliver(MENU_EVENT, menuEvent(id, operator)).then(
    () => 'answered',
    (error: unknown) => error,
  )
}

function isStale(outcome: unknown): boolean {
  return outcome instanceof KernelError && outcome.code === 'STALE'
}

/**
 * Feishu's answer to what a stream sends, the message that shows its card being CARD: the token, the card entity
 * made, the message sent, and any call on the card entity taken.
 */
function streamAnswer(request: ApiRequest): ApiResponse {
  if (request.path === TOKEN_PATH) return granted('t-1')
  if (request.path === CARDS_PATH) return json({ code: 0, data: { card_id: 'card_1' } })
  if (request.path.startsWith(MESSAGES_PATH)) return json({ code: 0, data: { message_id: CARD, chat_id: 'oc_p2p' } })
  return json({ code: 0, data: {} })
}

/**
 * The actions the generation bound, through which a test streams the card CARD (Feishu answering as streamAnswer),
 * and the parts its intake was given, whose record of the cards that stream a test asks as the intake does.
 */
function streams() {
  openApi.answer = streamAnswer
  const actions = bound.feishu
  const parts = probe.parts
  assert.ok(actions && parts, "the generation's actions, and the parts its intake was given")
  return { actions, parts }
}

/** The details of the plugin's lines of `event` in the log at `file`, with their level. */
function lines(file: string, event: string): [unknown, unknown][] {
  return logLines(file)
    .filter((line) => line['event'] === event)
    .map((line) => [line['level'], line['detail']])
}

test('a click goes to inbound.click with the operator, the message ID of the card, the action named in the button’s value and the whole value as it came; the handler’s toast and card are answered as Feishu takes them', async (t) => {
  const w = await clicking(t)
  buttons.card = () => ({ toast: { kind: 'success', text: '选好了' }, card: NEW_CARD })
  const answer = await click(w.connection, { action: BUTTON, n: 1, pick: ['a', 'b'] })
  assert.deepEqual(buttons.clicks, [
    { operator: OPERATOR, cardId: CARD, action: BUTTON, value: { action: BUTTON, n: 1, pick: ['a', 'b'] } },
  ])
  assert.deepEqual(answer, {
    toast: { type: 'success', content: '选好了' },
    card: { type: 'raw', data: NEW_CARD },
  })
  assert.equal(w.clock.pending(ANSWER_WITHIN_MS), 0, 'no timer is left once the click was answered in time')
})

test('each kind of toast is Feishu’s type of that name; a toast alone, and a card alone, are answered so; {} is answered with nothing', async (t) => {
  const w = await clicking(t)
  const kinds: readonly ToastKind[] = ['info', 'success', 'warning', 'error']
  for (const kind of kinds) {
    buttons.card = () => ({ toast: { kind, text: `一条${kind}` } })
    assert.deepEqual(await click(w.connection, { action: BUTTON, kind }), {
      toast: { type: kind, content: `一条${kind}` },
    })
  }
  buttons.card = () => ({ card: NEW_CARD })
  assert.deepEqual(await click(w.connection, { action: BUTTON, card: true }), { card: { type: 'raw', data: NEW_CARD } })
  buttons.card = () => ({})
  assert.equal(await click(w.connection, { action: BUTTON, nothing: true }), undefined)
  assert.equal(buttons.clicks.length, 6)
})

test('a button value with no action, or with one that is not a string, still goes to the entry, by the empty name, which no handler taps: on the allowlist the button has expired, off it the click is refused', async (t) => {
  const w = await clicking(t)
  for (const value of [{ n: 1 }, { action: 2 }]) {
    assert.deepEqual(await click(w.connection, value), EXPIRED)
    assert.deepEqual(await click(w.connection, value, STRANGER), DENIED)
  }
  assert.deepEqual(buttons.clicks, [], 'the handler of a named action is not called')
  assert.deepEqual(
    lines(w.logFile, 'inbound.click-refused'),
    [
      ['info', { cardId: CARD, operator: STRANGER }],
      ['info', { cardId: CARD, operator: STRANGER }],
    ],
    'the entry refused the stranger',
  )
  assert.deepEqual(actionOf(callback({ n: 1 })), { operator: OPERATOR, cardId: CARD, action: '', value: { n: 1 } })
  assert.deepEqual(actionOf(callback({ action: 2 })).action, '')
  const submitted = { ...callback({ action: 'x' }), action: { value: { action: 'x' }, form_value: { dir: '/w' } } }
  assert.deepEqual(actionOf(submitted).form, { dir: '/w' }, 'the fields of the form a button submits')
  assert.deepEqual(
    actionOf({ action: { tag: 'button' } }),
    { operator: '', cardId: '', action: '', value: null },
    'what a callback lacks reads as empty, its value as null',
  )
})

test('the entry’s outcomes: off the allowlist, refused; the same button again within 10 s, nothing, and handled again after; an action no handler taps, or a handler that returns undefined, expired; a handler that throws, broken, and logged', async (t) => {
  const w = await clicking(t)
  buttons.card = () => ({ toast: { kind: 'success', text: '好' } })
  assert.deepEqual(await click(w.connection, { action: BUTTON }, STRANGER), DENIED)
  assert.deepEqual(buttons.clicks, [], 'refused before card.action')
  const done = { toast: { type: 'success', content: '好' } }
  assert.deepEqual(await click(w.connection, { action: BUTTON }), done)
  await w.walk(CLICK_REPEAT_MS - 1)
  assert.equal(await click(w.connection, { action: BUTTON }), undefined, 'the first click was answered already')
  await w.walk(1)
  assert.deepEqual(await click(w.connection, { action: BUTTON }), done)
  assert.equal(buttons.clicks.length, 2)
  assert.deepEqual(await click(w.connection, { action: 'gone' }), EXPIRED)
  buttons.card = () => undefined
  assert.deepEqual(await click(w.connection, { action: BUTTON, returns: 'undefined' }), EXPIRED)
  buttons.card = () => {
    throw new Error('the handler broke')
  }
  assert.deepEqual(await click(w.connection, { action: BUTTON, throws: true }), BROKE)
  assert.deepEqual(lines(w.logFile, 'core.dispatch-failed'), [['error', { hook: 'card.action', key: BUTTON }]])
})

test('a handler that has not answered within 3 s: a millisecond before, the callback still waits; at 3 s it is answered 处理中…, and what the handler gives back later goes nowhere, logged, a throw as a failure', async (t) => {
  const w = await clicking(t)
  const held = Promise.withResolvers<CardAnswer>()
  buttons.card = () => held.promise
  let answered = false
  const answer = click(w.connection, { action: BUTTON }).finally(() => {
    answered = true
  })
  await until(() => buttons.clicks.length === 1)
  await w.walk(ANSWER_WITHIN_MS - 1)
  await settle()
  assert.equal(answered, false)
  await w.walk(1)
  assert.deepEqual(await answer, WORKING)
  assert.deepEqual(lines(w.logFile, 'card.late'), [])
  held.resolve({ toast: { kind: 'success', text: '晚了' }, card: NEW_CARD })
  await until(() => lines(w.logFile, 'card.late').length > 0)
  assert.deepEqual(lines(w.logFile, 'card.late'), [['warn', { cardId: CARD, action: BUTTON, outcome: 'handled' }]])
  const broken = Promise.withResolvers<CardAnswer>()
  buttons.card = () => broken.promise
  const second = click(w.connection, { action: BUTTON, again: true })
  await until(() => buttons.clicks.length === 2)
  await w.walk(ANSWER_WITHIN_MS)
  assert.deepEqual(await second, WORKING)
  broken.reject(new Error('the handler broke late'))
  await until(() => lines(w.logFile, 'card.late').length > 1)
  assert.deepEqual(lines(w.logFile, 'card.late')[1], ['warn', { cardId: CARD, action: BUTTON, outcome: 'failed' }])
})

test('a click and a menu event go to the entry before anything is awaited: by the time the handler gives back its promise, the entry has refused the stranger, which it logs before it awaits anything', async (t) => {
  const w = await clicking(t)
  const answer = click(w.connection, { action: BUTTON }, STRANGER)
  assert.deepEqual(lines(w.logFile, 'inbound.click-refused'), [['info', { cardId: CARD, operator: STRANGER }]])
  assert.deepEqual(await answer, DENIED)
  const outcome = menu(w.connection, 'ev_1', STRANGER)
  assert.deepEqual(lines(w.logFile, 'inbound.menu-refused'), [['info', { eventKey: MENU_KEY, operator: STRANGER }]])
  assert.equal(await outcome, 'answered')
})

test('a click handed to the entry finishes though its generation is disposed meanwhile (a new App ID): the call holds the core, not the generation, and the callback is answered as any other', async (t) => {
  const w = await clicking(t)
  const old = w.connection
  const held = Promise.withResolvers<CardAnswer>()
  buttons.card = () => held.promise
  const answer = click(old, { action: BUTTON })
  await w.reload({ ...SETTINGS, appId: OTHER_APP })
  assert.notEqual(connections.last(), old, 'a new generation, with a connection of its own')
  assert.equal(old.closed, true, 'the old generation is disposed')
  held.resolve({ toast: { kind: 'success', text: '赶上了' } })
  assert.deepEqual(await answer, { toast: { type: 'success', content: '赶上了' } })
})

test('a click the kernel refuses to hand to the entry, its generation disposed (STALE), is answered with an error toast that asks for the click again, logged with the error, rather than rejected: Feishu sends a card callback once, and its web client spins for ever on a 500 (ticket 34); the handler is not called', async (t) => {
  const w = await clicking(t)
  const old = w.connection
  let answer: Promise<unknown> | undefined
  old.onClose = () => {
    answer = click(old, { action: BUTTON })
  }
  await w.reload({ ...SETTINGS, appId: OTHER_APP })
  assert.deepEqual(await answer, { toast: { type: 'error', content: REFUSED.toast?.text } })
  assert.equal(REFUSED.toast?.text, '没处理成，请再点一次')
  const refused = logLines(w.logFile).filter((line) => line['event'] === 'card.refused')
  assert.equal(refused.length, 1)
  const [line] = refused
  assert.ok(line !== undefined)
  assert.deepEqual(line['detail'], { cardId: CARD, action: BUTTON })
  assert.match(
    String(line['error']),
    /^KernelError: feishu used core\/inbound.click through a context whose fragment @ root was disposed/,
  )
  assert.deepEqual(buttons.clicks, [])
})

test('only the kernel refusing to hand the click on is answered with the toast that asks for the click again: an exception of the core behind the entry (HANDLER), or of the plugin itself, is answered as a failed click is, and logged as an error', async () => {
  const logged: unknown[][] = []
  const broken = new TypeError('the plugin broke')
  const parts = (streaming: () => boolean): IntakeParts =>
    ({
      clock: new FakeClock(),
      log: { write: (...line: unknown[]) => logged.push(line) },
      streaming,
    }) as unknown as IntakeParts
  const frame = { plugin: 'core', hook: 'core/inbound.click', scope: 'root', phase: 'service' } as const
  const failures: Error[] = [
    new KernelError('STALE', 'the fragment was disposed', { plugin: 'feishu', phase: 'call' }),
    new KernelError('INACTIVE', 'core is inactive', { plugin: 'feishu', phase: 'call' }),
    new KernelError('HANDLER', 'core failed in core/inbound.click @ root: no config', frame, new Error('no config')),
  ]
  const answers = []
  for (const failure of failures) {
    const ctx = { use: () => ({ click: () => Promise.reject(failure) }) } as unknown as FeishuCtx
    answers.push(
      await clickCard(
        ctx,
        parts(() => false),
        callback({ action: BUTTON }),
      ),
    )
  }
  const handled = { use: () => ({ click: () => Promise.resolve({ outcome: 'handled', result: CHOSEN }) }) }
  const breaking = parts(() => {
    throw broken
  })
  answers.push(await clickCard(handled as unknown as FeishuCtx, breaking, callback({ action: BUTTON })))
  failures.push(broken)
  const again = { toast: { type: 'error', content: '没处理成，请再点一次' } }
  assert.deepEqual(answers, [again, again, BROKE, BROKE])
  const detail = { cardId: CARD, action: BUTTON }
  assert.deepEqual(
    logged.map(([level, event, line]) => [level, event, line]),
    failures.map((error, i) => [i < 2 ? 'warn' : 'error', i < 2 ? 'card.refused' : 'card.failed', { error, detail }]),
  )
})

test('a click on a card that streams is answered with the toast its handler gave alone, the card left out, logged; a card alone, with nothing; a toast alone, as it is; once the stream closed, with the card again', async (t) => {
  const w = await clicking(t)
  const { actions, parts } = streams()
  const handle = await actions.stream({ user: OPERATOR }, WRITTEN)
  assert.deepEqual([handle.messageId, parts.streaming(CARD)], [CARD, true])
  buttons.card = () => CHOSEN
  assert.deepEqual(await click(w.connection, { action: BUTTON, n: 1 }), CHOSEN_TOAST)
  assert.deepEqual(lines(w.logFile, 'card.streaming'), [['info', { cardId: CARD, action: BUTTON }]])
  buttons.card = () => ({ card: NEW_CARD })
  assert.equal(await click(w.connection, { action: BUTTON, n: 2 }), undefined)
  buttons.card = () => ({ toast: { kind: 'info', text: '好' } })
  assert.deepEqual(await click(w.connection, { action: BUTTON, n: 3 }), { toast: { type: 'info', content: '好' } })
  assert.equal(lines(w.logFile, 'card.streaming').length, 2, 'a card was left out twice')
  await handle.close()
  assert.equal(parts.streaming(CARD), false)
  buttons.card = () => CHOSEN
  assert.deepEqual(await click(w.connection, { action: BUTTON, n: 4 }), CHOSEN_CARD)
  assert.equal(lines(w.logFile, 'card.streaming').length, 2)
})

test('a card whose stream did not close streams until 10 minutes after it last turned streaming on: a millisecond before, a click on it is still answered without the card; at 10 minutes, with it', async (t) => {
  const w = await clicking(t)
  const { actions } = streams()
  await actions.stream({ user: OPERATOR }, WRITTEN)
  buttons.card = () => CHOSEN
  await w.walk(STREAMING_MS - 1)
  assert.deepEqual(await click(w.connection, { action: BUTTON, n: 1 }), CHOSEN_TOAST)
  await w.walk(1)
  assert.deepEqual(await click(w.connection, { action: BUTTON, n: 2 }), CHOSEN_CARD)
})

test('the record is asked when the click comes and again once its handler answered, and either one streaming leaves the card out: a card that turned streaming on again while the handler ran (a whole card written, 10 minutes on), and one whose stream closed meanwhile', async (t) => {
  const w = await clicking(t)
  const { actions, parts } = streams()
  const handle = await actions.stream({ user: OPERATOR }, WRITTEN)
  await w.walk(STREAMING_MS)
  const turnedOn = Promise.withResolvers<CardAnswer>()
  buttons.card = () => turnedOn.promise
  const first = click(w.connection, { action: BUTTON, n: 1 })
  await until(() => buttons.clicks.length === 1)
  assert.equal(parts.streaming(CARD), false, 'not streaming when the click came')
  await handle.write(NEW_CARD)
  assert.equal(parts.streaming(CARD), true, 'streaming once the whole card was written')
  turnedOn.resolve(CHOSEN)
  assert.deepEqual(await first, CHOSEN_TOAST)
  const closed = Promise.withResolvers<CardAnswer>()
  buttons.card = () => closed.promise
  const second = click(w.connection, { action: BUTTON, n: 2 })
  await until(() => buttons.clicks.length === 2)
  await handle.close()
  assert.equal(parts.streaming(CARD), false, 'no more streaming before the handler answered')
  closed.resolve(CHOSEN)
  assert.deepEqual(await second, CHOSEN_TOAST)
  assert.deepEqual(lines(w.logFile, 'card.streaming'), [
    ['info', { cardId: CARD, action: BUTTON }],
    ['info', { cardId: CARD, action: BUTTON }],
  ])
})

test('a menu event goes to inbound.menu with the operator and the item’s event key, its ID already in the plugin’s store as it does; the same ID again is answered and not handed on; off the allowlist, the entry refuses it', async (t) => {
  const w = await clicking(t)
  const at = w.clock.now()
  let stored: Map<string, unknown> | undefined
  buttons.menu = () => {
    stored = w.stored()
  }
  assert.equal(await menu(w.connection, 'ev_1'), 'answered')
  assert.deepEqual(buttons.menus, [
    { operator: OPERATOR, eventKey: MENU_KEY, createTime: 1797439727111, connectedAt: at },
  ])
  assert.deepEqual(stored, new Map([[`${SEEN}ev_1`, at]]), 'written before it was handed on')
  assert.equal(await menu(w.connection, 'ev_1'), 'answered')
  assert.equal(buttons.menus.length, 1, 'seen: not handed on again')
  assert.equal(await menu(w.connection, 'ev_2', STRANGER), 'answered')
  assert.equal(buttons.menus.length, 1)
  assert.deepEqual(lines(w.logFile, 'inbound.menu-refused'), [['info', { eventKey: MENU_KEY, operator: STRANGER }]])
  assert.deepEqual(
    w.stored(),
    new Map([
      [`${SEEN}ev_1`, at],
      [`${SEEN}ev_2`, at],
    ]),
  )
})

test('the ID of a menu event is kept for a day: a millisecond before, the same ID is still not handed on; a day on, the next menu event finds it forgotten, and so would the same one', async (t) => {
  const w = await clicking(t)
  const at = w.clock.now()
  await menu(w.connection, 'ev_1')
  await w.walk(MENU_SEEN_MS - 1)
  await menu(w.connection, 'ev_1')
  assert.equal(buttons.menus.length, 1)
  assert.deepEqual(w.stored(), new Map([[`${SEEN}ev_1`, at]]))
  await w.walk(1)
  await menu(w.connection, 'ev_2')
  assert.deepEqual(w.stored(), new Map([[`${SEEN}ev_2`, at + MENU_SEEN_MS]]), 'ev_1 forgotten')
  await menu(w.connection, 'ev_1')
  assert.equal(buttons.menus.length, 3)
})

test('a menu event the kernel refuses to hand on, its generation disposed (STALE), rejects, its ID written already; sent again, to the new generation, it is answered and not handed on: dropped rather than done twice', async (t) => {
  const w = await clicking(t)
  const old = w.connection
  let outcome: Promise<unknown> | undefined
  old.onClose = () => {
    outcome = menu(old, 'ev_1')
  }
  await w.reload({ ...SETTINGS, appId: OTHER_APP })
  const refused = await outcome
  assert.ok(isStale(refused), String(refused))
  assert.ok(w.stored().has(`${SEEN}ev_1`))
  const fresh = connections.last()
  fresh.ready()
  assert.equal(await menu(fresh, 'ev_1'), 'answered')
  assert.deepEqual(buttons.menus, [])
  assert.equal(await menu(fresh, 'ev_2'), 'answered')
  assert.equal(buttons.menus.length, 1, 'the new generation hands on others')
})

/** A card callback as Feishu sends it over the long connection: a 2.0 event, its header and event apart. */
const CLICK_FRAME = {
  schema: '2.0',
  header: {
    event_id: 'ev_card_frame',
    token: 'verification-token',
    create_time: '1797439727111',
    event_type: 'card.action.trigger',
    tenant_key: 'tenant',
    app_id: APP_ID,
  },
  event: {
    operator: { open_id: OPERATOR },
    token: 'card-update-token',
    action: { tag: 'button', value: { action: BUTTON, n: 1 } },
    host: 'im_message',
    context: { open_message_id: CARD, open_chat_id: 'oc_p2p' },
  },
}

test('the real plugin, its shells against the local fake Feishu: a card callback frame goes to the entry and the handler, and is answered with a frame of the toast and the card it gave, as Feishu takes them', async (t) => {
  const feishu = await fakeFeishu(t)
  realFeishu.domain = feishu.domain
  const w = world(t, SETTINGS, [REAL_ROOT, CLICK_ROOT])
  keychain.put(APP_ID, SECRET)
  buttons.card = () => ({ toast: { kind: 'success', text: '选好了' }, card: NEW_CARD })
  await w.start()
  await until(() => lines(w.logFile, 'connection.changed').some(([, detail]) => isConnected(detail)))
  const pushed = feishu.ws.push(CLICK_FRAME)
  assert.deepEqual(await pushed.answer, {
    code: 200,
    data: { toast: { type: 'success', content: '选好了' }, card: { type: 'raw', data: NEW_CARD } },
  })
  assert.deepEqual(buttons.clicks, [
    { operator: OPERATOR, cardId: CARD, action: BUTTON, value: { action: BUTTON, n: 1 } },
  ])
})

function isConnected(detail: unknown): boolean {
  return typeof detail === 'object' && detail !== null && 'state' in detail && detail.state === 'connected'
}
