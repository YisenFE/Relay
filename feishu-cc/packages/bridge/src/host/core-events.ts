// The core joined to the dispatch queue and the session scopes (spec §5.2 "调用约定", §5.3, §5.4): each event the core
// hands its outlet after a commit is sent as the observation hook it names, with the core's record as its argument, on
// the scope spec §5.4 gives it: a session's event on that session's scope, `inbound.state` on its message's session or,
// while the message has none, on the root, and `session.registered`, `session.forgotten` and `session.moved` on the root. The session
// scopes open and close through the port the core is given here: opened as the queue or the core asks, closed when the
// core says the session no longer needs its scope (src/core/scopes.ts), once that session's queue is empty.

import type { Outlet } from '../core/commits.ts'
import type { CoreEvent, SessionEvent } from '../core/model.ts'
import type { ScopePort } from '../core/parts.ts'
import type { Dispatch } from './dispatch.ts'
import { observed } from './hooks.ts'
import type { SessionScopes } from './session-scopes.ts'

/**
 * The core's outlet: each event of a commit queued on the dispatch queue, in order. It never throws into the core's
 * commit: the queue throws only for a hook or a scope it does not send, a fault of the host's own, which goes to `fault`.
 */
export function coreOutlet(dispatch: Dispatch, fault: (error: unknown) => void): Outlet {
  return (events) => {
    try {
      for (const event of events) post(dispatch, event)
    } catch (error) {
      fault(error)
    }
  }
}

/** Queues one event of the core's as its hook, on its scope. */
function post(dispatch: Dispatch, event: CoreEvent): void {
  switch (event.hook) {
    case 'inbound.state': {
      const { key, sessionId, state, attempt, reason, replay } = event
      const where = sessionId === null ? 'root' : { session: sessionId }
      dispatch.emit(observed['inbound.state'], where, { key, sessionId, state, attempt, reason, replay })
      return
    }
    case 'session.registered':
      dispatch.emit(observed['session.registered'], 'root', event.session)
      return
    case 'session.forgotten':
      dispatch.emit(observed['session.forgotten'], 'root', event.sessionId)
      return
    case 'session.moved':
      dispatch.emit(observed['session.moved'], 'root', { from: event.from, to: event.to, followed: event.followed })
      return
    default:
      postOnSession(dispatch, event)
  }
}

/** Queues an event of the core's that goes on its session's scope, the session's id first. */
function postOnSession(dispatch: Dispatch, event: SessionEvent): void {
  const id = event.sessionId
  const where = { session: id }
  switch (event.hook) {
    case 'session.renamed':
      dispatch.emit(observed['session.renamed'], where, id, event.name)
      return
    case 'session.liveness':
      dispatch.emit(observed['session.liveness'], where, id, event.liveness)
      return
    case 'session.state':
      dispatch.emit(observed['session.state'], where, id, {
        state: event.state,
        waitingFor: event.waitingFor,
        promptId: event.promptId,
      })
      return
    case 'session.update':
      dispatch.emit(observed['session.update'], where, id, event.update)
      return
    case 'turn.completed':
      dispatch.emit(observed['turn.completed'], where, id, { promptId: event.promptId, ended: event.ended })
      return
    case 'takeover.changed':
      dispatch.emit(observed['takeover.changed'], where, id, event.takeover)
      return
    case 'binding.changed':
      dispatch.emit(observed['binding.changed'], where, id, event.binding)
      return
    case 'inbound.stuck':
      dispatch.emit(observed['inbound.stuck'], where, id, {
        key: event.key,
        attempt: event.attempt,
        elapsedMs: event.elapsedMs,
      })
  }
}

/**
 * The port the core opens and closes session scopes through (spec §5.3): an open goes straight to the session scopes;
 * a close waits on the session's dispatch queue until the events posted there so far are sent, and is dropped when
 * more were posted meanwhile, since the session is active again.
 */
export function coreScopes(dispatch: Dispatch, scopes: SessionScopes): ScopePort {
  return {
    open: async (sessionId) => scopes.open(sessionId),
    close: (sessionId) => {
      dispatch.whenDrained(sessionId, async () => scopes.close(sessionId))
    },
  }
}
