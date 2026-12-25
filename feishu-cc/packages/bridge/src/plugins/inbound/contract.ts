// What the `inbound` and `main-chat` plugins share (spec §11, §15.3): which messages a session cannot be given, whatever
// their session, and who says what becomes of a message. `main-chat` speaks for a message while it waits for its session
// to be picked, and when that wait ends without one, since it does so on the selector it posted; `inbound` speaks for it
// everywhere else, but for what was sent while the computer was offline, which the `catchup` plugin tells of (spec §13.3).

import type { Inbound } from '../../host/contract.ts'

/** What a message with nothing a session could read of it is answered (spec §11.3). */
export const NO_AUDIO = '暂不支持语音，请用输入法的语音转文字。'
export const UNREADABLE = '暂不支持这种消息，请发文字、图片或文件。'

/**
 * Why no session can be given `message`: a voice message, or one of a kind Feishu gives no text or file of (a sticker, a
 * shared card, a forwarded chat); undefined when one can.
 */
export function unsupported(message: Pick<Inbound, 'text' | 'attachments'>): string | undefined {
  if (message.attachments.some(({ kind }) => kind === 'audio')) return NO_AUDIO
  return message.text.trim() === '' && message.attachments.length === 0 ? UNREADABLE : undefined
}

/**
 * Whether `main-chat` speaks for `message` as it stands: it waits for a pick, or stopped waiting with none made. One a
 * form opens a session with waits for that session, not for a pick.
 */
export function awaitsPick({ state, sessionId, originCard, spawn }: Inbound): boolean {
  if (state === 'awaiting_pick') return true
  return state === 'discarded' && sessionId === null && originCard !== null && spawn === null
}

/** Whether `message` did not run as it was sent while the computer was offline: `catchup` tells of all of them at once. */
export function sentOffline({ state, path }: Pick<Inbound, 'state' | 'path'>): boolean {
  return state === 'discarded' && path === 'catchup'
}
