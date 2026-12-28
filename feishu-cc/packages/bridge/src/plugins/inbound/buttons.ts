// The buttons of the `inbound` plugin's cards (spec §11.4, §4.4 "按钮先校验状态"). A press checks the message as it stands,
// starts the core's action, and answers at once with the card closed: the action routes the message, its attachments
// downloaded, and a callback answered after 3 seconds would lose the card (spec §8.7). What comes of it then shows as it
// does for any message (notices.ts).

import type {
  BindingsService,
  Cancelled,
  CardAction,
  CardAnswer,
  DeliveryService,
  Inbound,
  InboundService,
  PluginLog,
  Pressed,
  SessionsService,
  SyncService,
  TakeoverService,
} from '../../host/contract.ts'
import { argument } from '../../ui/card.ts'
import { lineCard } from './cards.ts'
import { type Press, pressesOf } from './words.ts'

export interface ButtonParts {
  readonly log: PluginLog
  readonly inbound: InboundService
  readonly delivery: DeliveryService
  readonly sessions: SessionsService
  readonly bindings: BindingsService
  readonly sync: SyncService
  readonly takeover: TakeoverService
}

/** What a press on a card the message has moved on from is answered (spec §4.4 "按钮先校验状态"). */
export const CHANGED: CardAnswer = { toast: { kind: 'warning', text: '这条消息的状态已经变了' } }

/** What "接管并发送" is answered for a session whose directory is not let into Feishu any more. */
const NOT_IN_FEISHU: CardAnswer = {
  toast: { kind: 'warning', text: '这个会话的目录已设为不进飞书，不能接管，这句话没有执行' },
}

function admitted({ sessions }: ButtonParts, { sessionId }: Inbound): boolean {
  const session = sessionId === null ? undefined : sessions.get(sessionId)
  return session !== undefined && sessions.admits(session.cwd)
}

/** What a card says once its button was pressed; "不发了" on a message that may have run cancels nothing. */
function doneText(name: Exclude<Press, 'now'>, row: Inbound): string {
  if (name === 'discard') return row.state === 'unknown' ? '好，不再发送。' : '已取消，不会执行。'
  return name === 'resend' ? '已重新发送。' : '已接管并发送。'
}

/**
 * "立即发送": the turn running is interrupted, and the terminal runs the message next, as Ctrl+Enter does there. The card
 * stays, and says so once the message ran.
 */
export async function pressNow(parts: ButtonParts, action: CardAction): Promise<CardAnswer> {
  const row = pressed(parts.inbound, 'now', action)
  if (row === undefined) return CHANGED
  const { outcome } = await parts.delivery.runNow(row.key, row.attempt)
  parts.log.write('info', 'button.pressed', { detail: { key: row.key, press: 'now', outcome } })
  return { toast: NOW[outcome] }
}

const NOW: Readonly<Record<Cancelled['outcome'], NonNullable<CardAnswer['toast']>>> = {
  sent: { kind: 'info', text: '正在停下手头的事，马上执行这句话' },
  ended: { kind: 'info', text: '手头的事刚结束，这句话马上执行' },
  refused: { kind: 'warning', text: '这个会话已经停止接管，请到终端里处理' },
  unreachable: { kind: 'warning', text: '终端现在连不上，没能立即发送。过 10 秒再试' },
}

/** Presses the button `press` of the card `action` names. */
export function press(parts: ButtonParts, name: Exclude<Press, 'now'>, action: CardAction): CardAnswer {
  const row = pressed(parts.inbound, name, action)
  if (row === undefined) return CHANGED
  if (name === 'discard') {
    if (parts.delivery.discard(row.key, row.attempt).outcome === 'changed') return CHANGED
  } else if (name === 'takeover' && !admitted(parts, row)) return NOT_IN_FEISHU
  else void carriedOut(parts, name, row)
  const done = doneText(name, row)
  // The card became the header card of the session it opened as it was pressed: that is what it goes on showing.
  if (parts.bindings.byRoot(action.cardId) !== undefined) return { toast: { kind: 'info', text: done } }
  return { card: lineCard(row, done) }
}

/** The message the button is for, when it still stands at that attempt and takes that button. */
function pressed(inbound: InboundService, name: Press, { value }: CardAction): Inbound | undefined {
  const key = argument(value, 'key')
  const row = typeof key === 'string' ? inbound.get(key) : undefined
  if (row === undefined || row.attempt !== argument(value, 'attempt')) return undefined
  return pressesOf(row).includes(name) ? row : undefined
}

/** Does what `name` says to `row`, to its end; a failure is logged. */
async function carriedOut(parts: ButtonParts, name: 'resend' | 'takeover', row: Inbound): Promise<void> {
  const detail = { key: row.key, press: name }
  try {
    const { outcome } = await (name === 'resend' ? parts.delivery.resend(row.key, row.attempt) : takenOver(parts, row))
    parts.log.write('info', 'button.pressed', { detail: { ...detail, outcome } })
  } catch (error) {
    parts.log.write('error', 'button.failed', { error, detail })
  }
}

/**
 * "接管并发送": the sync progress goes to the end of the transcript before the takeover is turned on, as when it is turned
 * on otherwise (spec §9.2 step 3), so that what happened while it was off is not sent to Feishu; a transcript that
 * cannot be read stops nothing. A session taken over meanwhile has a progress of its own, which stays.
 */
async function takenOver(parts: ButtonParts, row: Inbound): Promise<Pressed> {
  const { sessionId } = row
  if (sessionId !== null && !isOn(parts, sessionId)) {
    const lastUuid = await lastEntry(parts, sessionId)
    if (lastUuid !== null && !isOn(parts, sessionId)) parts.sync.advance(sessionId, lastUuid, null)
  }
  return parts.delivery.takeoverAndSend(row.key, row.attempt)
}

function isOn({ takeover }: ButtonParts, sessionId: string): boolean {
  return takeover.get(sessionId)?.enabled === true
}

/** The uuid of the last entry of the session's transcript; null when it has none or cannot be read. */
async function lastEntry({ sessions, log }: ButtonParts, sessionId: string): Promise<string | null> {
  try {
    return (await sessions.history(sessionId, null))?.lastUuid ?? null
  } catch (error) {
    log.write('warn', 'button.no-history', { session: sessionId, error })
    return null
  }
}
