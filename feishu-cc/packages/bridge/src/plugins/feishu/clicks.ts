// The clicks the `feishu` plugin's long connection hands over (spec §8.7): a click on a card button, the callback
// `card.action.trigger`, and a click on an item of the bot's menu, the event `application.bot.menu_v6`. Each goes to
// the core's entry, `inbound.click` or `inbound.menu`, before anything is awaited (spec §5.5 item 16), so that the call
// pins the core and finishes even when the generation that took the click is disposed meanwhile. The kernel refusing
// the call (STALE, the generation disposed before) makes a menu event reject, which the SDK answers with code 500 and
// Feishu sends again; a card callback, which Feishu sends once, is answered with a toast that asks for the click again,
// and one that fails otherwise with the toast of a failed click.
//
// A card callback is answered with what came of the click, written as Feishu takes an answer, and within 3 s on the
// plugin's clock: "处理中…" when nothing came by then, what comes later logged and dropped. A click on a card that is
// streaming, on the generation's record (stream.ts, Streaming) when the click came or when it is answered, is answered
// without the card its handler gave, which Feishu would refuse (200810), but with its toast (spec §8.7 "流式卡片"). The
// record would rather count a card as streaming when Feishu may not, so that the price of its being wrong is a card
// left as it was, never a refusal. A menu event is handed on once per event ID: the IDs seen are kept in the plugin's
// store for a day, each written before its event is handed on, so that an event Feishu sends again is never handed on
// twice, at the price of one whose handing on the kernel refused being dropped (spec §8.7 "菜单点击").

import { KernelError } from '@excitedjs/dreamux-kernel'
import {
  type CardAction,
  type CardAnswer,
  type Clicked,
  type Clock,
  inbound,
  type Json,
  type MenuClick,
  type PluginLog,
  type Store,
} from '../../host/contract.ts'
import { isObject } from './api.ts'
import type { CardResponse, FeishuCtx, FeishuEvent, IntakeParts } from './plugin.ts'

/** The type of the event a click on an item of the bot's menu comes as (spec §8.0; Feishu sends it from M11 on). */
export const MENU_EVENT = 'application.bot.menu_v6'

/**
 * How long a card callback waits for what came of the click before it answers "处理中…" (spec §8.7 "来不及时"): Feishu's
 * documents ask for an answer within 3 s; on the test app it took a handler's answer after 3.7 s and timed out at 3.9 s
 * (M5 ticket 34), so 3 s leaves 0.7 s for the network and the load.
 */
export const ANSWER_WITHIN_MS = 3_000

/** How long the ID of a menu event is kept as seen: a day (spec §4.4 "去重"). */
export const MENU_SEEN_MS = 86_400_000

/** The prefix of the plugin store's keys that hold the IDs of the menu events seen, each with the moment it came. */
export const SEEN = 'menu-seen:'

/** What a card callback is answered when the click came to something else than a CardAnswer of its handler's. */
const ANSWERS: Readonly<Record<Exclude<Clicked['outcome'], 'handled'>, CardAnswer>> = {
  unauthorized: { toast: { kind: 'error', text: '无权操作' } },
  duplicate: {},
  unhandled: { toast: { kind: 'warning', text: '这个按钮已失效' } },
  failed: { toast: { kind: 'error', text: '出错了，详情记在日志里' } },
}

/** What a card callback is answered when nothing came of the click within ANSWER_WITHIN_MS. */
const WORKING: CardAnswer = { toast: { kind: 'info', text: '处理中…' } }

/** What a card callback is answered when the kernel refused to hand the click on (STALE, its generation disposed). */
export const REFUSED: CardAnswer = { toast: { kind: 'error', text: '没处理成，请再点一次' } }

/**
 * Answers a card callback (spec §8.7): the click goes to `inbound.click` at once, and the answer is what came of it, a
 * toast as Feishu's `{ toast: { type, content } }` and a card as its `{ card: { type: 'raw', data } }`; nothing, when
 * there is neither. The card is left out when the card clicked is streaming, as it was when the click came or as it is
 * once the answer is there (`shown`). When nothing came within ANSWER_WITHIN_MS on the plugin's clock, the answer is
 * "处理中…", and what comes later is logged and goes nowhere. When the kernel refused the call before then (`refusal`),
 * the answer is a toast that asks for the click again, logged: Feishu sends a card callback once, and its web client
 * shows a click answered with an error (code 500) as a button that spins until the page is loaded again (M5 ticket
 * 34). Any other exception, of the core behind the entry or of the plugin's own code, is answered as a click whose
 * handler failed is, and logged as an error: clicking again would not help, and the core may count the click as done.
 */
export async function clickCard(
  ctx: FeishuCtx,
  parts: IntakeParts,
  callback: FeishuEvent,
): Promise<CardResponse | undefined> {
  const action = actionOf(callback)
  let clicked: Promise<Clicked>
  let outcome: Clicked | undefined
  try {
    const streamed = parts.streaming(action.cardId)
    clicked = ctx.use(inbound).click(action)
    outcome = await within(parts.clock, clicked, ANSWER_WITHIN_MS)
    if (outcome !== undefined) return responseOf(shown(parts, action, answerOf(outcome), streamed))
  } catch (error) {
    const detail = { cardId: action.cardId, action: action.action }
    if (refusal(error)) {
      parts.log.write('warn', 'card.refused', { error, detail })
      return responseOf(REFUSED)
    }
    parts.log.write('error', 'card.failed', { error, detail })
    return responseOf(ANSWERS.failed)
  }
  void Promise.allSettled([clicked]).then(([late]) => {
    dropped(parts.log, action, late)
  })
  return responseOf(WORKING)
}

/**
 * Whether `error` is the kernel refusing to hand a call on: a KernelError of its own (STALE, the generation disposed;
 * INACTIVE; …), not one that carries what the provider behind the call threw (HANDLER), which the kernel wraps so.
 */
function refusal(error: unknown): boolean {
  return error instanceof KernelError && error.code !== 'HANDLER'
}

/**
 * Hands a menu event to `inbound.menu` (spec §8.7 "菜单点击"), unless its ID was seen within MENU_SEEN_MS: then it is
 * answered at once. The IDs seen longer ago are forgotten first; this one is written as seen before the event goes on,
 * so that it is seen when Feishu sends it again, whether the kernel refused it or its handler was slow to finish.
 */
export async function clickMenu(
  ctx: FeishuCtx,
  { clock, store }: IntakeParts,
  event: FeishuEvent,
  connectedAt: number,
): Promise<void> {
  const now = clock.now()
  forget(store, now)
  const seen = `${SEEN}${textOf(event['event_id'])}`
  if (store.get(seen) !== undefined) return
  store.set(seen, now)
  await ctx.use(inbound).menu({ ...menuOf(event), connectedAt })
}

/**
 * The click of a card callback as the core's entry takes it (spec §8.7 "按钮的动作名"): the operator's open_id, the
 * message ID of the card, the action's name, and the button's value, the whole of `action.value` as it came. A
 * button's value is an object `{ action: '<name>', …arguments }`; with no `action` there, or one that is not a string,
 * the name is empty, which no handler taps. What the callback lacks reads as empty, a value as null: such a click is
 * refused at the entry, or handled by no one. A button that submits a form brings the form's fields with it.
 */
export function actionOf(callback: FeishuEvent): CardAction {
  const value = fieldOf(callback['action'], 'value')
  const form = fieldOf(callback['action'], 'form_value')
  return {
    operator: textOf(fieldOf(callback['operator'], 'open_id')),
    cardId: textOf(fieldOf(callback['context'], 'open_message_id')),
    action: textOf(fieldOf(value, 'action')),
    value: value === undefined ? null : value,
    ...(isObject(form) ? { form } : {}),
  }
}

/**
 * The click of a menu event as the core's entry takes it, but for its connection: the operator's open_id, the item's
 * event key, and when the event was made, `create_time`, in ms.
 */
function menuOf(event: FeishuEvent): Omit<MenuClick, 'connectedAt'> {
  return {
    operator: textOf(fieldOf(fieldOf(event['operator'], 'operator_id'), 'open_id')),
    eventKey: textOf(event['event_key']),
    createTime: Number(event['create_time'] ?? Number.NaN),
  }
}

/**
 * What `promise` comes to; undefined once `ms` passed on `clock` before it settled. The timer is cancelled once it
 * settles, and so is once it passed.
 */
function within<T>(clock: Clock, promise: Promise<T>, ms: number): Promise<T | undefined> {
  const limit = Promise.withResolvers<undefined>()
  const cancel = clock.setTimeout(() => {
    limit.resolve(undefined)
  }, ms)
  return Promise.race([promise, limit.promise]).finally(cancel)
}

/** What a click came to, as the CardAnswer its callback is answered with: its handler's, when that handled it. */
function answerOf(clicked: Clicked): CardAnswer {
  return clicked.outcome === 'handled' ? clicked.result : ANSWERS[clicked.outcome]
}

/**
 * `answer` as a click `action` may be answered (spec §8.7 "流式卡片"): without its card, logged, when the card clicked was
 * streaming when the click came (`streamed`) or is streaming now, on the generation's record; as it is otherwise.
 */
function shown({ log, streaming }: IntakeParts, action: CardAction, answer: CardAnswer, streamed: boolean): CardAnswer {
  const { toast, card } = answer
  if (card === undefined || !(streamed || streaming(action.cardId))) return answer
  log.write('info', 'card.streaming', { detail: { cardId: action.cardId, action: action.action } })
  return toast === undefined ? {} : { toast }
}

/** `answer` as Feishu takes the answer to a card callback (research feishu-node-sdk §5); nothing when it holds nothing. */
function responseOf({ toast, card }: CardAnswer): CardResponse | undefined {
  if (toast === undefined && card === undefined) return undefined
  return {
    ...(toast === undefined ? {} : { toast: { type: toast.kind, content: toast.text } }),
    ...(card === undefined ? {} : { card: { type: 'raw' as const, data: card } }),
  }
}

/** Logs what came of the click `action` once its callback was answered "处理中…": it went nowhere. */
function dropped(log: PluginLog, action: CardAction, late: PromiseSettledResult<Clicked>): void {
  const fulfilled = late.status === 'fulfilled'
  const detail = { cardId: action.cardId, action: action.action, outcome: fulfilled ? late.value.outcome : 'rejected' }
  log.write('warn', 'card.late', { error: fulfilled ? undefined : late.reason, detail })
}

/** Deletes the IDs of the menu events seen MENU_SEEN_MS or longer before `now`, and any the plugin cannot read. */
function forget(store: Store, now: number): void {
  for (const { key, value } of store.list()) if (key.startsWith(SEEN) && expired(value, now)) store.delete(key)
}

/** Whether a menu event seen at `at` is to be forgotten at `now`; anything but a moment is. */
function expired(at: unknown, now: number): boolean {
  return typeof at !== 'number' || now - at >= MENU_SEEN_MS
}

/** The field `key` of `object` when it is a JSON object, as Feishu's callbacks and events are; undefined otherwise. */
function fieldOf(object: unknown, key: string): Json | undefined {
  return isObject(object) ? object[key] : undefined
}

/** `value` when it is a string; empty otherwise. */
function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}
