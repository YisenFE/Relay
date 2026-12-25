// What follows a change of a session's facts (spec §4.4 "判断在核心", "事实变化时", "适配插件不在或还没报上会话时"): in
// the transaction that writes the change, the core deals with the session's messages that nobody confirmed yet, `queued`
// and `sent`. Taking them back (protocol rule 8) when the turn was interrupted, the session became blocked, its takeover
// or its topic went, or it was forgotten; sending the `sent` ones back to `queued` while a detached session is resumed;
// deciding again what waited once the adapter reported the session; counting 30 seconds on what was handed out
// while the adapter is not running or has not reported the session since the bridge started; and the waits for a
// handover and for a holder not answering (M6 ticket 17, spec §4.4 "M6 加的行").

import { integer, oneOf, orNull, text } from './columns.ts'
import type { Held } from './decide.ts'
import { countsReported, inboundRows, moveTo, waitingRows } from './inbound-rows.ts'
import { HOLDINGS, type InboundState, LIVENESSES, type Liveness, type Reason, type WaitFor } from './model.ts'
import type { Parts } from './parts.ts'
import { queueFor, settleWaits } from './routing.ts'
import { resumeOnce } from './spawn.ts'
import { armWait, WAITS } from './waits.ts'

/** The states of a message nobody confirmed: waiting for its turn, or handed to the holder. */
const UNCONFIRMED: readonly InboundState[] = ['queued', 'sent']

/**
 * Takes back every message of `sessionId` that nobody confirmed (protocol rule 8): each goes to `state` with `reason`,
 * is listed no more, and a start asked for it is answered `void` and not queued again. A confirmed one may be running
 * and is left alone. A barrier among them does not decide again what is behind it, which this batch takes back next
 * (spec §4.3 "撤回"): each gets one `inbound.state`, never handed out first. A message still being routed then is taken
 * back as it is written to the session (src/core/withdrawals.ts). Call it inside a transaction.
 */
export function withdrawAll(parts: Parts, sessionId: string, state: 'rejected' | 'failed', reason: Reason): void {
  const set = { reason: JSON.stringify(reason) }
  const keys = inboundRows(parts, sessionId, UNCONFIRMED).map((row) => row.key)
  for (const key of keys) moveTo(parts, key, state, set, keys)
  parts.commits.after(() => {
    parts.withdrawals.took(sessionId, state, reason)
  })
}

/**
 * The adapter reported `liveness` for `sessionId`, and it changed, or it is the first report since the core was made or
 * the adapter last stopped (until then the stored one was only as last known, spec §4.2). Attached: what waited for a
 * resume or the report is decided again, and the 30 seconds on what was handed out end. Blocked: every message nobody
 * confirmed is turned away, since its terminals do not use feishu-cc (protocol rule 1). Detached: every `sent` one goes
 * back to `queued`, its attempt and place kept, marked as queued again (`inbound.requeued`, so that it is decided again
 * as handed out before, spec §4.3 "变成 detached"), waiting for a resume from now, which starts; what waited for the
 * report, the handover or the holder is decided again; and what waited for a resume already, as since before a restart
 * of the bridge, which forgot whether one was started, starts one unless one is in flight. Either way what the core
 * knew of the session's activity, and whether its holder answers, goes with its holder (protocol rule 10). Call it
 * inside a transaction.
 */
export function livenessReported(parts: Parts, sessionId: string, liveness: Liveness): void {
  if (liveness === 'attached') {
    parts.resumes.delete(sessionId)
    stopCounting(parts, sessionId)
    settleWaits(parts, sessionId, ['resume', 'report'])
    return
  }
  parts.db
    .prepare(
      `UPDATE sessions SET state = NULL, waiting_for = NULL, prompt_id = NULL, holding = NULL, holding_since = NULL
         WHERE session_id = ?`,
    )
    .run(sessionId)
  if (liveness === 'blocked') {
    withdrawAll(parts, sessionId, 'rejected', { code: 'blocked' })
    return
  }
  for (const row of inboundRows(parts, sessionId, ['sent']))
    queueFor(parts, row.key, sessionId, 'resume', { requeued: 1 })
  settleWaits(parts, sessionId, ['report', ...HOLDER_WAITS])
  if (awaitsResume(parts, sessionId))
    parts.commits.after(() => {
      resumeOnce(parts, sessionId)
    })
}

/**
 * Whether a message of `sessionId` waits for a resume within its limit: one past it, its timer not fired yet, as when
 * the bridge was down meanwhile, is about to fail and starts none.
 */
function awaitsResume(parts: Parts, sessionId: string): boolean {
  const oldest = parts.clock.now() - WAITS.resume.limitMs
  return waitingRows(parts, sessionId, ['resume']).some((row) => (row.waitingSince ?? oldest) > oldest)
}

/** What a message waits for while the session's holder changes hands or does not answer (spec §4.4 "M6 加的行"). */
const HOLDER_WAITS: readonly WaitFor[] = ['handover', 'silent']

/**
 * The adapter reported whether the session's holder answers, `held`, and it changed, or the host says the adapter runs
 * after it reported it (spec §4.4 "M6 加的行"). Answering: what was handed out stops counting its 30 seconds and stays
 * `sent`, and what waited for the handover or the holder is decided again (`settleWaits`: one queued again as queued
 * again, the others as arriving). A handover: what was handed out and waits for nothing, or for the holder, and what is
 * queued for the holder or a handover, wait for the handover from now. Not answering: the same, waiting for the holder
 * from the moment it was judged, `held.since`. Their state does not change and no event is raised; the timers are armed
 * once the change commits. Call it inside a transaction.
 */
export function holdingReported(parts: Parts, sessionId: string, held: Held): void {
  if (held.value === 'answering') {
    parts.db
      .prepare(
        `UPDATE inbound SET waiting_since = NULL, waiting_for = NULL
           WHERE session_id = ? AND state = 'sent' AND waiting_for IN ('handover', 'silent')`,
      )
      .run(sessionId)
    settleWaits(parts, sessionId, HOLDER_WAITS)
    return
  }
  holdOn(parts, sessionId, held.value, held.value === 'silent' ? held.since : parts.clock.now())
}

/**
 * Makes the session's messages that wait on its holder wait for `wait` since `since`: each `sent` one that waits for
 * nothing or for the holder, and each `queued` one that waits for the holder; once the change commits, arms their
 * timers. Call it inside a transaction.
 */
function holdOn(parts: Parts, sessionId: string, wait: 'handover' | 'silent', since: number): void {
  const keys = parts.db
    .prepare(
      `SELECT key FROM inbound WHERE session_id = ?
         AND ((state = 'sent' AND (waiting_for IS NULL OR waiting_for IN ('handover', 'silent')))
           OR (state = 'queued' AND waiting_for IN ('handover', 'silent')))`,
    )
    .all(sessionId)
    .map((row) => text({ table: 'inbound', row }, 'key'))
  const stamp = parts.db.prepare('UPDATE inbound SET waiting_since = ?, waiting_for = ? WHERE key = ?')
  for (const key of keys) {
    stamp.run(since, wait, key)
    parts.commits.after(() => {
      armWait(parts, { key, waitingFor: wait, waitingSince: since })
    })
  }
}

/** Ends the 30 seconds counted on the session's `sent` messages until the report (`countSent`): they stay `sent`. */
function stopCounting(parts: Parts, sessionId: string): void {
  parts.db
    .prepare(
      `UPDATE inbound SET waiting_since = NULL, waiting_for = NULL
         WHERE session_id = ? AND state = 'sent' AND waiting_for = 'report'`,
    )
    .run(sessionId)
}

/**
 * Starts counting 30 seconds on every `sent` message that waits for nothing, of the sessions of `agent`, or of every
 * session when `agent` is null, unless its session counts as reported (`countsReported`): until the adapter reports
 * its session, a message handed out waits for the report as a `queued` one does, and is taken back to `failed` at the
 * limit (spec §4.4 "适配插件不在或还没报上会话时"). One whose session was reported already, as in its adapter's setup(),
 * waits for nothing more. It stays `sent` and listable, and no event is raised, since its state did not change; the
 * timers are armed once the change commits. One counting already, as since before a restart, goes on from when it
 * began. Call it inside a transaction.
 */
export function countSent(parts: Parts, agent: string | null): void {
  const since = parts.clock.now()
  const keys = parts.db
    .prepare(
      `SELECT inbound.key, sessions.agent, COALESCE(sessions.reported, 0) AS reported
         FROM inbound LEFT JOIN sessions USING (session_id)
         WHERE inbound.state = 'sent' AND inbound.waiting_for IS NULL AND (:agent IS NULL OR sessions.agent = :agent)`,
    )
    .all({ agent })
    .flatMap((row) => {
      const r = { table: 'inbound', row }
      return countsReported(parts, orNull(r, 'agent', text), integer(r, 'reported')) ? [] : [text(r, 'key')]
    })
  const stamp = parts.db.prepare(`UPDATE inbound SET waiting_since = ?, waiting_for = 'report' WHERE key = ?`)
  for (const key of keys) {
    stamp.run(since, key)
    parts.commits.after(() => {
      armWait(parts, { key, waitingFor: 'report', waitingSince: since })
    })
  }
}

/**
 * The host says the adapter of `agent` stopped (turned off, paused or stopped by the fault boundary, gone with a plugin
 * it depends on, or replaced by another) or runs (spec §4.3 "没报上", §4.4 "适配插件不在或还没报上会话时"). Stopped:
 * what it reported goes with it, so none of its sessions counts as reported until an adapter of `agent` runs and says
 * its liveness again. Runs: what was reported since the core was made or the adapter last stopped is the running
 * adapter's own, made in its setup() before its commit, and counts from now: each such session's messages follow its
 * liveness as at a first report (`livenessReported`), and then whether its holder answers, as it does when that changes
 * (`holdingReported`): a handover counts from now. Either way what was handed out on a session that does not count as
 * reported counts 30 seconds for the report, unless it counts already. Call it inside a transaction.
 */
export function adapterChanged(parts: Parts, agent: string, running: boolean): void {
  if (running) {
    parts.running.add(agent)
    for (const [sessionId, liveness] of reportedSessions(parts, agent)) livenessReported(parts, sessionId, liveness)
    for (const [sessionId, held] of heldSessions(parts, agent)) holdingReported(parts, sessionId, held)
  } else {
    parts.db.prepare('UPDATE sessions SET reported = 0 WHERE agent = ?').run(agent)
    parts.running.delete(agent)
  }
  countSent(parts, agent)
}

/**
 * The sessions of `agent` whose adapter said their liveness since the core was made or the adapter last stopped, each
 * with the liveness it said last.
 */
function reportedSessions(parts: Parts, agent: string): [string, Liveness][] {
  return parts.db
    .prepare('SELECT session_id, liveness FROM sessions WHERE agent = ? AND reported = 1 ORDER BY session_id')
    .all(agent)
    .map((row) => {
      const r = { table: 'sessions', row }
      return [text(r, 'session_id'), oneOf(r, 'liveness', LIVENESSES)]
    })
}

/** The sessions of `agent` whose holder's answer the adapter said, each with it and since when. */
function heldSessions(parts: Parts, agent: string): [string, Held][] {
  return parts.db
    .prepare(
      `SELECT session_id, holding, holding_since FROM sessions
         WHERE agent = ? AND holding IS NOT NULL ORDER BY session_id`,
    )
    .all(agent)
    .map((row) => {
      const r = { table: 'sessions', row }
      return [text(r, 'session_id'), { value: oneOf(r, 'holding', HOLDINGS), since: integer(r, 'holding_since') }]
    })
}
