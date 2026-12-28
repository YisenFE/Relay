// The `delivery` service (spec §4.3, §6.2): the side that faces the agent adapter, where the core hands the adapter the
// commands it may list and the adapter writes back what the protocol said happened (protocol rules 4 to 8), and the
// buttons' side, "重新发送" and "不发了". At most once rests on `confirm`: it decides and commits `submitting` in one
// transaction before it answers `execute` (spec §7.2 "先确认、后执行", protocol rules 5 and 18); and on every other
// action leaving a confirmed command alone unless the protocol says it ran nothing. Ticket 36 added what `confirm` does
// when the right instance asks while the session is no longer taken over, bound or remembered, and when it asks about
// a `queued` message's attempt. Ticket 38 added the selector's pick and "接管并发送": like every button, each first
// checks that the message still stands where its button was for (spec §4.4 "按钮先校验状态"), in the transaction
// that changes it, so a second press changes nothing. M6 ticket 23 added `stuck`, which only raises `inbound.stuck`
// (spec §4.3 "M6 的改动").

import { cancel, runNow } from './cancel.ts'
import { takenBack } from './decide.ts'
import {
  commandId,
  confirmedRows,
  factsOf,
  inboundRow,
  inboundRows,
  moveTo,
  newAttempt,
  onSession,
  parseCommandId,
  settledAtOf,
  type Value,
} from './inbound-rows.ts'
import type {
  Cancelled,
  Inbound,
  InboundState,
  Listed,
  Pressed,
  Result,
  StartDecision,
  UnfinishedCommand,
  Withdrawn,
} from './model.ts'
import type { Parts } from './parts.ts'
import { requeue, route, sessionOf } from './routing.ts'
import { renewSpawn } from './spawn.ts'
import { setTakeover } from './takeover.ts'

/** The `delivery` service as an agent adapter and the buttons' plugins call it. */
export interface DeliveryService {
  /**
   * The commands the session's holder may be given now: every message of the session that is `sent`, as its current
   * attempt, in the queue's order (protocol rule 4).
   */
  listable(sessionId: string): readonly Listed[]
  /**
   * An instance asks to start a command (protocol rule 5). `isRightAsker` is the adapter's judgement: it is the newest
   * instance of the session's holder, and the session is not being handed over. `execute` when, besides, the command's
   * message is `sent` as this attempt, the session is still taken over, bound and not forgotten: then it is
   * `submitting`, confirmed by `instance`, committed before this returns. When the right asker finds the session
   * forgotten, or no longer taken over or bound, `void` with no `again`, and the message is taken back: `failed`, or
   * `rejected` (spec §4.3). `void` otherwise, and the message is queued again where it stood (a new attempt, which
   * `again` names) when it was `sent` and the asker is not the right one, or when this same instance confirmed it and
   * reported nothing (`submitting`, or `unknown` with no result): it asks again only when no answer came, so it ran
   * nothing. Asked about the attempt of a `queued` message (listed before it went back to `queued`), `void`, and the
   * message takes a new attempt, which `again` names, staying `queued` where it stood and waiting as it did. Asked about
   * an older attempt, `void` names the attempt the message stands as now, if that is queued and nobody confirmed it.
   */
  confirm(commandId: string, instance: string, isRightAsker: boolean): StartDecision
  /**
   * What a confirmed command did (protocol rule 6), from whoever sends it. Taken only for the current attempt while it
   * is `submitting`, or `unknown` with no result yet: `accepted`, `ran`, `dialog` make it `delivered`, `dropped`
   * `dropped`, `unsupported` `failed`, `failed` `unknown` (the result recorded: a reported unknown is final), and
   * `sessionLeft` queues it again. Anything else, a report again included, changes nothing and is logged. Each is
   * acknowledged by returning.
   */
  report(commandId: string, result: Result): void
  /**
   * `instance` is gone (protocol rule 6): every message whose current attempt it confirmed and has not reported, still
   * `submitting`, is `unknown`.
   */
  lost(instance: string): void
  /**
   * The holder has been running the command `id` names for `elapsedMs`, as the adapter timed it from its `execute`,
   * past the adapter's limit for its kind (spec §4.4 "M6 加的行", "终端还没执行完上一条"): when that is its message's
   * current attempt and it is `submitting`, `inbound.stuck` is raised on its session, once for each command, counted
   * once that commits. Nothing is written and no state changes; anything else is ignored.
   */
  stuck(id: string, elapsedMs: number): void
  /**
   * `instance` registered again, listing what it confirmed and has not reported (protocol rule 7), in one transaction:
   * each finished one is taken as its report; then every message whose current attempt it confirmed and that has no
   * result (`submitting`, or `unknown` because it was lost) is queued again when the list does not name it. The adapter
   * calls this for its newest instance only; of a replaced instance's registration it reports the finished ones.
   */
  reconcile(instance: string, unfinished: readonly UnfinishedCommand[]): void
  /**
   * Takes the message back while nobody confirmed its latest attempt (protocol rule 8), as when the person recalls it
   * in Feishu: given the message's key, or the id of any of its attempts, a message still being routed (`received`),
   * waiting for a pick, `queued` or `sent` is `discarded`, and what its route or a pick would do next is not done.
   * One that may have run (`submitting`, `delivered`, `unknown`) is left as it is.
   */
  withdraw(keyOrCommandId: string): Withdrawn
  /**
   * "重新发送" on a message that is `dropped`, `failed`, `unknown`, or `rejected` for another reason than not being
   * taken over, as `attempt`: a new attempt, routed again from the text as it came, as the state is now. A form's first
   * message goes into the session it opened when that registered, and opens another otherwise (spec §4.4 "迟到的注册").
   */
  resend(key: string, attempt: number): Promise<Pressed>
  /** "不发了" on a message that is `unknown`, or `queued` or `sent` (withdrawing it), as `attempt`: `discarded`. */
  discard(key: string, attempt: number): Pressed
  /**
   * The session selector's pick of `sessionId` for a message that is `awaiting_pick`: its path becomes `pick`, and it
   * is routed as a topic's message into that session, its attempt kept. The selector's card, its notice, becomes the
   * card its later notices go on while it has no topic.
   */
  pick(key: string, sessionId: string): Promise<Pressed>
  /**
   * "接管并发送" on a message `rejected` as `attempt` because its session was not taken over: the takeover is turned on,
   * unless it is on again already, and the message routed again as a new attempt (its id may have been listed before
   * it was taken back), from the text as it came.
   */
  takeoverAndSend(key: string, attempt: number): Promise<Pressed>
  /** The session's messages still to run, in queue order: `queued`, `sent` and `submitting` (spec §4.3 `queue`). */
  queue(sessionId: string): readonly Inbound[]
  /**
   * "中断" on the card of the turn `promptId` (spec §4.3 "M6 的改动"): when the core accepts it, every message of the
   * session nobody confirmed is turned away ("回合已被中断") before the session's adapter is asked to interrupt the turn.
   * Resolves to what the person who pressed is told: `sent`, `ended`, `refused` or `unreachable`. It does not wait for
   * the terminal: the turn's end comes as `turn.completed`.
   */
  cancel(sessionId: string, promptId: string): Promise<Cancelled>
  /**
   * "立即发送" on a prompt that is `submitting` as `attempt`, which waits in the terminal for the running turn to take it:
   * that turn is interrupted, and the terminal runs the message next. As `cancel`, but every other message stays where
   * it is. `ended` also when the message no longer waits, or no turn runs.
   */
  runNow(key: string, attempt: number): Promise<Cancelled>
}

export class Delivery implements DeliveryService {
  private readonly parts: Parts
  /** The commands `inbound.stuck` was raised for, by id: in memory, so a restart may raise it once more. */
  private readonly stuckRaised: Set<string>

  constructor(parts: Parts) {
    this.parts = parts
    this.stuckRaised = new Set()
  }

  listable(sessionId: string): readonly Listed[] {
    return inboundRows(this.parts, sessionId, ['sent']).map(listed)
  }

  confirm(id: string, instance: string, isRightAsker: boolean): StartDecision {
    return this.parts.commits.run(() => {
      const named = parseCommandId(id)
      const row = named === undefined ? undefined : inboundRow(this.parts, named.key)
      if (named === undefined || row === undefined || named.attempt > row.attempt) return { decision: 'void' }
      if (named.attempt < row.attempt) return voided(row)
      return this.start(row, instance, isRightAsker)
    })
  }

  report(id: string, result: Result): void {
    this.parts.commits.run(() => {
      this.take(id, result)
    })
  }

  lost(instance: string): void {
    this.parts.commits.run(() => {
      for (const row of confirmedRows(this.parts, instance, ['submitting'])) moveTo(this.parts, row.key, 'unknown')
    })
  }

  stuck(id: string, elapsedMs: number): void {
    if (this.stuckRaised.has(id)) return
    this.parts.commits.run(() => {
      const row = this.current(id)
      if (row?.state !== 'submitting') return
      const { key, attempt } = row
      this.parts.commits.raise({ hook: 'inbound.stuck', sessionId: onSession(row), key, attempt, elapsedMs })
      this.parts.commits.after(() => this.stuckRaised.add(id))
    })
  }

  reconcile(instance: string, unfinished: readonly UnfinishedCommand[]): void {
    this.parts.commits.run(() => {
      for (const item of unfinished) if (item.result !== undefined) this.take(item.id, item.result)
      const listed = new Set(unfinished.map((item) => item.id))
      for (const row of confirmedRows(this.parts, instance, ['submitting', 'unknown']))
        if (awaitsResult(row) && !listed.has(commandId(row.key, row.attempt))) requeue(this.parts, row)
    })
  }

  withdraw(keyOrCommandId: string): Withdrawn {
    return this.parts.commits.run(() => {
      const row = inboundRow(this.parts, keyOrCommandId) ?? this.anyAttempt(keyOrCommandId)
      if (row === undefined) return { outcome: 'not-waiting' }
      if (WITHDRAWABLE.includes(row.state)) {
        moveTo(this.parts, row.key, 'discarded', withdrawnFrom(this.parts, row))
        return { outcome: 'withdrawn' }
      }
      return { outcome: mayHaveRun(row.state) ? 'already-sent' : 'not-waiting' }
    })
  }

  resend(key: string, attempt: number): Promise<Pressed> {
    return this.press(key, (row) => {
      if (row.attempt !== attempt || !resendable(row)) return undefined
      return { ...newAttempt(row), send_text: null, ...renewSpawn(row) }
    })
  }

  pick(key: string, sessionId: string): Promise<Pressed> {
    return this.press(key, (row) => {
      if (row.state !== 'awaiting_pick') return undefined
      return { path: 'pick', session_id: sessionId, origin_card: row.noticeCard }
    })
  }

  takeoverAndSend(key: string, attempt: number): Promise<Pressed> {
    return this.press(key, (row) => {
      const sessionId = row.reason?.code === 'not-taken-over' ? row.sessionId : null
      if (row.attempt !== attempt || row.state !== 'rejected' || sessionId === null) return undefined
      if (!setTakeover(this.parts, sessionId, true, 'takeoverAndSend').enabled) return undefined
      return { ...newAttempt(row), send_text: null }
    })
  }

  discard(key: string, attempt: number): Pressed {
    return this.parts.commits.run(() => {
      const row = inboundRow(this.parts, key)
      if (row?.attempt !== attempt || !discardable(row.state)) return { outcome: 'changed' }
      return { outcome: 'done', state: moveTo(this.parts, key, 'discarded').state }
    })
  }

  queue(sessionId: string): readonly Inbound[] {
    return inboundRows(this.parts, sessionId, ['queued', 'sent', 'submitting'])
  }

  cancel(sessionId: string, promptId: string): Promise<Cancelled> {
    return cancel(this.parts, sessionId, promptId)
  }

  runNow(key: string, attempt: number): Promise<Cancelled> {
    return runNow(this.parts, key, attempt)
  }

  /**
   * A button that routes the message of `key` again: in one transaction, `open` checks the row as it stands and does
   * what goes with the press, giving the columns to write as the message moves back to `received`, or undefined when
   * the button's state is gone; then, once that committed, the message is routed. A crash in between leaves it
   * `received`, routed again at the start.
   */
  private async press(key: string, open: (row: Inbound) => Record<string, Value> | undefined): Promise<Pressed> {
    const opened = this.parts.commits.run(() => {
      const row = inboundRow(this.parts, key)
      const set = row === undefined ? undefined : open(row)
      if (set !== undefined) moveTo(this.parts, key, 'received', set)
      return set !== undefined
    })
    if (!opened) return { outcome: 'changed' }
    return { outcome: 'done', state: await route(this.parts, key) }
  }

  /** A start asked for the message's current attempt, `row` (protocol rule 5); in the open transaction. */
  private start(row: Inbound, instance: string, isRightAsker: boolean): StartDecision {
    if (row.state === 'queued') return voided(this.listedBefore(row))
    if (isRightAsker && row.state === 'sent') return this.startSent(row, instance)
    const again = row.state === 'sent' || askedAgain(row, instance)
    return again ? voided(requeue(this.parts, row)) : { decision: 'void' }
  }

  /**
   * The right asker asks to start `row`, which is `sent`: `execute`, confirmed by `instance`, unless the session was
   * forgotten, or is no longer taken over or bound, which takes the message back (spec §4.3 `delivery.confirm`): a
   * `void` id is never listed again (protocol rule 8), so a message left `sent` would hang.
   */
  private startSent(row: Inbound, instance: string): StartDecision {
    const back = takenBack(factsOf(this.parts, row, onSession(row)))
    if (back === undefined) {
      moveTo(this.parts, row.key, 'submitting', { confirmed_by: instance })
      return { decision: 'execute' }
    }
    moveTo(this.parts, row.key, back.state, { reason: JSON.stringify(back.reason) })
    return { decision: 'void' }
  }

  /**
   * `row` is `queued` and its attempt was asked about: one listed before the message went back to `queued` (the session
   * detached, spec §4.4 `queued`). That id is void now, so the message takes a new attempt, still `queued` where it
   * stood and waiting for what it waited for since it began; otherwise, once the session is back, the same id would be
   * listed again and never run. It was listed, so it stays marked as queued again (`inbound.requeued`, spec §4.2).
   */
  private listedBefore(row: Inbound): Inbound {
    const wait = { waiting_since: row.waitingSince, waiting_for: row.waitingFor }
    return moveTo(this.parts, row.key, 'queued', { ...newAttempt(row), ...wait, requeued: 1 })
  }

  /**
   * Takes `result` for the attempt `id` names when that is the message's current one and it waits for its result
   * (protocol rule 6); in the open transaction. Logs what it does not take.
   */
  private take(id: string, result: Result): void {
    const row = this.current(id)
    if (row === undefined || !awaitsResult(row)) {
      this.parts.log.write('info', 'delivery.report-ignored', { detail: { commandId: id, state: row?.state ?? null } })
      return
    }
    if (result.outcome === 'sessionLeft') {
      requeue(this.parts, row)
      return
    }
    const next = reportedState(result.outcome)
    // An unknown one that takes a `failed` stays unknown: it became unknown when it was lost, and a barrier's 30 seconds
    // count from then (spec §4.4 "排在换会话后面"), so when it settled is kept.
    const kept = next === row.state ? { settled_at: settledAtOf(this.parts, row.key) } : {}
    moveTo(this.parts, row.key, next, { result: JSON.stringify(result), ...kept })
  }

  /** The message whose current attempt `id` names; undefined for an id that names no message, or an older attempt. */
  private current(id: string): Inbound | undefined {
    const named = parseCommandId(id)
    const row = named === undefined ? undefined : inboundRow(this.parts, named.key)
    return row?.attempt === named?.attempt ? row : undefined
  }

  /** The message an attempt's id names, whichever attempt it is. */
  private anyAttempt(id: string): Inbound | undefined {
    const named = parseCommandId(id)
    return named === undefined ? undefined : inboundRow(this.parts, named.key)
  }
}

/**
 * Confirmed and not reported: `submitting`, or `unknown` with no result (its instance was lost, spec §4.4 `unknown`). A
 * reported unknown is final: neither a result, nor reconciling, nor a start asked again changes it.
 */
function awaitsResult(row: Inbound): boolean {
  return row.state === 'submitting' || (row.state === 'unknown' && row.result === null)
}

/** The same instance asks again for what it confirmed and has not reported (protocol rule 5): it ran nothing. */
function askedAgain(row: Inbound, instance: string): boolean {
  return awaitsResult(row) && row.confirmedBy === instance
}

/** `void`, naming in `again` the message's attempt as it stands, `row`, when it is queued and nobody confirmed it. */
function voided(row: Inbound): StartDecision {
  if (row.state !== 'queued' && row.state !== 'sent') return { decision: 'void' }
  return { decision: 'void', again: commandId(row.key, row.attempt) }
}

/** Where a reported result other than `sessionLeft` takes its message (spec §4.4 `submitting` and `unknown`). */
function reportedState(outcome: Exclude<Result['outcome'], 'sessionLeft'>): InboundState {
  if (outcome === 'dropped') return 'dropped'
  if (outcome === 'unsupported') return 'failed'
  if (outcome === 'failed') return 'unknown'
  return 'delivered'
}

/** The states a message is withdrawn in: nobody confirmed it, and it may run yet. */
const WITHDRAWABLE: readonly InboundState[] = ['received', 'awaiting_pick', 'queued', 'sent']

/**
 * The columns that go with withdrawing `row`. Still being routed, it is on no session yet, or on that of an earlier
 * attempt: it is written on the one it was for (`sessionOf`), so that what waits there for a slash command to be
 * classified is decided again (`moveTo`). Waiting for a pick, its selector stays the card its notice goes on, as when
 * it times out.
 */
function withdrawnFrom(parts: Parts, row: Inbound): Record<string, Value> {
  if (row.state === 'received') return { session_id: sessionOf(parts, row) ?? row.sessionId }
  return row.state === 'awaiting_pick' ? { origin_card: row.noticeCard } : {}
}

/**
 * Confirmed, and it may have run (rule 8, "it may be running"; spec §4.4 "撤回即取消"): `submitting`, `delivered`,
 * `unknown`. `dropped` and a `failed` the mod reported `unsupported` were confirmed too, but surely did not run.
 */
function mayHaveRun(state: InboundState): boolean {
  return state === 'submitting' || state === 'delivered' || state === 'unknown'
}

/**
 * The states "重新发送" is for; `rejected` only when it was not for want of a takeover ("接管并发送" is for that), nor
 * a slash command the agent adapter refused, which would be refused again (`agent-refused`, spec §11.4).
 */
function resendable(row: Inbound): boolean {
  if (row.state !== 'rejected') return row.state === 'dropped' || row.state === 'failed' || row.state === 'unknown'
  const code = row.reason?.code
  return code !== 'not-taken-over' && code !== 'agent-refused'
}

/** The states "不发了" is for: `unknown`, and `queued` or `sent`, which nobody confirmed. */
function discardable(state: InboundState): boolean {
  return state === 'unknown' || state === 'queued' || state === 'sent'
}

function listed(row: Inbound): Listed {
  return {
    id: commandId(row.key, row.attempt),
    key: row.key,
    attempt: row.attempt,
    kind: row.kind,
    text: row.sendText ?? row.text,
  }
}
