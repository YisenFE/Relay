// The `sync` service (spec §4.3, §7.4 item 6, §10.5): how far each session's transcript has reached Feishu, as the uuid
// of the last entry synced, and the card still being written. Output rendering (M7) advances it once a Feishu write
// holding an entry succeeded, and moves it back to the fork point after a `/rewind` or a fork in the terminal.

import { integer, orNull, type Read, type Row, text } from './columns.ts'
import { type Parts, refuse } from './parts.ts'

/** A session's sync progress (spec §4.2 `sync_cursor`). */
export interface SyncCursor {
  readonly sessionId: string
  /** The uuid of the last transcript entry synced to Feishu. */
  readonly lastUuid: string
  /** The message id of the card still open for more of the transcript; null when none is (spec §10.5). */
  readonly openCardId: string | null
  /** When it last moved, in ms on the injected clock. */
  readonly syncedAt: number
}

/** The `sync` service as plugins call it. */
export interface SyncService {
  /** The session's progress reaches the entry `uuid`, with `cardId` the card open now (null for none). */
  advance(sessionId: string, uuid: string, cardId: string | null): SyncCursor
  /**
   * Moves the session's progress to the fork point `uuid` (spec §7.4 item 6), keeping the open card, which the next
   * `advance` replaces. Refused for a session whose progress never advanced: there is no branch to leave.
   */
  rebase(sessionId: string, uuid: string): SyncCursor
  /** Undefined for a session whose progress never advanced. */
  get(sessionId: string): SyncCursor | undefined
}

export class Sync implements SyncService {
  private readonly parts: Parts

  constructor(parts: Parts) {
    this.parts = parts
  }

  advance(sessionId: string, uuid: string, cardId: string | null): SyncCursor {
    return this.parts.commits.run(() => {
      this.parts.db
        .prepare(
          `INSERT INTO sync_cursor (session_id, last_uuid, open_card_id, synced_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (session_id) DO UPDATE SET last_uuid = excluded.last_uuid,
             open_card_id = excluded.open_card_id, synced_at = excluded.synced_at`,
        )
        .run(sessionId, uuid, cardId, this.parts.clock.now())
      return this.known(sessionId)
    })
  }

  rebase(sessionId: string, uuid: string): SyncCursor {
    return this.parts.commits.run(() => {
      this.parts.db
        .prepare('UPDATE sync_cursor SET last_uuid = ?, synced_at = ? WHERE session_id = ?')
        .run(uuid, this.parts.clock.now(), sessionId)
      return this.known(sessionId)
    })
  }

  get(sessionId: string): SyncCursor | undefined {
    const row = this.parts.db.prepare('SELECT * FROM sync_cursor WHERE session_id = ?').get(sessionId)
    return row === undefined ? undefined : readCursor(row)
  }

  private known(sessionId: string): SyncCursor {
    return this.get(sessionId) ?? refuse(`session ${sessionId} has no sync progress`)
  }
}

function readCursor(row: Row): SyncCursor {
  const r: Read = { table: 'sync_cursor', row }
  return {
    sessionId: text(r, 'session_id'),
    lastUuid: text(r, 'last_uuid'),
    openCardId: orNull(r, 'open_card_id', text),
    syncedAt: integer(r, 'synced_at'),
  }
}
