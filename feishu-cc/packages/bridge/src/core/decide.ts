// The decision (spec §4.4 "排不排队", "判断在核心"): where a message goes, read from the facts of its session at that
// moment. Every decision goes through it: a topic's message as it arrives (before interception for the rows that skip
// it, and again once interception let it through), a `queued` message whose wait ended, and a message queued again
// where it stood (spec §4.4 "要点"). It holds the rows of M4 whose facts the core has, M6's handover and terminal
// not answering (ticket 17, spec §4.4 "M6 加的行") and a message behind a move from Feishu (ticket 20) or a slash
// command still being classified (ticket 39); the row still to
// come (the "跟不跟" card) is one more rule in RULES. A new session's first message is not a row of its own: until its topic is bound it waits on the
// spawn's progress (src/core/spawn.ts), and is never decided; once bound, it is decided as any message on its session.

import type { Activity, Holding, Liveness, Path, Reason, WaitFor } from './model.ts'

/**
 * How long a message waits for a handover, or for a holder judged not answering, before it fails (spec §4.4 "排不排队":
 * "交接中", "终端没有响应"); past that point after the judgement, a message arriving fails at once.
 */
export const HOLDER_LIMIT_MS = 30_000

/**
 * How long what is behind a move from Feishu waits for it to land once it ran, or once it became unknown whether it ran
 * (spec §4.4 "排在换会话后面"), from that moment.
 */
export const MOVE_LIMIT_MS = 30_000

/**
 * How long a message behind a slash command still being classified, or a message whose attachments are still being
 * downloaded, waits for it, from when it began to wait (spec §4.4 "排在换会话后面", M6 ticket 39): longer than a download
 * may take (REWRITE_LIMIT_MS), so that a slow file does not fail what was said after it.
 */
export const CLASSIFY_LIMIT_MS = 90_000

/**
 * How a move from Feishu ahead of a message in its session's queue (the barrier, spec §4.4 "排在换会话后面") holds it
 * back: not run yet (`unrun`: `queued`, `sent` or `submitting`); reported run, `ran` or `accepted`, less than
 * MOVE_LIMIT_MS ago (`landing`); or unknown whether it ran, since less than MOVE_LIMIT_MS ago (`unsettled`). `since` is
 * the barrier's `settled_at`, when it ran or became unknown. With no barrier, a slash command ahead of it in its topic
 * still `received`, which may turn out to be one, holds it back too (`classifying`, M6 ticket 39).
 */
export type Behind =
  | { readonly value: 'unrun' | 'classifying' }
  | { readonly value: 'landing' | 'unsettled'; readonly since: number }

/**
 * What holds a message back behind a move (spec §4.4 "排在换会话后面"): the barrier ahead of it, when one does; else a
 * slash command ahead of it still being classified, when there is one (`classifying`); else nothing. A barrier comes
 * first, since only what waits behind a barrier goes with it to the new session as it lands (spec §9.7 step 2).
 */
export function behindOf(barrier: Behind | null, classifying: boolean): Behind | null {
  if (barrier !== null || !classifying) return barrier
  return { value: 'classifying' }
}

/** Whether the session's holder answers, and since when (spec §4.2 `sessions.holding`, `holding_since`). */
export interface Held {
  readonly value: Holding
  /** In ms on the injected clock. */
  readonly since: number
}

/** The facts the decision reads, as they are in the transaction that applies it. */
export interface Facts {
  /** How the message came: an offline one (`catchup`) is never run. */
  readonly path: Path
  /** Null when the session is not registered, or its adapter has not said yet. */
  readonly liveness: Liveness | null
  /** The session was forgotten (spec §9.6) and has not registered since. */
  readonly forgotten: boolean
  /**
   * The adapter of the session's agent runs and has reported the session's liveness since the bridge started or the
   * adapter last came back (spec §4.4 "适配插件不在或还没报上会话时"): until then `liveness` is only as last known.
   */
  readonly reported: boolean
  readonly takenOver: boolean
  readonly bound: boolean
  /** What the session is doing, as its holder last said; null when nobody said since it registered. */
  readonly activity: Activity | null
  /** What the session waits for while its activity is `waiting` (spec §4.2 `sessions.waiting_for`). */
  readonly waitingFor: string | null
  /** Whether a message of the session before this one has no result yet: `queued`, `sent` or `submitting`. */
  readonly ahead: boolean
  /** Whether the session's holder answers, as its adapter last said; null when nobody said (spec §4.4 "M6 加的行"). */
  readonly holding: Held | null
  /**
   * The move from Feishu ahead of the message that holds it back, and how, or the slash command ahead of it still being
   * classified (`behindOf`); null for none (spec §4.4 "M6 加的行").
   */
  readonly behindMove: Behind | null
  /** The injected clock's reading as the facts are taken, in ms: a silence's 30 seconds are counted against it. */
  readonly now: number
}

/**
 * When the decision is made: as the message arrives or its wait ends (`arrival`), or as it is queued again where it
 * stood (`requeue`). A message queued again was handed out before, so the session waiting for the person does not turn
 * it away (spec §4.4 "要点" lists no such row; "事实变化时": what was handed out before a wait is not withdrawn).
 */
export type Moment = 'arrival' | 'requeue'

/** The row of the table that decided, by name, for the tests and the log. */
export type Rule =
  | 'offline'
  | 'forgotten'
  | 'not-taken-over'
  | 'unbound'
  | 'unreported'
  | 'blocked'
  | 'behind-move'
  | 'detached'
  | 'handover'
  | 'silent'
  | 'waiting'
  | 'busy'
  | 'ahead'
  | 'free'

/**
 * Where a message goes: handed to the holder, waiting for what `wait` names (from `since`, or from now when not given),
 * turned away, failed, or not run.
 */
export type Placement =
  | { readonly state: 'sent' }
  | { readonly state: 'queued'; readonly wait: WaitFor; readonly since?: number }
  | { readonly state: 'rejected' | 'failed'; readonly reason: Reason }
  | { readonly state: 'discarded' }

/** A placement, with the row that decided it. */
export type Decision = Placement & { readonly rule: Rule }

/** A decision that takes the message out: turned away or failed, with the reason. */
export type Refusal = Extract<Decision, { readonly state: 'rejected' | 'failed' }>

/** The decision's shape, so that a test can put another in its place or watch it. */
export type Decide = (facts: Facts, moment: Moment) => Decision

/** One row of the table: its decision when it applies, undefined when it does not. */
type Row = (facts: Facts, moment: Moment) => Decision | undefined

/** Sent while the session is offline: never run (spec §4.4, 需求 §1.5.1). */
function offline(facts: Facts): Decision | undefined {
  return facts.path === 'catchup' ? { rule: 'offline', state: 'discarded' } : undefined
}

/** The session was forgotten (spec §9.6): failed, since nothing will run it there. */
function forgotten(facts: Pick<Facts, 'forgotten'>): Refusal | undefined {
  return facts.forgotten ? { rule: 'forgotten', state: 'failed', reason: { code: 'forgotten' } } : undefined
}

/** The session is not taken over: turned away, with "接管并发送". */
function notTakenOver(facts: Pick<Facts, 'takenOver'>): Refusal | undefined {
  return facts.takenOver ? undefined : { rule: 'not-taken-over', state: 'rejected', reason: { code: 'not-taken-over' } }
}

/** The session has no topic (the check of the `queued` row, spec §4.4): turned away. */
function unbound(facts: Pick<Facts, 'bound'>): Refusal | undefined {
  return facts.bound ? undefined : { rule: 'unbound', state: 'rejected', reason: { code: 'unbound' } }
}

/**
 * Every terminal that has the conversation open does not use feishu-cc (`blocked`, spec §7.2): turned away, never
 * resumed, since resuming would fork the conversation.
 */
function blocked(facts: Facts): Decision | undefined {
  return facts.liveness === 'blocked' ? { rule: 'blocked', state: 'rejected', reason: { code: 'blocked' } } : undefined
}

/**
 * The adapter of the session's agent is not running, or has not reported the session since the bridge started or it
 * came back (spec §4.4 "适配插件不在或还没报上会话时"): it waits for the report. Read before `blocked` and `detached`,
 * since a liveness not reported is only as last known, and nothing is resumed or turned away by it (spec §4.2).
 */
function unreported(facts: Facts): Decision | undefined {
  return facts.reported ? undefined : { rule: 'unreported', state: 'queued', wait: 'report' }
}

/** What a message behind a move from Feishu waits for, by how the move holds it back. */
const MOVE_WAITS = { unrun: 'move', landing: 'landing', unsettled: 'move-unknown', classifying: 'classify' } as const

/**
 * A move from Feishu ahead of the message holds it back (spec §4.4 "排在换会话后面"): it waits for the move to run,
 * with no limit; once it ran, for it to land; unknown whether it ran, all the same; a slash command ahead of it still
 * being classified, for the classification, 30 seconds from now. Landing and unknown count from the barrier's moment, so
 * that what waits behind one barrier ends at one moment. Read before `detached`: on a detached session the barrier
 * itself waits for the resume, and what is behind it waits for the barrier.
 */
function behindMove(facts: Facts): Decision | undefined {
  const behind = facts.behindMove
  if (behind === null) return undefined
  const wait = MOVE_WAITS[behind.value]
  if (!('since' in behind)) return { rule: 'behind-move', state: 'queued', wait }
  return { rule: 'behind-move', state: 'queued', wait, since: behind.since }
}

/** No process holds the session open: it waits while the session is resumed in the background (spec §7.7). */
function detached(facts: Facts): Decision | undefined {
  return facts.liveness === 'detached' ? { rule: 'detached', state: 'queued', wait: 'resume' } : undefined
}

/**
 * The session's holder is changing hands (spec §4.4 "M6 加的行", "交接中"): it waits for the handover, 30 seconds from
 * now, whether it arrives or is queued again (a wrong asker's start).
 */
function handover(facts: Facts): Decision | undefined {
  return facts.holding?.value === 'handover' ? { rule: 'handover', state: 'queued', wait: 'handover' } : undefined
}

/**
 * The session's holder was judged not answering (spec §4.4 "M6 加的行", "终端没有响应"): within 30 seconds of the
 * judgement it waits with what was handed out before, from the judgement, so that all of them end at one moment; from
 * that moment on it fails at once, until the holder answers again.
 */
function silent(facts: Facts): Decision | undefined {
  const held = facts.holding
  if (held?.value !== 'silent') return undefined
  if (facts.now - held.since >= HOLDER_LIMIT_MS)
    return { rule: 'silent', state: 'failed', reason: { code: 'not-answering' } }
  return { rule: 'silent', state: 'queued', wait: 'silent', since: held.since }
}

/**
 * The session waits for the person (a question, a permission, a plan, a dialog open in the terminal): a message
 * arriving now is turned away, saying what it waits for; one queued again is not (see `Moment`).
 */
function waiting(facts: Facts, moment: Moment): Decision | undefined {
  if (facts.activity !== 'waiting' || moment === 'requeue') return undefined
  return { rule: 'waiting', state: 'rejected', reason: { code: 'waiting', waitingFor: facts.waitingFor } }
}

/**
 * A turn runs: handed to the holder all the same, which confirms it once the session is idle (spec §4.4, the note
 * under the table: under listing everything, the table's "排队" is `sent`).
 */
function busy(facts: Facts): Decision | undefined {
  return facts.activity === 'busy' ? { rule: 'busy', state: 'sent' } : undefined
}

/** A message before it has no result yet: handed to the holder all the same, listed after it (protocol rule 4). */
function ahead(facts: Facts): Decision | undefined {
  return facts.ahead ? { rule: 'ahead', state: 'sent' } : undefined
}

/** The table's rows, in the order they are read: the first that applies decides. */
const RULES: readonly Row[] = [
  offline,
  forgotten,
  notTakenOver,
  unbound,
  unreported,
  blocked,
  behindMove,
  detached,
  handover,
  silent,
  waiting,
  busy,
  ahead,
]

/** The first row of the table that applies; with none, the message is handed to the holder (`free`). */
export function decide(facts: Facts, moment: Moment): Decision {
  for (const rule of RULES) {
    const decision = rule(facts, moment)
    if (decision !== undefined) return decision
  }
  return { rule: 'free', state: 'sent' }
}

/**
 * What takes back a message handed to the holder when the right asker asks to start it (spec §4.3 `delivery.confirm`):
 * the session forgotten (failed), no longer taken over or bound (turned away), by the rows that decide those; undefined
 * when it may start. `delivery.cancel` refuses by it too (spec §4.3 "M6 的改动").
 */
export function takenBack(facts: Pick<Facts, 'forgotten' | 'takenOver' | 'bound'>): Refusal | undefined {
  return forgotten(facts) ?? notTakenOver(facts) ?? unbound(facts)
}
