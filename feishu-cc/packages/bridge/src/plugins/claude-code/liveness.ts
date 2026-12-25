// Whether a process holds each session open, as the `claude-code` plugin tells the core (protocol rules 1, 17 and 18;
// spec §7.2 "多久查一次", "在场", "会话的三种情况", "`setup()` 里报什么"). A session is `attached` while it has an
// eligible member, `blocked` while it has none but a process is present on it (a member whose mod was turned off, or a
// terminal Claude Code's records show without the mod), and `detached` while no process is.
// - setup() reports `attached` for each session of the store with an eligible member, its process read as running, and
//   nothing else (`reportStored`): every member registers again within the mod's longest backoff, so no session is
//   judged to have no eligible or no present member before then (rule 18).
// - The check (`checkLiveness`) reads every member's process, dropping those that ended (what their instances confirmed
//   is unknown to the core), reads the records of the config dirs the mod was installed into and those registrations
//   named once for every session, and reports each session of the agent's the core lists whose liveness changed. One
//   transaction of the core's with the members' store. A resume checks with it first (ticket 30).
// - A process only the records show on a session the core holds detached blocks it once it was seen there for 10 s, and
//   not while the bridge's own resume of the session runs or is watched (unregistered.ts); until then the session is
//   still detached. The check before a resume counts any process on that session at once, so as never to
//   resume over one.
// - The timer (`LivenessTimer`) first checks 6 s (the mod's longest backoff and a second) after the core took the
//   generation as current, reporting every session then, and every LIVENESS_CHECK_MS after; the generation's
//   dispose() stops it.

import { BACKOFF_CAP_MS, LIVENESS_CHECK_MS } from '@feishu-cc/mod/protocol'
import { type Liveness, type Session, sessions } from '../../host/contract.ts'
import { AGENT, type Generation } from './generation.ts'
import type { Members } from './members.ts'

/** setup()'s report: `attached` for each session of the store with an eligible member, in one transaction. */
export function reportStored(generation: Generation): void {
  generation.change((members) => {
    for (const { sessionId } of members.store().places) {
      if (members.hasEligible(sessionId)) generation.parts.ctx.use(sessions).setLiveness(sessionId, 'attached')
    }
  })
}

/**
 * The check, in one transaction: every member's process read, the ended dropped, and each session of the agent the core
 * lists reported when its liveness changed, or, with `every`, whatever it is. On the session
 * `atOnce`, a process that never registered counts from its first sight. The liveness of each, by session.
 */
export function checkLiveness(
  generation: Generation,
  { every = false, atOnce }: { readonly every?: boolean; readonly atOnce?: string } = {},
): ReadonlyMap<string, Liveness> {
  return generation.change((members) => {
    const { ctx, ports, installed } = generation.parts
    // A session the core forgot is not reported, but its members' processes are read all the same, so that the store
    // keeps no member whose process ended.
    for (const { sessionId } of members.store().places) members.hasEligible(sessionId)
    const shown = ports.records.shown(new Set([...installed(), ...members.configDirs()]), ports.startOf)
    const found = new Map<string, Liveness>()
    for (const session of ctx.use(sessions).all()) {
      if (session.agent !== AGENT) continue
      const now = livenessOf(members, shown, session.sessionId)
      const counts = session.sessionId === atOnce || !onlyShown(members, session, now)
      const liveness = counts ? now : awaited(generation, session.sessionId)
      if (liveness === now) generation.unregistered.forget(session.sessionId)
      found.set(session.sessionId, liveness)
      if (every || session.liveness !== liveness) ctx.use(sessions).setLiveness(session.sessionId, liveness)
    }
    return found
  })
}

/** A session's liveness, its members' processes read and `shown` the sessions the records show a process on. */
function livenessOf(members: Members, shown: ReadonlySet<string>, sessionId: string): Liveness {
  if (members.hasEligible(sessionId)) return 'attached'
  return members.hasPresent(sessionId) || shown.has(sessionId) ? 'blocked' : 'detached'
}

/** Whether a session the core holds detached reads as blocked, by `now`, for a process that never registered alone. */
function onlyShown(members: Members, session: Session, now: Liveness): boolean {
  return now === 'blocked' && session.liveness === 'detached' && !members.hasPresent(session.sessionId)
}

/** The liveness of a detached session with an unregistered process on it: blocked once that was seen long enough. */
function awaited(generation: Generation, sessionId: string): Liveness {
  return generation.unregistered.blocks(sessionId, generation.parts.clock.now()) ? 'blocked' : 'detached'
}

/** The check of one generation on its clock, from 6 s after it is current until it is disposed. */
export class LivenessTimer {
  private readonly generation: Generation
  private cancel: (() => void) | undefined

  constructor(generation: Generation) {
    this.generation = generation
  }

  /**
   * Starts once `current` resolves: the first check, reporting every session, the mod's longest backoff and a second
   * later, the second for its hello and registration after the backoff (spec §3.4, M6 ticket 04). Before it no session
   * is judged to have no eligible or no present member (protocol rule 18).
   */
  start(current: Promise<void>): void {
    void current.then(() => {
      this.after(BACKOFF_CAP_MS + 1000, true)
    })
  }

  stop(): void {
    this.cancel?.()
  }

  private after(ms: number, every: boolean): void {
    this.cancel = this.generation.parts.clock.setTimeout(() => {
      this.tick(every)
    }, ms)
  }

  /**
   * One check. One that throws is logged, having changed nothing, and the next runs as ever, reporting every session
   * when this one was to.
   */
  private tick(every: boolean): void {
    let again = false
    try {
      checkLiveness(this.generation, { every })
    } catch (error) {
      this.generation.parts.log.write('warn', 'claude-code.check-failed', { error })
      again = every
    }
    this.after(LIVENESS_CHECK_MS, again)
  }
}
