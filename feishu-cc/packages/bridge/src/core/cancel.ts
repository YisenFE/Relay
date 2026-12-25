// "中断" on a turn's card, the core's half (M6 ticket 19, spec §4.3 "M6 的改动", §7.5 "中断"): `delivery.cancel` judges
// in one transaction whether the turn can be interrupted, and when it can, takes back every message of the session
// nobody confirmed and records the turn as interrupted by the core (`Parts.cancelled`), so that its interrupted end
// takes nothing back again (src/core/sessions.ts). Once that committed it asks the session's adapter, through
// `agent.adapter`, to interrupt the turn, and answers by what the adapter said, without waiting for the terminal.

import { withdrawAll } from './changes.ts'
import { takenBack } from './decide.ts'
import { sessionFacts } from './inbound-rows.ts'
import type { AdapterAnswer, Cancelled } from './model.ts'
import type { Parts } from './parts.ts'
import { readSession } from './sessions.ts'
import { ask } from './spawn.ts'

/**
 * Interrupts the turn `promptId` of `sessionId` (spec §4.3 "M6 的改动"). Not accepted, nothing taken back: the session
 * not registered, or its current turn another, is `ended`; not taken over, bound, or forgotten, `refused`; no activity
 * reported, its adapter not running or not having reported it, or its holder not answering, `unreachable`. Accepted,
 * what nobody confirmed is `rejected` ("interrupted") and committed, then the adapter is asked: `sent` when it queued the
 * interruption, `ended` when the turn ended meanwhile, `unreachable` otherwise.
 */
export async function cancel(parts: Parts, sessionId: string, promptId: string): Promise<Cancelled> {
  const accepted = parts.commits.run(() => accept(parts, sessionId, promptId))
  if (typeof accepted !== 'string') return accepted
  parts.cancelled.set(sessionId, promptId)
  return answered(accepted, await ask(parts, accepted, { op: 'cancel', sessionId, promptId }))
}

/**
 * In the open transaction, in this order: the agent of the session, once what nobody confirmed is taken back; or why
 * the cancel is not accepted, with nothing taken back.
 */
function accept(parts: Parts, sessionId: string, promptId: string): string | Cancelled {
  const found = parts.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId)
  if (found === undefined) return { outcome: 'ended' }
  const session = readSession(found)
  const facts = sessionFacts(parts, sessionId)
  const back = takenBack(facts)
  if (back !== undefined) return { outcome: 'refused', reason: back.reason }
  if (facts.activity === null) return unreachable(`nobody said yet what session ${sessionId} is doing`)
  if (session.promptId !== promptId) return { outcome: 'ended' }
  if (!parts.running.has(session.agent)) return unreachable(`the adapter of ${session.agent} is not running`)
  if (!facts.reported) return unreachable(`the adapter of ${session.agent} has not reported session ${sessionId} yet`)
  if (session.holding !== 'answering')
    return unreachable(`the holder of session ${sessionId} is not answering (${session.holding ?? 'not reported'})`)
  withdrawAll(parts, sessionId, 'rejected', { code: 'interrupted' })
  return session.agent
}

/** What the core answers for the adapter's `answer` to the cancel it was asked, as the adapter of `agent`. */
function answered(agent: string, answer: AdapterAnswer): Cancelled {
  if (answer === true) return { outcome: 'sent' }
  if ('ended' in answer) return { outcome: 'ended' }
  if ('failed' in answer) return unreachable(answer.failed)
  return unreachable(`the adapter of ${agent} answered a cancel with ${JSON.stringify(answer)}`)
}

function unreachable(reason: string): Cancelled {
  return { outcome: 'unreachable', reason }
}
