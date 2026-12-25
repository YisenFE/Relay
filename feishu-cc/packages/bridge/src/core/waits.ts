// The limits of what a message waits for (spec §4.4 "等待的上限"): each waiting row records since when and what it
// waits for (`waiting_since`, `waiting_for`), and a timer on the injected clock ends the wait at its limit, taking back
// the message's latest attempt, which nobody confirmed (protocol rule 8), to the state its row of the table names. The
// deadline is worked out from the stored columns alone, so a bridge started again goes on counting from them (spec §3.4
// start order step 7): a deadline passed while it was down is acted on at once.

import type { Clock } from '../host/clock.ts'
import { integer, oneOf, type Read, text } from './columns.ts'
import { CLASSIFY_LIMIT_MS, HOLDER_LIMIT_MS, MOVE_LIMIT_MS } from './decide.ts'
import { inboundRow, moveTo, type Value } from './inbound-rows.ts'
import { type Inbound, type InboundState, WAIT_FOR, type WaitFor } from './model.ts'
import type { Parts } from './parts.ts'
import { heldStill } from './routing.ts'

/**
 * The waits that have a limit: all but a barrier's that has not run yet (`move`), which waits as long as the barrier
 * itself does (spec §4.4 "排在换会话后面").
 */
export type TimedWait = Exclude<WaitFor, 'move'>

/** How long each wait may last, and where the message goes past it (spec §4.4 "排不排队"). */
export const WAITS: Readonly<Record<TimedWait, { readonly limitMs: number; readonly past: InboundState }>> = {
  /** Resuming in the background: 2 minutes, then failed. */
  resume: { limitMs: 120_000, past: 'failed' },
  /** The adapter reporting the session: 30 seconds, then failed. */
  report: { limitMs: 30_000, past: 'failed' },
  /** The person picking a session: 24 hours, then discarded (the plugin that posted the selector marks it expired). */
  pick: { limitMs: 86_400_000, past: 'discarded' },
  /** A new session registering and getting its topic, from when the adapter was asked: 2 minutes, then failed. */
  spawn: { limitMs: 120_000, past: 'failed' },
  /** The session's holder changing hands: 30 seconds from when the handover began, or the message arrived. */
  handover: { limitMs: HOLDER_LIMIT_MS, past: 'failed' },
  /** The session's holder, judged not answering, answering again: 30 seconds from the judgement. */
  silent: { limitMs: HOLDER_LIMIT_MS, past: 'failed' },
  /** A move from Feishu ahead of it landing: 30 seconds from when it was reported run. */
  landing: { limitMs: MOVE_LIMIT_MS, past: 'failed' },
  /** A move from Feishu ahead of it, unknown whether it ran: 30 seconds from when it first became unknown. */
  'move-unknown': { limitMs: MOVE_LIMIT_MS, past: 'failed' },
  /**
   * A slash command ahead of it in its topic being classified (spec §4.4 "排在换会话后面", M6 ticket 39): 30 seconds from
   * when it began to wait, which only a command that cannot leave `received` (its route threw) reaches.
   */
  classify: { limitMs: CLASSIFY_LIMIT_MS, past: 'failed' },
}

/**
 * The waits behind a barrier that run out at the barrier's 30 seconds: past them the message fails only when nothing
 * else holds it back then (`heldStill`, spec §4.4 "排在换会话后面").
 */
const BARRIER_TIMED: readonly WaitFor[] = ['landing', 'move-unknown']

/** Whether `wait` runs out at a barrier's 30 seconds (`BARRIER_TIMED`). */
function isBarrierTimed(wait: WaitFor): wait is TimedWait {
  return BARRIER_TIMED.includes(wait)
}

/**
 * Whether a row waiting for `waitingFor` since `waitingSince` waits behind a barrier for a wait that runs out at the
 * barrier's 30 seconds (`landing`, `move-unknown`), and is due by `now`. Its timer is always armed (`armWait` once the
 * wait commits, `restoreWaits` on a start; a row whose `waiting_since` was lost has none, and is not due), but fires late
 * now and then (the machine asleep, the wall clock stepped forward): until it does, only `expire` may judge the row, at
 * the moment it fell due (spec §4.4 "几道屏障时谁定等什么").
 */
export function barrierWaitDue(waitingFor: WaitFor, waitingSince: number | null, now: number): boolean {
  if (waitingSince === null || !isBarrierTimed(waitingFor)) return false
  return now >= waitingSince + WAITS[waitingFor].limitMs
}

/** A row's wait, as its columns record it. */
export interface Wait {
  readonly key: string
  readonly waitingFor: WaitFor
  readonly waitingSince: number
}

/**
 * Every wait the store holds, by key. The two columns are written together (`moveTo`), so a row with one of them and
 * not the other was changed behind the core's back: it is logged and left out, and the others are read.
 */
function waits(parts: Parts): Wait[] {
  const found: Wait[] = []
  const rows = parts.db
    .prepare(
      `SELECT key, waiting_for, waiting_since FROM inbound
         WHERE waiting_since IS NOT NULL OR waiting_for IS NOT NULL ORDER BY key`,
    )
    .all()
  for (const row of rows) {
    const r: Read = { table: 'inbound', row }
    try {
      found.push({
        key: text(r, 'key'),
        waitingFor: oneOf(r, 'waiting_for', WAIT_FOR),
        waitingSince: integer(r, 'waiting_since'),
      })
    } catch (error) {
      parts.log.write('error', 'inbound.wait-unreadable', { error, detail: { key: row['key'] ?? null } })
    }
  }
  return found
}

/** The core's timers on the injected clock, all cancelled when the core is closed. */
export class Timers {
  private readonly clock: Clock
  private readonly pending = new Set<() => void>()

  constructor(clock: Clock) {
    this.clock = clock
  }

  /** Calls `fn` once, `ms` from now, unless the core is closed first. */
  schedule(fn: () => void, ms: number): void {
    const cancel = this.clock.setTimeout(() => {
      this.pending.delete(cancel)
      fn()
    }, ms)
    this.pending.add(cancel)
  }

  /** Cancels every timer not yet due. */
  close(): void {
    for (const cancel of this.pending) cancel()
    this.pending.clear()
  }
}

/**
 * Arms the timer that ends the wait of `key` for `waitingFor` since `waitingSince`; a wait already past its limit, as
 * after the bridge was down, ends now. A wait with no limit (`move`) arms nothing.
 */
export function armWait(parts: Parts, wait: Wait): void {
  const { key, waitingFor, waitingSince } = wait
  if (waitingFor === 'move') return
  const due = waitingSince + WAITS[waitingFor].limitMs - parts.clock.now()
  const end = (): void => {
    expire(parts, key, waitingFor, waitingSince)
  }
  if (due <= 0) end()
  else parts.timers.schedule(end, due)
}

/** Goes on counting every wait the store holds (spec §3.4 start order step 7), from when each began. */
export function restoreWaits(parts: Parts): void {
  for (const wait of waits(parts)) armWait(parts, wait)
}

/**
 * Ends the wait of `key` at its limit when the row still waits for `waitingFor` since `waitingSince`: any move since
 * ended that wait (`moveTo`) or began another, and then this does nothing. A message behind a barrier that an earlier
 * barrier still holds back at the limit, judged at the limit whenever the timer fires, waits for that one instead
 * (`heldStill`). Otherwise the message goes where WAITS says, with the wait that timed out as its reason, and a
 * selector that timed out stays the card its notice goes on. A store closed meanwhile, or a write that fails, is
 * logged, never thrown: it runs from a timer.
 */
export function expire(parts: Parts, key: string, waitingFor: TimedWait, waitingSince: number): void {
  if (!parts.db.isOpen) return
  try {
    parts.commits.run(() => {
      const row = inboundRow(parts, key)
      if (row?.waitingFor !== waitingFor || row.waitingSince !== waitingSince) return
      if (BARRIER_TIMED.includes(waitingFor) && heldStill(parts, row, waitingSince + WAITS[waitingFor].limitMs)) return
      const reason = JSON.stringify({ code: 'timed-out', waitingFor })
      moveTo(parts, key, WAITS[waitingFor].past, { reason, ...selectorKept(row, waitingFor) })
    })
  } catch (error) {
    parts.log.write('error', 'inbound.expire-failed', { error, detail: { key, waitingFor } })
  }
}

/**
 * The columns that keep a session selector that timed out as the card the message's notice goes on (spec §4.4 "在哪里
 * 提示"; the plugin marks it expired there): the move clears `notice_card`, as it does for every change of state.
 */
function selectorKept(row: Inbound, waitingFor: TimedWait): Record<string, Value> {
  return waitingFor === 'pick' && row.noticeCard !== null ? { origin_card: row.noticeCard } : {}
}
