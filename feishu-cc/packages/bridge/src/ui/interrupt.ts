// Interrupting the turn a session runs, as a person asks for it in Feishu (spec §10.2): "中断" on the topic's header
// card and on the card of the turn, which the `render` plugin answers; and what came of it, in words.

import type { Cancelled, DeliveryService, Session } from '../host/contract.ts'

/** What came of it: the turn is being interrupted; nothing runs; or why it was not. */
export type Interrupted = 'sent' | 'idle' | { readonly why: string }

/** The bridge has just started, or the turn has: what runs is not known yet. */
const UNKNOWN: Interrupted = { why: '还不知道它在跑哪个回合，没能中断。过 10 秒再试，或到终端里按 Esc' }

/** Has the turn `session` runs interrupted. */
export async function interrupt(session: Session | undefined, delivery: DeliveryService): Promise<Interrupted> {
  if (session?.liveness !== 'attached' || session.state === 'idle') return 'idle'
  if (session.state === null || session.promptId === null) return UNKNOWN
  return outcomeOf(await delivery.cancel(session.sessionId, session.promptId))
}

/** Has the turn `promptId` of `session` interrupted, and no other that the session runs by now. */
export async function interruptTurn(
  session: Session | undefined,
  promptId: string,
  delivery: DeliveryService,
): Promise<Interrupted> {
  if (session === undefined) return outcomeOf({ outcome: 'ended' })
  const isBusy = session.liveness === 'attached' && session.state !== 'idle'
  if (isBusy && session.promptId === null) return UNKNOWN
  return outcomeOf(await delivery.cancel(session.sessionId, promptId))
}

/** What the core answered, in words when the turn is not interrupted. */
function outcomeOf(answer: Cancelled): Interrupted {
  if (answer.outcome === 'sent') return 'sent'
  if (answer.outcome === 'ended') return { why: '这个回合已经结束' }
  if (answer.outcome === 'unreachable') return { why: '终端现在连不上，没能中断。过 10 秒再试，或到终端里按 Esc' }
  if (answer.reason.code === 'forgotten') return { why: '这个会话已经退出，没有回合可以中断' }
  return { why: '这个会话已经停止接管，请到终端里中断' }
}
