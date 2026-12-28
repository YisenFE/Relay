// "中断" on a turn's card, the core's half (M6 ticket 19, spec §4.3 "M6 的改动", §7.5 "中断"): `delivery.cancel` judges
// in one transaction whether the turn can be interrupted, and when it can, takes back every message of the session
// nobody confirmed and records the turn as interrupted by the core (`Parts.cancelled`), so that its interrupted end
// takes nothing back again (src/core/sessions.ts). Once that committed it asks the session's adapter, through
// `agent.adapter`, to interrupt the turn, and answers by what the adapter said, without waiting for the terminal.

import { withdrawAll } from './changes.ts'
import { takenBack } from './decide.ts'
import { inboundRow, sessionFacts } from './inbound-rows.ts'
import type { AdapterAnswer, Cancelled, Inbound, Session } from './model.ts'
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
  const accepted = parts.commits.run(() => {
    const agent = accept(parts, sessionId, promptId)
    if (typeof agent === 'string') withdrawAll(parts, sessionId, 'rejected', { code: 'interrupted' })
    return agent
  })
  return interrupted(parts, accepted, sessionId, promptId)
}

/**
 * Has the message `key` run now (spec §4.3 "M6 的改动" `runNow`): a prompt handed to the terminal as `attempt`, that
 * waits there for the turn running to take it, runs as that turn is interrupted. As `cancel` on the session's current
 * turn, but nothing is taken back, now or at that turn's end; `ended` too when the message no longer waits there.
 */
export async function runNow(parts: Parts, key: string, attempt: number): Promise<Cancelled> {
  const row = inboundRow(parts, key)
  if (row === undefined || !isHandedIn(row, attempt)) return { outcome: 'ended' }
  const promptId = sessionOf(parts, row.sessionId)?.promptId ?? null
  if (promptId === null) return { outcome: 'ended' }
  const accepted = parts.commits.run(() => accept(parts, row.sessionId, promptId))
  return interrupted(parts, accepted, row.sessionId, promptId)
}

function isHandedIn(row: Inbound, attempt: number): row is Inbound & { readonly sessionId: string } {
  return row.state === 'submitting' && row.kind === 'prompt' && row.attempt === attempt && row.sessionId !== null
}

/** Asks the adapter `accepted` names to interrupt the turn, whose end then takes nothing back; or says why not. */
async function interrupted(
  parts: Parts,
  accepted: string | Cancelled,
  sessionId: string,
  promptId: string,
): Promise<Cancelled> {
  if (typeof accepted !== 'string') return accepted
  parts.cancelled.set(sessionId, promptId)
  return answered(accepted, await ask(parts, accepted, { op: 'cancel', sessionId, promptId }))
}

/**
 * In the open transaction, in this order: the agent of the session, whose turn can be interrupted; or why it cannot.
 */
function accept(parts: Parts, sessionId: string, promptId: string): string | Cancelled {
  const session = sessionOf(parts, sessionId)
  if (session === undefined) return { outcome: 'ended' }
  const facts = sessionFacts(parts, sessionId)
  const back = takenBack(facts)
  if (back !== undefined) return { outcome: 'refused', reason: back.reason }
  if (facts.activity === null) return unreachable(`nobody said yet what session ${sessionId} is doing`)
  if (session.promptId !== promptId) return { outcome: 'ended' }
  if (!parts.running.has(session.agent)) return unreachable(`the adapter of ${session.agent} is not running`)
  if (!facts.reported) return unreachable(`the adapter of ${session.agent} has not reported session ${sessionId} yet`)
  if (session.holding !== 'answering')
    return unreachable(`the holder of session ${sessionId} is not answering (${session.holding ?? 'not reported'})`)
  return session.agent
}

function sessionOf(parts: Parts, sessionId: string): Session | undefined {
  const found = parts.db.prepare('SELECT * FROM sessions WHERE session_id = ?').get(sessionId)
  return found === undefined ? undefined : readSession(found)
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
