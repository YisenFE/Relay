// The `takeover` service (spec §4.3): each session's switch, one row per session. Turning it off takes back what
// nobody confirmed on the session (ticket 36, spec §4.4 "事实变化时").

import { withdrawAll } from './changes.ts'
import { integer, type Read, type Row, text } from './columns.ts'
import type { Takeover } from './model.ts'
import type { Parts } from './parts.ts'

/** The `takeover` service as plugins call it. */
export interface TakeoverService {
  /**
   * Turns the session's takeover on or off, as `source` asks; raises `takeover.changed` when it changed. Setting what
   * it already is changes nothing, `since` and `source` included. Turning it off turns away every message of the
   * session that nobody confirmed, the one handed to the holder first included (spec §17 item 1). A session whose
   * directory is not let into Feishu (`security.dirs`) is not taken over, whoever asks: what comes back says it is off.
   */
  set(sessionId: string, enabled: boolean, source: string): Takeover
  /** Undefined for a session whose takeover was never set: it is off. */
  get(sessionId: string): Takeover | undefined
  /** Every row, by session id. */
  list(): readonly Takeover[]
}

export class Takeovers implements TakeoverService {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  set(sessionId: string, enabled: boolean, source: string): Takeover {
    return this.parts.commits.run(() => setTakeover(this.parts, sessionId, enabled, source))
  }

  get(sessionId: string): Takeover | undefined {
    return readRow(this.parts, sessionId)
  }

  list(): readonly Takeover[] {
    return this.parts.db.prepare('SELECT * FROM takeover ORDER BY session_id').all().map(readTakeover)
  }
}

/**
 * Turns the session's takeover on or off, as `source` asks (`takeover.set`; the core itself when a session it opened
 * registers, spec §4.4 "开会话路径"). Call it inside a transaction.
 */
export function setTakeover(parts: Parts, sessionId: string, wanted: boolean, source: string): Takeover {
  const before = readRow(parts, sessionId)
  const enabled = wanted && isAdmitted(parts, sessionId)
  if (before?.enabled === enabled) return before
  const since = parts.clock.now()
  // Refused, it stays never set, so that `takeover.default_new` still counts once its directory is let in.
  if (before === undefined && wanted && !enabled) return { sessionId, enabled, since, source }
  parts.db
    .prepare(
      `INSERT INTO takeover (session_id, enabled, since, source) VALUES (?, ?, ?, ?)
       ON CONFLICT (session_id) DO UPDATE SET enabled = excluded.enabled, since = excluded.since,
         source = excluded.source`,
    )
    .run(sessionId, enabled ? 1 : 0, since, source)
  const takeover: Takeover = { sessionId, enabled, since, source }
  parts.commits.raise({ hook: 'takeover.changed', sessionId, takeover })
  if (!enabled) withdrawAll(parts, sessionId, 'rejected', { code: 'not-taken-over' })
  return takeover
}

/** The source of a takeover turned off because its session's directory is not let into Feishu. */
export const NOT_ADMITTED = 'dirs'

/** Turns off the takeover of every session whose directory is not let into Feishu. Call it inside a transaction. */
export function endUnadmitted(parts: Parts): void {
  for (const row of parts.db.prepare('SELECT session_id FROM takeover WHERE enabled = 1').all()) {
    const sessionId = text({ table: 'takeover', row }, 'session_id')
    if (!isAdmitted(parts, sessionId)) setTakeover(parts, sessionId, false, NOT_ADMITTED)
  }
}

/**
 * Whether the session's directory is let into Feishu. One that never registered has none yet, and nothing to show: its
 * registration looks again (`Sessions.upsert`).
 */
function isAdmitted(parts: Parts, sessionId: string): boolean {
  const cwd = parts.db.prepare('SELECT cwd FROM sessions WHERE session_id = ?').get(sessionId)?.['cwd']
  return typeof cwd !== 'string' || parts.admits(cwd)
}

function readRow(parts: Parts, sessionId: string): Takeover | undefined {
  const row = parts.db.prepare('SELECT * FROM takeover WHERE session_id = ?').get(sessionId)
  return row === undefined ? undefined : readTakeover(row)
}

function readTakeover(row: Row): Takeover {
  const r: Read = { table: 'takeover', row }
  return {
    sessionId: text(r, 'session_id'),
    enabled: integer(r, 'enabled') === 1,
    since: integer(r, 'since'),
    source: text(r, 'source'),
  }
}
