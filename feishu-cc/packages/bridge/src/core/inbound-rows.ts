// The `inbound` table read back and written, shared by the entry (src/core/inbound.ts) and delivery
// (src/core/delivery.ts): a row checked column by column, a command's id, and a change of state with its event.

import { commandResult } from '@feishu-cc/mod/protocol'
import { field, integer, json, listOf, oneOf, orNull, type Read, type Row, text } from './columns.ts'
import { type Behind, behindOf, type Facts, type Held, MOVE_LIMIT_MS } from './decide.ts'
import {
  ACTIVITIES,
  type Activity,
  ATTACHMENT_KINDS,
  type Attachment,
  HOLDINGS,
  type Inbound,
  INBOUND_STATES,
  type InboundState,
  KINDS,
  LIVENESSES,
  type Liveness,
  PATHS,
  type Reason,
  type Result,
  SPAWN_PROGRESS,
  type Spawn,
  WAIT_FOR,
  type WaitFor,
} from './model.ts'
import type { Parts } from './parts.ts'
import { barrierMoved } from './routing.ts'

/** The states a message still waits in, for a pick, its turn or its result: every other one is settled. */
const OPEN_STATES: readonly InboundState[] = ['received', 'awaiting_pick', 'queued', 'sent', 'submitting']

/** How long a settled message's row is kept, from when it settled (spec §4.2 `inbound`: 7 days). */
export const KEEP_SETTLED_MS = 604_800_000

export function readInbound(row: Row): Inbound {
  const r: Read = { table: 'inbound', row }
  return {
    key: text(r, 'key'),
    kind: oneOf(r, 'kind', KINDS),
    sessionId: orNull(r, 'session_id', text),
    threadId: orNull(r, 'thread_id', text),
    path: oneOf(r, 'path', PATHS),
    state: oneOf(r, 'state', INBOUND_STATES),
    attempt: integer(r, 'attempt'),
    confirmedBy: orNull(r, 'confirmed_by', text),
    result: orNull(r, 'result', (_, column) => json(r, column, readResult)),
    reason: orNull(r, 'reason', (_, column) => json(r, column, readReason)),
    createTime: integer(r, 'create_time'),
    text: text(r, 'text'),
    sendText: orNull(r, 'send_text', text),
    attachments: json(r, 'attachments', listOf(readAttachment)),
    waitingSince: orNull(r, 'waiting_since', integer),
    waitingFor: orNull(r, 'waiting_for', (_, column) => oneOf(r, column, WAIT_FOR)),
    spawn: orNull(r, 'spawn', (_, column) => json(r, column, readSpawn)),
    noticeCard: orNull(r, 'notice_card', text),
    originCard: orNull(r, 'origin_card', text),
  }
}

/** The row of `key`; undefined when there is none. */
export function inboundRow(parts: Parts, key: string): Inbound | undefined {
  const row = parts.db.prepare('SELECT * FROM inbound WHERE key = ?').get(key)
  return row === undefined ? undefined : readInbound(row)
}

/** The rows of `sessionId` in one of `states`, in the session's queue order: create_time, then key (spec §4.4 "顺序"). */
export function inboundRows(parts: Parts, sessionId: string, states: readonly InboundState[]): Inbound[] {
  return rowsWhere(parts, 'session_id', sessionId, states)
}

/**
 * The rows `instance` confirmed as their current attempt, in one of `states`, in queue order across sessions: a new
 * attempt starts with no `confirmed_by`, so what an instance confirmed of an earlier attempt is never among them.
 */
export function confirmedRows(parts: Parts, instance: string, states: readonly InboundState[]): Inbound[] {
  return rowsWhere(parts, 'confirmed_by', instance, states)
}

/** The rows of `sessionId` that are `queued` waiting for one of `waits`, in queue order. */
export function waitingRows(parts: Parts, sessionId: string, waits: readonly WaitFor[]): Inbound[] {
  return rowsWhere(parts, 'session_id', sessionId, ['queued']).filter(
    (row) => row.waitingFor !== null && waits.includes(row.waitingFor),
  )
}

function rowsWhere(
  parts: Parts,
  column: 'session_id' | 'confirmed_by',
  value: string,
  states: readonly InboundState[],
): Inbound[] {
  const marks = states.map(() => '?').join(', ')
  return parts.db
    .prepare(`SELECT * FROM inbound WHERE ${column} = ? AND state IN (${marks}) ORDER BY create_time, key`)
    .all(value, ...states)
    .map(readInbound)
}

/** The keys of the rows left `received`, in queue order across sessions; each row is read when it is routed. */
export function receivedKeys(parts: Parts): string[] {
  return parts.db
    .prepare(`SELECT key FROM inbound WHERE state = 'received' ORDER BY create_time, key`)
    .all()
    .map((row) => text({ table: 'inbound', row }, 'key'))
}

/**
 * Deletes the rows that settled more than KEEP_SETTLED_MS ago (spec §4.2 `inbound`); a row still open is kept however
 * old. Call it inside a transaction.
 */
export function purgeSettled(parts: Parts): void {
  parts.db.prepare('DELETE FROM inbound WHERE settled_at < ?').run(parts.clock.now() - KEEP_SETTLED_MS)
}

/** A column's value as `moveTo` writes it. */
export type Value = string | number | null

/**
 * The columns of a new attempt at `row` (spec §4.2 `inbound`): the next attempt number, nobody confirmed it, nothing
 * reported, no reason it was turned away, and not queued again (`requeued`), which a caller that queues it again where
 * it stood sets back. Its place in the queue (create_time, key) stays, and so does what it came with, its text and
 * attachments, which "重新发送" sends again without asking Feishu for the message.
 */
export function newAttempt(row: Inbound): Record<string, Value> {
  return { attempt: row.attempt + 1, confirmed_by: null, result: null, reason: null, requeued: 0 }
}

/**
 * Whether the row of `key` stands queued because it was handed to a holder before and came back (spec §4.2
 * `inbound.requeued`): queued again where it stood, or sent back to `queued` as its session detached.
 */
export function wasRequeued(parts: Parts, key: string): boolean {
  return parts.db.prepare('SELECT 1 FROM inbound WHERE key = ? AND requeued = 1').get(key) !== undefined
}

/**
 * Moves the row of `key` to `state`, with the other columns in `set` (column name → value), and raises
 * `inbound.state`. A move ends what the row waited for, unless `set` names a wait (`waiting_since`, `waiting_for`); it
 * records when the row settled, or that it is open again (`settled_at`); and the notice recorded is of the state left,
 * so it is cleared (`notice_card`), unless `set` names one. A move of a barrier (a move from Feishu, `inbound.move =
 * 'pending'`), or of a slash command out of `received` (classified, or turned away), changes, in the same transaction,
 * what waits behind it (`barrierMoved`, spec §4.4 "排在换会话后面"), but the rows of `spared`, which the caller moves
 * next in the same batch (`withdrawAll`). Call it inside a transaction.
 */
export function moveTo(
  parts: Parts,
  key: string,
  state: InboundState,
  set: Record<string, Value> = {},
  spared: readonly string[] = [],
): Inbound {
  const wasReceived =
    parts.db.prepare(`SELECT 1 FROM inbound WHERE key = ? AND state = 'received'`).get(key) !== undefined
  const ended = { waiting_since: null, waiting_for: null, notice_card: null }
  const all: Record<string, Value> = { ...ended, settled_at: settledAt(parts, state), ...set }
  const columns = Object.keys(all)
  const assignments = ['state = ?', ...columns.map((column) => `${column} = ?`)].join(', ')
  parts.db.prepare(`UPDATE inbound SET ${assignments} WHERE key = ?`).run(state, ...Object.values(all), key)
  const row = inboundRow(parts, key)
  if (row === undefined) throw new Error(`inbound row ${key} vanished in its own transaction`)
  raiseState(parts, row)
  if (row.sessionId !== null && (isBarrier(parts, key) || leftClassifying(row, wasReceived)))
    barrierMoved(parts, row.sessionId, spared)
  return row
}

/**
 * Whether `row`, moved from `received` when `wasReceived`, is a slash command, or a message with attachments, whose route
 * just wrote where it goes (spec §4.4 "排在换会话后面": "那一行写下路由结果（离开 `received`）时"): what waited for it is
 * decided again.
 */
function leftClassifying(row: Inbound, wasReceived: boolean): boolean {
  return (row.kind === 'slash' || row.attachments.length > 0) && wasReceived && row.state !== 'received'
}

/** Whether the row of `key` is a barrier: a move from Feishu, not landed (spec §4.2 `inbound.move`). */
function isBarrier(parts: Parts, key: string): boolean {
  return parts.db.prepare(`SELECT 1 FROM inbound WHERE key = ? AND move = 'pending'`).get(key) !== undefined
}

/** When the row of `key` settled, as `settled_at` holds it; null while it is open, or when there is no such row. */
export function settledAtOf(parts: Parts, key: string): number | null {
  const row = parts.db.prepare('SELECT settled_at FROM inbound WHERE key = ?').get(key) ?? { settled_at: null }
  return orNull({ table: 'inbound', row }, 'settled_at', integer)
}

/**
 * When a row in `state` settled, as `settled_at` records it: now, for a state the message no longer waits in; null for
 * one it still does, a pick, its turn or its result (spec §4.2 `inbound`: a settled row is kept 7 days).
 */
export function settledAt(parts: Parts, state: InboundState): number | null {
  return OPEN_STATES.includes(state) ? null : parts.clock.now()
}

/** Raises `inbound.state` for `row` as it is now; `replay` when it was raised before (`inbound.replayNotices`). */
export function raiseState(parts: Parts, row: Inbound, replay = false): void {
  const { key, sessionId, state, attempt, reason } = row
  parts.commits.raise({ hook: 'inbound.state', key, sessionId, state, attempt, reason, replay })
}

/** What the core knows of a session that the decision reads, as it is in the transaction open now. */
export interface SessionFacts {
  readonly liveness: Liveness | null
  readonly forgotten: boolean
  readonly reported: boolean
  readonly takenOver: boolean
  readonly bound: boolean
  readonly activity: Activity | null
  readonly waitingFor: string | null
  readonly holding: Held | null
}

/** The columns of a session that is not registered: nothing known of it. */
function unregistered(): Row {
  return { liveness: null, state: null, waiting_for: null, agent: null, forgotten_at: null, reported: 0, holding: null }
}

/** Whether the session's holder answers and since when, as `sessions.holding` and `holding_since` hold it. */
function heldOf(r: Read): Held | null {
  return orNull(r, 'holding', (_, c) => ({ value: oneOf(r, c, HOLDINGS), since: integer(r, 'holding_since') }))
}

/**
 * Whether a session of `agent` whose `sessions.reported` is `reported` counts as reported: its adapter said its
 * liveness since the core was made or the adapter last stopped, and the host says that adapter runs now. A report made
 * before that, in the adapter's setup(), counts from then (spec §4.3 "没报上").
 */
export function countsReported(parts: Parts, agent: string | null, reported: number): boolean {
  return reported === 1 && agent !== null && parts.running.has(agent)
}

/**
 * The facts of `sessionId`; a session not registered has no liveness and no activity, and is not reported. It is
 * reported as `countsReported` says.
 */
export function sessionFacts(parts: Parts, sessionId: string): SessionFacts {
  const { db } = parts
  const session = db
    .prepare(
      `SELECT liveness, state, waiting_for, agent, forgotten_at, reported, holding, holding_since
         FROM sessions WHERE session_id = ?`,
    )
    .get(sessionId)
  const r: Read = { table: 'sessions', row: session ?? unregistered() }
  const takenOver = db.prepare('SELECT 1 FROM takeover WHERE session_id = ? AND enabled = 1').get(sessionId)
  const bound = db.prepare('SELECT 1 FROM bindings WHERE session_id = ?').get(sessionId)
  const agent = orNull(r, 'agent', text)
  return {
    liveness: orNull(r, 'liveness', (_, c) => oneOf(r, c, LIVENESSES)),
    forgotten: r.row['forgotten_at'] !== null,
    reported: countsReported(parts, agent, integer(r, 'reported')),
    takenOver: takenOver !== undefined,
    bound: bound !== undefined,
    activity: orNull(r, 'state', (_, c) => oneOf(r, c, ACTIVITIES)),
    waitingFor: orNull(r, 'waiting_for', text),
    holding: heldOf(r),
  }
}

/** The rows before a row in its session's queue order, given its create_time twice and then its key. */
const BEFORE = '(create_time < ? OR (create_time = ? AND key < ?))'

/**
 * What the decision reads for `row` on `sessionId` at `now` (the clock's now when not given): the session's facts, how
 * the row came, what is before it, and the move from Feishu before it, or the slash command before it still being
 * classified, that holds it back.
 */
export function factsOf(parts: Parts, row: Inbound, sessionId: string, now = parts.clock.now()): Facts {
  const before = parts.db
    .prepare(`SELECT 1 FROM inbound WHERE session_id = ? AND state IN ('queued', 'sent', 'submitting') AND ${BEFORE}`)
    .get(sessionId, row.createTime, row.createTime, row.key)
  const behindMove = behindOf(behindMoveOf(parts, row, sessionId, now), classifyingBefore(parts, row))
  return { ...sessionFacts(parts, sessionId), path: row.path, ahead: before !== undefined, behindMove, now }
}

/** What the decision reads for a row on no session, at `now`: it is not taken over, bound or known. */
export function factsAlone(row: Inbound, now: number): Facts {
  const none = { liveness: null, forgotten: false, reported: false, takenOver: false, bound: false, holding: null }
  return { ...none, activity: null, waitingFor: null, path: row.path, ahead: false, behindMove: null, now }
}

/** A barrier as the decision reads it: where it stands, what its current attempt was reported to have done, and when it settled. */
export interface Barrier {
  readonly state: InboundState
  readonly outcome: Result['outcome'] | null
  readonly settledAt: number | null
}

/**
 * How the nearest barrier before `row` in its session's queue that still holds it back does so at `now` (`holdOf`);
 * null when none does.
 */
function behindMoveOf(parts: Parts, row: Inbound, sessionId: string, now: number): Behind | null {
  const barriers = parts.db
    .prepare(
      `SELECT state, result, settled_at FROM inbound WHERE session_id = ? AND move = 'pending' AND ${BEFORE}
         ORDER BY create_time DESC, key DESC`,
    )
    .all(sessionId, row.createTime, row.createTime, row.key)
  for (const found of barriers) {
    const behind = holdOf(barrierOf(found), now)
    if (behind !== undefined) return behind
  }
  return null
}

/** A barrier's row as the decision reads it. */
function barrierOf(row: Row): Barrier {
  const r: Read = { table: 'inbound', row }
  return {
    state: oneOf(r, 'state', INBOUND_STATES),
    outcome: orNull(r, 'result', (_, column) => json(r, column, readResult).outcome),
    settledAt: orNull(r, 'settled_at', integer),
  }
}

/**
 * The barrier of `sessionId` that a registration of the process of `instances` on another session lands at `now`
 * (spec §4.4 "屏障落定"): a move from Feishu not landed, its current attempt confirmed by one of them, still
 * `submitting` or reported run less than MOVE_LIMIT_MS ago (`landing`, as `holdOf` says): the same set `behindMove`
 * holds messages back by, but one unknown whether it ran. The latest in queue order; undefined for none.
 */
export function landingBarrier(
  parts: Parts,
  sessionId: string,
  instances: readonly string[],
  now: number,
): Inbound | undefined {
  const rows = parts.db
    .prepare(
      `SELECT * FROM inbound WHERE session_id = ? AND move = 'pending'
         AND confirmed_by IN (SELECT value FROM json_each(?)) ORDER BY create_time DESC, key DESC`,
    )
    .all(sessionId, JSON.stringify(instances))
  const found = rows.find((row) => {
    const barrier = barrierOf(row)
    return barrier.state === 'submitting' || holdOf(barrier, now)?.value === 'landing'
  })
  return found === undefined ? undefined : readInbound(found)
}

/**
 * The messages behind `barrier` that go with it as it lands (spec §9.7 step 2 (1)): those of its session queued after
 * it, waiting for it to run or to land, in queue order.
 */
export function behindBarrier(parts: Parts, barrier: Inbound): Inbound[] {
  return waitingRows(parts, onSession(barrier), ['move', 'landing']).filter((row) => isAfter(row, barrier))
}

/**
 * The messages behind `row` that were handed out and nobody confirmed, in queue order, when `row` is a barrier; none
 * when it is not.
 */
export function sentBehind(parts: Parts, row: Inbound): Inbound[] {
  if (!isBarrier(parts, row.key)) return []
  return inboundRows(parts, onSession(row), ['sent']).filter((later) => isAfter(later, row))
}

/** Whether `row` comes after `other` in queue order: create_time, then key. */
function isAfter(row: Inbound, other: Inbound): boolean {
  return row.createTime > other.createTime || (row.createTime === other.createTime && row.key > other.key)
}

/**
 * Whether a slash command before `row` in its topic's queue order stands `received` (spec §4.4 "排在换会话后面": "还没
 * 归类完的斜杠命令"): its route has not written where it goes, so it may yet be a move from Feishu. Or a message with
 * attachments does: they are still being downloaded, and what the person says of a file must not run before the file is
 * there. A row of no topic has none before it.
 */
function classifyingBefore(parts: Parts, row: Inbound): boolean {
  if (row.threadId === null) return false
  const found = parts.db
    .prepare(
      `SELECT 1 FROM inbound WHERE thread_id = ? AND state = 'received' AND (kind = 'slash' OR attachments <> '[]')
         AND ${BEFORE}`,
    )
    .get(row.threadId, row.createTime, row.createTime, row.key)
  return found !== undefined
}

/** The states of a barrier that has not run yet: what is behind it waits for it to run (`unrun`). */
const UNRUN: readonly InboundState[] = ['queued', 'sent', 'submitting']

/**
 * How `barrier` holds back what is behind it at `now` (spec §4.4 "排在换会话后面"): not run yet; reported run, by `ran`
 * or `accepted`, less than MOVE_LIMIT_MS ago (`landing`: with `submitting`, the barriers a registration on another
 * session lands, spec §4.4 "屏障落定"); unknown whether it ran, since less than MOVE_LIMIT_MS ago (`unsettled`, which
 * never lands); undefined once it holds nothing back: surely not run, or past its 30 seconds.
 */
export function holdOf(barrier: Barrier, now: number): Behind | undefined {
  if (UNRUN.includes(barrier.state)) return { value: 'unrun' }
  const since = barrier.settledAt
  if (since === null || now - since >= MOVE_LIMIT_MS) return undefined
  if (barrier.state === 'unknown') return { value: 'unsettled', since }
  return reportedRun(barrier) ? { value: 'landing', since } : undefined
}

/** Whether `barrier` was reported run: `delivered` by `ran`, or `accepted`. */
function reportedRun(barrier: Barrier): boolean {
  return barrier.state === 'delivered' && (barrier.outcome === 'ran' || barrier.outcome === 'accepted')
}

/** The session `row` is on; throws for a row on none, which a message handed out, or waiting for its turn, never is. */
export function onSession(row: Inbound): string {
  if (row.sessionId === null) throw new Error(`inbound row ${row.key} is on no session`)
  return row.sessionId
}

/** A command's id: the message's key and the attempt (protocol rule 8), so that one names one attempt of one message. */
export function commandId(key: string, attempt: number): string {
  return `${key}~${String(attempt)}`
}

/**
 * The key and the attempt a command's id names; undefined for an id the core never gave. Keys may hold `~` (a spawn
 * key is `spawn:<id>`, a Feishu id has none), so the attempt is what follows the last one.
 */
export function parseCommandId(id: string): { readonly key: string; readonly attempt: number } | undefined {
  const at = id.lastIndexOf('~')
  const attempt = Number(id.slice(at + 1))
  if (at < 1 || !Number.isSafeInteger(attempt) || attempt < 1 || commandId(id.slice(0, at), attempt) !== id)
    return undefined
  return { key: id.slice(0, at), attempt }
}

/** The reasons that are their code alone. */
const BARE_REASONS = [
  'not-taken-over',
  'unbound',
  'blocked',
  'interrupted',
  'forgotten',
  'not-answering',
  'agent-absent',
  'moved-to-bound',
] as const

function readReason(value: unknown): Reason {
  const code = field(value, 'code')
  const bare = BARE_REASONS.find((known) => known === code)
  if (bare !== undefined) return { code: bare }
  const worded = TEXT_REASONS.find((known) => known === code)
  const reason =
    worded === undefined ? (waitReason(value, code) ?? interceptReason(value, code)) : textReason(value, worded)
  if (reason === undefined) throw new TypeError('not a reason')
  return reason
}

/** The reasons that say why in words. */
const TEXT_REASONS = [
  'vetoed',
  'agent-refused',
  'resume-failed',
  'spawn-failed',
  'topic-failed',
  'command-failed',
] as const

/**
 * A reason that says why in words: a veto's, or an agent adapter's refusal of a slash command, or a failed resume's,
 * launch's, topic's or text command's.
 */
function textReason(value: unknown, code: (typeof TEXT_REASONS)[number]): Reason | undefined {
  const text = field(value, 'text')
  return typeof text === 'string' ? { code, text } : undefined
}

/** A reason that names a wait: the session's, when it waits for the person; the message's, when it timed out. */
function waitReason(value: unknown, code: unknown): Reason | undefined {
  const waitingFor = field(value, 'waitingFor')
  if (code === 'waiting' && (waitingFor === null || typeof waitingFor === 'string')) return { code, waitingFor }
  const wait = WAIT_FOR.find((known) => known === waitingFor)
  return code === 'timed-out' && wait !== undefined ? { code, waitingFor: wait } : undefined
}

/** The interception hooks a failed call names, and the classification of a slash command (M6 ticket 18). */
const INTERCEPTING = ['inbound.rewrite', 'inbound.veto', 'agent.adapter'] as const

/**
 * A failed interception's reason (ticket 40), or a slash command's failed classification (M6 ticket 18): which hook,
 * and what came of it in words.
 */
function interceptReason(value: unknown, code: unknown): Reason | undefined {
  const hook = INTERCEPTING.find((known) => known === field(value, 'hook'))
  const text = field(value, 'text')
  return code === 'intercept-failed' && hook !== undefined && typeof text === 'string'
    ? { code, hook, text }
    : undefined
}

/** A result as protocol rule 6 words it, read by the protocol's own reader; the core records no abort's result. */
function readResult(value: unknown): Result {
  const result = commandResult(value, 'result')
  if (result.outcome === 'aborted' || result.outcome === 'stale')
    throw new TypeError(`an abort's result, which the core never records: ${result.outcome}`)
  return result
}

/**
 * One of a message's attachments as `inbound.attachments` records them (spec §4.2): a kind of ATTACHMENT_KINDS, Feishu's
 * key as text, and the file's name as text or null.
 */
function readAttachment(value: unknown): Attachment {
  const kind = ATTACHMENT_KINDS.find((known) => known === field(value, 'kind'))
  const key = field(value, 'key')
  const name = field(value, 'name')
  if (kind === undefined || typeof key !== 'string' || (name !== null && typeof name !== 'string'))
    throw new TypeError('not an attachment')
  return { kind, key, name }
}

/** A form's session as `inbound.spawn` records it (spec §4.2), checked field by field. */
function readSpawn(value: unknown): Spawn {
  const agent = field(value, 'agent')
  const cwd = field(value, 'cwd')
  const progress = SPAWN_PROGRESS.find((known) => known === field(value, 'progress'))
  if (typeof agent !== 'string' || typeof cwd !== 'string' || progress === undefined) throw new TypeError('not a spawn')
  return {
    agent,
    cwd,
    progress,
    name: textOrNull(value, 'name'),
    startedAt: integerOrNull(value, 'startedAt'),
    ticket: textOrNull(value, 'ticket'),
    ...(field(value, 'shared') === true ? { shared: true } : {}),
  }
}

/** A field of `value` that holds text or null; anything else throws. */
function textOrNull(value: unknown, key: string): string | null {
  const found = field(value, key)
  if (found === null || typeof found === 'string') return found
  throw new TypeError(`spawn.${key} is neither text nor null`)
}

/** A field of `value` that holds a whole number or null; anything else throws. */
function integerOrNull(value: unknown, key: string): number | null {
  const found = field(value, key)
  if (found === null || (typeof found === 'number' && Number.isSafeInteger(found))) return found
  throw new TypeError(`spawn.${key} is neither an integer nor null`)
}
