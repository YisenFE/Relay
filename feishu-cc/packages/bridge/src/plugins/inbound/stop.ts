// "停" said in a topic while its session runs a turn (spec §11.1): the turn is interrupted, as by the "中断" of the
// topic's header card, and the word itself goes nowhere. With nothing running it is a message like any other: it may
// answer what Claude asked.

import type { DeliveryService, Draft, InboundContext, SessionsService } from '../../host/contract.ts'
import { interrupt } from '../../ui/interrupt.ts'

const WORDS = /^\s*(停|停下|停止|中断|stop)\s*[。.!！]?\s*$/i

/** Why a word that interrupted a turn was not sent on, which the person is told by a mark on it alone. */
export const STOPPED = '已中断'

/** Has the turn interrupted when `draft` asks for it; what came of it, which keeps the word from the session. */
export async function stopped(
  { text }: Draft,
  { sessionId }: InboundContext,
  { delivery, sessions }: { readonly delivery: DeliveryService; readonly sessions: SessionsService },
): Promise<string | undefined> {
  if (!WORDS.test(text) || sessionId === null) return undefined
  const came = await interrupt(sessions.get(sessionId), delivery)
  if (came === 'idle') return undefined
  return came === 'sent' ? STOPPED : came.why
}
