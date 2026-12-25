// What the status summary reads of the core's tables (spec §18 "会话", "队列"): how many sessions are known and how
// many in each liveness, and how many messages are in each state. Read from the store itself, not through the core, so
// that a bridge the configuration stalled, which has its store but no core, says it too.

import type { DatabaseSync } from 'node:sqlite'
import { integer, oneOf, orNull, type Read, type Row } from './columns.ts'
import { INBOUND_STATES, type InboundState, LIVENESSES } from './model.ts'

/** The sessions not forgotten (spec §9.6), and how many of them are in each liveness. */
export interface SessionCounts {
  readonly known: number
  /** `unknown`: the sessions whose agent adapter has not said yet whether a process holds them open. */
  readonly liveness: {
    readonly attached: number
    readonly blocked: number
    readonly detached: number
    readonly unknown: number
  }
}

/** How many messages are in each state; every state is there, 0 when none is in it. */
export type QueueCounts = Readonly<Record<InboundState, number>>

/** The sessions of the store `db` that are not forgotten, counted by liveness. */
export function sessionCounts(db: DatabaseSync): SessionCounts {
  const liveness = { attached: 0, blocked: 0, detached: 0, unknown: 0 }
  const rows = db
    .prepare('SELECT liveness, COUNT(*) AS n FROM sessions WHERE forgotten_at IS NULL GROUP BY liveness')
    .all()
  for (const row of rows) {
    const r = countRead('sessions', row)
    liveness[orNull(r, 'liveness', (_, column) => oneOf(r, column, LIVENESSES)) ?? 'unknown'] += integer(r, 'n')
  }
  const known = liveness.attached + liveness.blocked + liveness.detached + liveness.unknown
  return { known, liveness }
}

/** The messages of the store `db`, counted by state. */
export function queueCounts(db: DatabaseSync): QueueCounts {
  const counts: Record<InboundState, number> = {
    received: 0,
    awaiting_pick: 0,
    queued: 0,
    sent: 0,
    submitting: 0,
    delivered: 0,
    dropped: 0,
    failed: 0,
    unknown: 0,
    rejected: 0,
    discarded: 0,
    handled: 0,
  }
  for (const row of db.prepare('SELECT state, COUNT(*) AS n FROM inbound GROUP BY state').all()) {
    const r = countRead('inbound', row)
    counts[oneOf(r, 'state', INBOUND_STATES)] = integer(r, 'n')
  }
  return counts
}

function countRead(table: string, row: Row): Read {
  return { table, row }
}
