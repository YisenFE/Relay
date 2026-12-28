// The mod's half of "confirm, then run": every command this instance was given, in the bridge's order, and
// where each stands, so that a command runs at most once in this instance and every result reaches the bridge. Each
// command id has exactly one phase, and moving it on is one synchronous call: the two lanes that run commands, the
// poll that offers them and the reports that settle them all write here, and no two of them can claim the same one.

import { backoffDelay } from './backoff.ts'
import type { Activity, Command, CommandResult, Unfinished } from './protocol.ts'

/** A command this mod could not read: it is confirmed and answered `unsupported`, so the bridge stops sending it. */
export interface Unreadable {
  readonly kind: 'unreadable'
  readonly id: string
  readonly reason: string
}

export type Task = Command | Unreadable

/**
 * The two lanes commands run in. `session`: a submit or a slash command goes into the conversation, in the bridge's
 * order, as if typed in the terminal. A submit goes in whatever Claude does, unless the session waits on the person:
 * Claude Code has it wait for the tool calls under way. The price: a reload of the mod meanwhile loses track of it
 * (measured: the queued prompt still enters after the reload, and neither load can report it). A slash command runs
 * once no turn of the conversation does, and alone. That a session is `busy` does not say a turn runs: it is while a
 * background agent runs too, for hours maybe. `immediate`: an abort, or a command that is only answered, never waits
 * behind the session lane, however long a slash command there runs.
 */
export type Lane = 'session' | 'immediate'

export function laneOf(task: Task): Lane {
  return task.kind === 'submit' || task.kind === 'slash' ? 'session' : 'immediate'
}

/** A command handed out to run: confirm it with `start`, then run it, then report. */
export interface Claim {
  readonly sessionId: string
  readonly task: Task
}

export interface Unreported {
  readonly sessionId: string
  readonly id: string
  readonly result: CommandResult
}

/**
 * Where a command stands. `held`: offered, not yet asked about. `awaiting`: the place of a session-lane command answered
 * `void` that the bridge queued again as the attempt `id` (protocol rule 5), until a poll lists that attempt (which
 * then stands here) or a poll sent after the answer (`after` counts the polls sent before it) does not: the lane takes
 * nothing behind it meanwhile. `confirming`: its start is out. `unanswered`: its start
 * got no answer, so it is asked again even when the bridge stops listing it (the bridge may have taken it), once it is
 * `due`: after a backoff that grows with each start that got no answer (`tries`). `running`: the bridge said execute.
 * `finished`: run, its result not yet acknowledged. A voided or reported command leaves the book.
 */
type Entry =
  | {
      readonly phase: 'held' | 'confirming' | 'unanswered'
      readonly sessionId: string
      readonly task: Task
      readonly tries: number
      readonly due?: boolean
    }
  | { readonly phase: 'awaiting'; readonly sessionId: string; readonly id: string; readonly after: number }
  | { readonly phase: 'running'; readonly sessionId: string; readonly id: string; readonly kind: Task['kind'] }
  | { readonly phase: 'finished'; readonly sessionId: string; readonly id: string; readonly result: CommandResult }

type Askable = Extract<Entry, { readonly task: Task }>

/**
 * Waiting to be asked about, in `lane`: a held command only while commands are taken (`taking`); one whose start got
 * no answer always, since the bridge may hold it confirmed by this instance until it asks again (protocol rule 5).
 */
function askableIn(entry: Entry, lane: Lane, taking: boolean): entry is Askable {
  if (!('task' in entry)) return false
  const waiting = (entry.phase === 'unanswered' && entry.due === true) || (taking && entry.phase === 'held')
  return waiting && laneOf(entry.task) === lane
}

/**
 * The session lane's next in line: a command of that lane not yet confirmed, a held one only while commands are taken
 * (`taking`), or the place kept for a new attempt. Whether it may be asked about now is `askableIn`.
 */
function headOfLane(entry: Entry, taking: boolean): boolean {
  if (entry.phase === 'awaiting') return true
  if (entry.phase === 'running' || entry.phase === 'finished' || laneOf(entry.task) !== 'session') return false
  return entry.phase !== 'held' || taking
}

/** The id of a command not yet confirmed, as far as the bridge may know: a poll that lists only these has nothing new. */
function unconfirmedId(entry: Entry): string[] {
  return entry.phase === 'held' || entry.phase === 'confirming' || entry.phase === 'unanswered' ? [entry.task.id] : []
}

function runningId(entry: Entry): string[] {
  return entry.phase === 'running' ? [entry.id] : []
}

function unreportedOf(entry: Entry): Unreported[] {
  return entry.phase === 'finished' ? [{ sessionId: entry.sessionId, id: entry.id, result: entry.result }] : []
}

function unfinishedOf(entry: Entry): Unfinished[] {
  switch (entry.phase) {
    case 'held':
    case 'awaiting':
      return []
    case 'confirming':
    case 'unanswered':
      return [{ phase: 'confirming', id: entry.task.id }]
    case 'running':
      return [{ phase: 'running', id: entry.id }]
    case 'finished':
      return [{ phase: 'finished', id: entry.id, result: entry.result }]
  }
}

/**
 * Whether an offer drops `entry`: a held command the poll does not list, or a place kept for a new attempt that a poll
 * sent after the place came (`poll`) does not list.
 */
function gone(entry: Entry, listed: boolean, poll: number): boolean {
  if (listed) return false
  return entry.phase === 'held' || (entry.phase === 'awaiting' && poll > entry.after)
}

/**
 * Whether `entry` stands where the bridge lists it: a held command, or one whose start got no answer that the bridge
 * still lists, so still holds unconfirmed (asked again, it is answered as any held one). One whose start is out stays
 * ahead, and so does one the bridge no longer lists, which it may hold confirmed by this instance.
 */
function inBridgeOrder(entry: Entry, listed: boolean): boolean {
  return entry.phase === 'held' || (entry.phase === 'unanswered' && listed)
}

export class Ledger {
  /** Keyed by command id, in the order the bridge first sent them. */
  private readonly entries = new Map<string, Entry>()
  /** Commands voided, or run and reported: whatever the bridge sends later, none of them is asked about again. */
  private readonly settled = new Set<string>()
  /** The polls sent so far: a poll's answer may keep or drop an `awaiting` place only if it went after the place came. */
  private polls: number

  constructor() {
    this.polls = 0
  }

  /** A poll goes out; its number, for `offer`. */
  polling(): number {
    this.polls += 1
    return this.polls
  }

  /**
   * Takes the commands of the answer to poll `poll`: every command of this instance the bridge has not seen confirmed,
   * in the bridge's order, which the held ones keep (protocol rule 5). A held command the bridge no longer lists was
   * taken back (given to a newer instance, or withdrawn), and goes; so does a place kept for a new attempt that a poll
   * sent after the place came does not list. Whether any was new.
   */
  offer(sessionId: string, tasks: readonly Task[], poll: number): boolean {
    const order = new Map(tasks.map((task, index) => [task.id, index]))
    for (const [id, entry] of this.entries) if (gone(entry, order.has(id), poll)) this.entries.delete(id)
    const fresh = tasks.filter((task) => this.entries.get(task.id)?.phase === 'awaiting' || this.isNew(task.id))
    for (const task of fresh) this.entries.set(task.id, { phase: 'held', sessionId, task, tries: 0 })
    this.orderAsListed(order)
    return fresh.length > 0
  }

  /** Puts what stands where the bridge lists it (`inBridgeOrder`) behind the rest, in the order of `order`. */
  private orderAsListed(order: ReadonlyMap<string, number>): void {
    const waiting = [...this.entries].filter(([id, entry]) => inBridgeOrder(entry, order.has(id)))
    waiting.sort(([a], [b]) => Number(order.get(a)) - Number(order.get(b)))
    for (const [id] of waiting) this.entries.delete(id)
    for (const [id, entry] of waiting) this.entries.set(id, entry)
  }

  /**
   * What was held is another's now (the process moved to another session, or another instance took this one), and so
   * is a new attempt it kept a place for.
   */
  dropHeld(): void {
    for (const [id, entry] of this.entries)
      if (entry.phase === 'held' || entry.phase === 'awaiting') this.entries.delete(id)
  }

  /** The ids a poll names as already had: the bridge answers at once only for a command outside them. */
  held(): string[] {
    return [...this.entries.values()].flatMap(unconfirmedId)
  }

  /** The commands confirmed and not returned in the terminal yet. */
  runningIds(): string[] {
    return [...this.entries.values()].flatMap(runningId)
  }

  /**
   * The session lane's next command, now confirming; none that may not run now (Lane), `resting` saying that no
   * turn of the conversation does though the session is busy (rest.ts). Strictly in order: nothing goes ahead of a
   * command whose start is out or got no answer, which may yet run, until its backoff lets it be asked again, nor of a place kept for a new attempt. Held ones wait only while commands are taken (`taking`).
   */
  claimNext(activity: Activity, resting: boolean, taking: boolean): Claim | undefined {
    if (activity.status === 'waiting') return undefined
    const head = [...this.entries.values()].find((item) => headOfLane(item, taking))
    if (head === undefined || !askableIn(head, 'session', taking)) return undefined
    const alone = activity.status === 'idle' || resting
    return head.task.kind === 'submit' || (alone && !this.isSubmitting()) ? this.confirm(head) : undefined
  }

  /** Whether a submit has not entered yet: what comes after it in the lane is to come after it in the conversation. */
  private isSubmitting(): boolean {
    return [...this.entries.values()].some((entry) => entry.phase === 'running' && entry.kind === 'submit')
  }

  /** Every immediate command waiting, now confirming; held ones only while commands are taken (`taking`). */
  claimImmediate(taking: boolean): Claim[] {
    const entries = [...this.entries.values()].filter((item): item is Askable => askableIn(item, 'immediate', taking))
    return entries.map((entry) => this.confirm(entry))
  }

  /**
   * The start got no answer: the command is asked again once `due` says so, after the delay this answers, which grows
   * with each start of it that got no answer (1, 2, 4, then 5 s).
   */
  unanswered(id: string): number {
    const entry = this.entries.get(id)
    if (entry?.phase !== 'confirming') return 0
    const tries = entry.tries + 1
    this.entries.set(id, { ...entry, phase: 'unanswered', tries, due: false })
    return backoffDelay(tries)
  }

  /** The command whose start got no answer may be asked about again. */
  due(id: string): void {
    const entry = this.entries.get(id)
    if (entry?.phase === 'unanswered') this.entries.set(id, { ...entry, due: true })
  }

  /**
   * The bridge answered `void`. With `again`, the attempt the message stands as now, not yet confirmed (protocol rule 5):
   * the session lane keeps the command's place for it, so that nothing behind goes first.
   */
  voided(id: string, again?: string): void {
    const entry = this.entries.get(id)
    this.settled.add(id)
    if (entry === undefined || again === undefined || !this.isNew(again)) {
      this.entries.delete(id)
      return
    }
    const place: Entry = { phase: 'awaiting', sessionId: entry.sessionId, id: again, after: this.polls }
    const kept = [...this.entries].map(([key, each]): [string, Entry] => (key === id ? [again, place] : [key, each]))
    this.entries.clear()
    for (const [key, each] of kept) this.entries.set(key, each)
  }

  running(id: string): void {
    const entry = this.entries.get(id)
    if (entry === undefined || !('task' in entry)) return
    this.entries.set(id, { phase: 'running', sessionId: entry.sessionId, id, kind: entry.task.kind })
  }

  finished(id: string, result: CommandResult): void {
    const entry = this.entries.get(id)
    if (entry?.phase === 'running') this.entries.set(id, { phase: 'finished', sessionId: entry.sessionId, id, result })
  }

  unreported(): Unreported[] {
    return [...this.entries.values()].flatMap(unreportedOf)
  }

  reported(id: string): void {
    if (this.entries.get(id)?.phase !== 'finished') return
    this.entries.delete(id)
    this.settled.add(id)
  }

  /**
   * What a registration hands the bridge to reconcile: asked about and not answered (the bridge may have said execute),
   * running, or finished and unreported.
   */
  unfinished(): Unfinished[] {
    return [...this.entries.values()].flatMap(unfinishedOf)
  }

  /** A registration was answered: the bridge has every result it listed. */
  registered(listed: readonly Unfinished[]): void {
    for (const item of listed) if (item.phase === 'finished') this.reported(item.id)
  }

  /** Neither in the book nor settled. */
  private isNew(id: string): boolean {
    return !this.entries.has(id) && !this.settled.has(id)
  }

  private confirm(entry: Askable): Claim {
    this.entries.set(entry.task.id, { ...entry, phase: 'confirming' })
    return { sessionId: entry.sessionId, task: entry.task }
  }
}
