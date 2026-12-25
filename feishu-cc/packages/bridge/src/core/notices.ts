// The notices of the states the person is told about (spec §4.4 "在哪里提示"): the core posts nothing to Feishu, it
// broadcasts `inbound.state`, and the plugin that posts a notice records its card on the row (`inbound.setNotice`).
// A row in one of those states with no notice recorded has its state broadcast again, marked as a replay
// (`inbound.replayNotices`): once at the start, by the core, and after each catch-up, by the `inbound` plugin as Feishu connects. So a
// crash after a change committed and before its notice was posted leaves nobody uninformed. A notice is of the state
// the row is in when it is recorded: every change of state clears it (`moveTo`), and a notice that comes once the row
// moved on is not recorded (ticket 53).

import type { SQLOutputValue } from 'node:sqlite'
import { inboundRow, readInbound, raiseState } from './inbound-rows.ts'
import { NOTICE_STATES, type NoticeOf } from './model.ts'
import type { Parts } from './parts.ts'
import { refuse } from './parts.ts'

/**
 * Records `cardId` as the notice of the state `of` names, when the message of `of.key` still stands in that state at
 * that attempt; returns whether it did. Dispatch is asynchronous, so a notice may come after its message moved on: it
 * is of a state left then, and recording it would keep the new state from being replayed until noticed, while the new
 * state's own event is still on its way. Throws `Refused` when there is no such message. Call it inside a transaction.
 */
export function setNotice(parts: Parts, of: NoticeOf, cardId: string): boolean {
  const changed = parts.db
    .prepare('UPDATE inbound SET notice_card = ? WHERE key = ? AND state = ? AND attempt = ?')
    .run(cardId, of.key, of.state, of.attempt).changes
  if (changed === 1) return true
  if (inboundRow(parts, of.key) === undefined) refuse(`no inbound message ${of.key} to record a notice on`)
  return false
}

/** A message in a state the person is told about with no notice recorded: its `key`, `state` and `attempt`, as stored. */
export type Unnoticed = Readonly<Record<string, SQLOutputValue>>

/** Every message in a state the person is told about with no notice recorded now, in queue order across sessions. */
export function unnoticed(parts: Parts): Unnoticed[] {
  const marks = NOTICE_STATES.map(() => '?').join(', ')
  return parts.db
    .prepare(
      `SELECT key, state, attempt FROM inbound WHERE notice_card IS NULL AND state IN (${marks}) ORDER BY create_time, key`,
    )
    .all(...NOTICE_STATES)
}

/**
 * Raises `inbound.state` again, marked as a replay, for each message of `only` (every one `unnoticed` finds now, when
 * not given) that still stands in the state and at the attempt it names with no notice recorded, in that order;
 * returns how many. One that moved on since was broadcast as it moved, and one whose notice was recorded meanwhile
 * needs none. A row that cannot be read is logged and skipped, and the others go on. Call it inside a transaction: the
 * events go out when it commits.
 */
export function replayNotices(parts: Parts, only: readonly Unnoticed[] = unnoticed(parts)): number {
  const still = parts.db.prepare(
    'SELECT * FROM inbound WHERE key = :key AND state = :state AND attempt = :attempt AND notice_card IS NULL',
  )
  let replayed = 0
  for (const message of only) {
    const row = still.get(message)
    if (row === undefined) continue
    try {
      raiseState(parts, readInbound(row), true)
      replayed += 1
    } catch (error) {
      parts.log.write('error', 'inbound.replay-unreadable', { error, detail: { key: row['key'] ?? null } })
    }
  }
  return replayed
}
