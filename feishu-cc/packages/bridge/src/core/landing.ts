// A process moving to another session (`sessions.moved`, M6 ticket 21; spec §9.7 steps 2 and 3, §4.4 "M6 加的行":
// "屏障落定"): the agent adapter tells the core in the transaction that registers the process on the new session. When
// a move from Feishu (a `/clear` or `/branch`, the barrier) that the process confirmed is running or reported run within
// its 30 seconds, it lands, all in that transaction: what waits behind it moves to the new session, the topic follows,
// the takeover goes with it and the old session's is turned off, what moved is decided there, and the barrier is
// marked `landed`. Either way `session.moved` says whether the topic followed; M7's `takeover` acts on it.

import { bindingOf, rebindThread } from './bindings.ts'
import { behindBarrier, landingBarrier, moveTo } from './inbound-rows.ts'
import type { Inbound, Reason, SessionMove, SessionMoved } from './model.ts'
import type { Parts } from './parts.ts'
import { barrierMoved } from './routing.ts'
import { setTakeover } from './takeover.ts'

/**
 * The process of `move.instances` went from `move.from` to `move.to`: lands the barrier it confirmed on `from`, if any
 * (`land`), and raises `session.moved`. Returns what that says. Call it inside a transaction, the session `to`
 * registered.
 */
export function sessionMoved(parts: Parts, move: SessionMove): SessionMoved {
  const barrier = landingBarrier(parts, move.from, move.instances, parts.clock.now())
  const followed = barrier !== undefined && land(parts, move, barrier)
  const moved: SessionMoved = { from: move.from, to: move.to, followed }
  parts.commits.raise({ hook: 'session.moved', ...moved })
  return moved
}

/**
 * Lands `barrier` (spec §9.7 step 2, in its order): (1) what waits behind it moves to `move.to`, its attempt kept, only
 * its session changed; (2) the topic of `from`, if it has one, is bound to `to`; (3) `to` takes `from`'s takeover and
 * `from`'s is turned off, both by `move`, which takes back only what nobody confirmed still on `from`; (4) what moved
 * is decided on `to` (`barrierMoved`): handed out, or still waiting behind a slash command of the topic being
 * classified; (5) the barrier is marked `landed`. Moving first keeps what is behind it from being taken back with the
 * takeover. When `to` has a topic of its own already (step 3), nothing is rebound or carried, and what waits behind
 * fails (`moved-to-bound`). Returns whether the topic followed.
 */
function land(parts: Parts, move: SessionMove, barrier: Inbound): boolean {
  const behind = behindBarrier(parts, barrier).map((row) => row.key)
  if (bindingOf(parts, move.to) !== undefined) {
    const reason: Reason = { code: 'moved-to-bound' }
    for (const key of behind) moveTo(parts, key, 'failed', { reason: JSON.stringify(reason) }, behind)
    landed(parts, barrier)
    return false
  }
  const onTo = parts.db.prepare('UPDATE inbound SET session_id = ? WHERE key = ?')
  for (const key of behind) onTo.run(move.to, key)
  const topic = bindingOf(parts, move.from)
  if (topic !== undefined) rebindThread(parts, topic.threadId, move.to)
  const takenOver = parts.db.prepare('SELECT 1 FROM takeover WHERE session_id = ? AND enabled = 1').get(move.from)
  setTakeover(parts, move.to, takenOver !== undefined, 'move')
  setTakeover(parts, move.from, false, 'move')
  barrierMoved(parts, move.to, [])
  landed(parts, barrier)
  return topic !== undefined
}

/** Marks `barrier` as landed (spec §4.2 `inbound.move`): it holds nothing back from now on. */
function landed(parts: Parts, barrier: Inbound): void {
  parts.db.prepare(`UPDATE inbound SET move = 'landed' WHERE key = ?`).run(barrier.key)
}
