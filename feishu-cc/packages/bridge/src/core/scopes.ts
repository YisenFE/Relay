// When a session's scope closes (spec §5.3 "关"): the core decides, after each commit, for each session its events name,
// and the host closes the scope once the events posted on it are sent (src/core/parts.ts, ScopePort). A scope is no
// longer needed once its session is forgotten, or once it is detached, no process holding it open, with no message of
// it left open: every such message is settled. A session needs its scope again when something happens on it: the host
// opens it before it sends the next event there, and the core before it hands the session a message.

import type { Outlet } from './commits.ts'
import type { CoreEvent } from './model.ts'
import type { Parts } from './parts.ts'

/**
 * Hands the events of a commit to `outlet`, and then tells the host which of the sessions they name no longer need
 * their scopes. A session no event names keeps its scope as it is.
 */
export function publish(parts: Parts, outlet: Outlet, events: readonly CoreEvent[]): void {
  outlet(events)
  const named = new Set(events.map(sessionOf))
  for (const sessionId of named) if (sessionId !== null && scopeIdle(parts, sessionId)) parts.scopes.close(sessionId)
}

/**
 * The session `event` is about; null for a message that has none, and for `session.moved`, which goes on the root and
 * changes nothing a scope's closing goes by.
 */
function sessionOf(event: CoreEvent): string | null {
  if (event.hook === 'session.moved') return null
  return event.hook === 'session.registered' ? event.session.sessionId : event.sessionId
}

/**
 * Whether the scope of `sessionId` may close (spec §5.3): the session is forgotten, or it is detached and none of its
 * messages is open (`settled_at` is null while a message may still go somewhere). A session not registered keeps it.
 */
function scopeIdle(parts: Parts, sessionId: string): boolean {
  const row = parts.db
    .prepare(
      `SELECT forgotten_at, liveness,
         EXISTS (SELECT 1 FROM inbound WHERE session_id = :id AND settled_at IS NULL) AS open
       FROM sessions WHERE session_id = :id`,
    )
    .get({ id: sessionId })
  if (row === undefined) return false
  return row['forgotten_at'] !== null || (row['liveness'] === 'detached' && row['open'] === 0)
}
